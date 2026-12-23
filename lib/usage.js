import { readFile, readdir } from 'node:fs/promises'
import { basename, extname, join, relative } from 'node:path'
import { canonicalPath, isInside, normalizePath } from './reaper.js'
import { streamSessionLogText } from './log-text.js'

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.cache', '.dsh', 'target', '.turbo', '.idea', '.vscode'])
const TEXT_EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue', '.svelte', '.json', '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.md', '.html', '.htm', '.css', '.scss', '.less', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.sh', '.ps1', '.bat', '.cmd', '.xml', '.txt', '.lock'])
const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'procfile', '.gitignore', '.npmrc', '.env', '.env.local', '.editorconfig'])
const MAX_FILES_PER_SCAN = 600
const MAX_FILE_BYTES = 384 * 1024
const MAX_TEXT_TOTAL = 24 * 1024 * 1024
const SESSION_TAIL = 512

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isTextCandidate(name, size) {
  if (size > MAX_FILE_BYTES) return false
  const lower = name.toLowerCase()
  if (TEXT_NAMES.has(lower)) return true
  return TEXT_EXT.has(extname(lower))
}

async function collectWorkspaceText(root) {
  const files = []
  let budget = MAX_TEXT_TOTAL
  let visited = 0
  async function walk(dir, depth) {
    if (depth > 5 || files.length >= MAX_FILES_PER_SCAN || budget <= 0) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES_PER_SCAN || budget <= 0) break
      if (entry.name.startsWith('.') && entry.name !== '.env' && entry.name !== '.gitignore' && entry.name !== '.npmrc' && entry.name !== '.editorconfig') continue
      if (SKIP_DIRS.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      visited += 1
      if (visited > MAX_FILES_PER_SCAN * 3) return
      let text
      try {
        const buf = await readFile(full)
        if (!isTextCandidate(entry.name, buf.length)) continue
        if (buf.length > budget) continue
        if (buf.includes(0)) continue
        text = buf.toString('utf8')
        budget -= buf.length
      } catch {
        continue
      }
      files.push({ file: full, text: text.toLowerCase(), raw: text })
    }
  }
  await walk(root, 0)
  return files
}

function firstMatchSnippet(text, regex) {
  const match = regex.exec(text)
  if (!match) return null
  const index = Math.max(0, match.index - 30)
  return text.slice(index, match.index + match[0].length + 50).replace(/\s+/g, ' ').trim()
}

function pushUsage(usage, entry) {
  if (!entry || !entry.name) return
  if (usage.some(item => item.type === entry.type && item.name === entry.name)) return
  usage.push(entry)
}

/**
 * Attach `usage` (who else would be affected) to every cleanup item.
 *
 * Sources of usage evidence, each reported with its concrete owner:
 *  - workspace: another registered project folder contains the item
 *  - session:   another conversation's log mentions / imports the item
 *  - source:    another project's source code references the file or package
 *  - manifest:  another project's package.json lists the package
 *  - app:       the item lives inside DeepSeek Harness's own data directory
 */
export async function analyzeUsage({ items, ownerRoot, workspaces = [], otherSessions = [], home = '' }) {
  const ownerCanon = ownerRoot ? normalizePath(await canonicalPath(ownerRoot)) : ''
  const homeCanon = home ? normalizePath(await canonicalPath(home)) : ''
  const others = []
  for (const ws of workspaces) {
    if (!ws || typeof ws.path !== 'string' || ws.path.length === 0) continue
    const canon = normalizePath(await canonicalPath(ws.path))
    if (ownerCanon && canon === ownerCanon) continue
    others.push({ id: ws.id ?? '', name: ws.title || ws.label || basename(ws.path) || ws.path, path: ws.path, canon })
  }

  const workspaceFiles = new Map()
  const manifests = new Map()
  async function filesOf(ws) {
    if (!workspaceFiles.has(ws.canon)) workspaceFiles.set(ws.canon, await collectWorkspaceText(ws.path))
    return workspaceFiles.get(ws.canon)
  }
  async function manifestOf(ws) {
    if (manifests.has(ws.canon)) return manifests.get(ws.canon)
    let result = null
    try {
      const raw = await readFile(join(ws.path, 'package.json'), 'utf8')
      const parsed = JSON.parse(raw)
      const names = new Set()
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        const deps = parsed?.[field]
        if (deps && typeof deps === 'object') for (const key of Object.keys(deps)) names.add(key)
      }
      result = { names, text: raw.toLowerCase() }
    } catch {}
    manifests.set(ws.canon, result)
    return result
  }

  // Tokens to look for in other conversations' logs, mapped to items.
  const sessionTokens = new Map()
  function addSessionToken(token, index) {
    if (typeof token !== 'string') return
    const lower = token.toLowerCase()
    if (lower.length < 4) return
    let set = sessionTokens.get(lower)
    if (!set) {
      set = new Set()
      sessionTokens.set(lower, set)
    }
    set.add(index)
  }

  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const usage = []
    item.usage = usage
    item.shared = false
    if (!item || typeof item.path !== 'string' || item.path.length === 0) continue
    const itemCanon = normalizePath(await canonicalPath(item.path))
    const itemName = basename(item.path)
    if (item.category === 'session') continue

    if (homeCanon && (itemCanon === homeCanon || isInside(homeCanon, itemCanon))) {
      pushUsage(usage, { type: 'app', name: 'DeepSeek Harness', detail: '位于 DSH 配置/数据目录内，Harness 自身依赖它' })
    }

    for (const ws of others) {
      if (itemCanon === ws.canon || isInside(ws.canon, itemCanon)) {
        pushUsage(usage, { type: 'workspace', name: ws.name, detail: '该工作区文件夹包含此文件' })
      }
    }

    const lowerPath = item.path.toLowerCase()
    addSessionToken(lowerPath.replace(/\\/g, '/'), index)
    addSessionToken(lowerPath, index)
    addSessionToken(lowerPath.replace(/\\/g, '\\\\'), index)

    if (item.category === 'dependency' && item.packageName) {
      const pkg = item.packageName
      const pkgLower = pkg.toLowerCase()
      const importRegex = new RegExp(`(?:from\\s+|require\\s*\\(\\s*|import\\s*\\(\\s*|import\\s+)['"]${escapeRegExp(pkg)}(?:/[^'"]*)?['"]`)
      for (const ws of others) {
        const manifest = await manifestOf(ws)
        if (manifest?.names.has(pkg)) {
          pushUsage(usage, { type: 'manifest', name: ws.name, detail: `package.json 声明依赖 ${pkg}` })
        } else if (manifest?.text.includes(`"${pkgLower}"`)) {
          pushUsage(usage, { type: 'manifest', name: ws.name, detail: 'package.json / 锁文件提到该包' })
        }
        const files = await filesOf(ws)
        for (const entry of files) {
          if (entry.text.includes(pkgLower)) {
            const snippet = firstMatchSnippet(entry.raw.toLowerCase(), importRegex)
            if (snippet) {
              pushUsage(usage, { type: 'source', name: ws.name, detail: `${relative(ws.path, entry.file)} 引用 ${pkg}` })
              break
            }
          }
        }
      }
      addSessionToken(pkgLower, index)
    } else {
      for (const ws of others) {
        if (isInside(ws.canon, itemCanon)) continue
        const posix = relative(ws.path, item.path).replace(/\\/g, '/')
        const win = posix.replace(/\//g, '\\')
        const tokens = [
          { token: posix, regex: new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(posix)}(?![A-Za-z0-9_-])`) },
          { token: win, regex: new RegExp(escapeRegExp(win), 'i') }
        ]
        if (itemName.length >= 7) {
          tokens.push({ token: itemName, regex: new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(itemName)}(?![A-Za-z0-9_-])`) })
        }
        const files = await filesOf(ws)
        let found = false
        for (const entry of files) {
          for (const { token, regex } of tokens) {
            if (token.length < 3) continue
            const lowerToken = token.toLowerCase()
            if (!entry.text.includes(lowerToken)) continue
            const snippet = firstMatchSnippet(lowerToken === token.toLowerCase() ? entry.raw : entry.raw.toLowerCase(), regex)
            if (snippet) {
              pushUsage(usage, { type: 'source', name: ws.name, detail: `${relative(ws.path, entry.file)} 引用 ${itemName}` })
              found = true
              break
            }
          }
          if (found) break
        }
      }
      if (itemName.length >= 7) addSessionToken(itemName, index)
    }
    item.shared = usage.length > 0
  }

  // Only conversations living inside the owner project or another registered
  // workspace can plausibly share these artefacts.
  const roots = [ownerCanon, ...others.map(ws => ws.canon)].filter(Boolean)
  const relevantSessions = []
  for (const session of otherSessions) {
    if (!session || typeof session.locationPath !== 'string' || session.locationPath.length === 0) continue
    const cwd = typeof session.cwd === 'string' && session.cwd.length > 0 ? normalizePath(await canonicalPath(session.cwd)) : ''
    if (cwd && !roots.some(root => cwd === root || isInside(root, cwd))) continue
    relevantSessions.push({ ...session, cwdCanon: cwd })
  }

  if (sessionTokens.size > 0 && relevantSessions.length > 0) {
    const allTokens = [...sessionTokens.keys()].sort((a, b) => b.length - a.length)
    for (const session of relevantSessions) {
      const tokens = new Set(allTokens)
      if (session.cwd) {
        for (const item of items) {
          if (!item || typeof item.path !== 'string' || item.category === 'session') continue
          let rel = relative(session.cwd, item.path).replace(/\\/g, '/').toLowerCase()
          if (rel.length >= 4 && !rel.startsWith('..')) {
            tokens.add(rel)
            tokens.add(rel.replace(/\//g, '\\'))
          }
        }
      }
      if (tokens.size === 0) continue
      const regex = new RegExp([...tokens].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|'), 'g')
      const matchedItems = new Set()
      let tail = ''
      const scanChunk = (chunk) => {
        const window = (tail + chunk).toLowerCase()
        regex.lastIndex = 0
        let match
        while ((match = regex.exec(window)) !== null) {
          const owners = sessionTokens.get(match[0].toLowerCase())
          if (owners) for (const owner of owners) matchedItems.add(owner)
        }
        tail = window.slice(-SESSION_TAIL)
      }
      const result = await streamSessionLogText(session.locationPath, scanChunk)
      if (!result.ok && matchedItems.size === 0) continue
      const name = session.label || session.title || session.id || 'session'
      for (const owner of matchedItems) {
        const item = items[owner]
        if (!item) continue
        pushUsage(item.usage, { type: 'session', name, detail: item.category === 'dependency' ? `会话日志提到或使用 ${item.packageName}` : '会话日志提到此文件' })
        item.shared = item.usage.length > 0
      }
    }
  }
  return items
}
