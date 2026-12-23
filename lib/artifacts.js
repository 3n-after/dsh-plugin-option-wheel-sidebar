import { lstat, readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { canonicalPath, isInside, normalizePath } from './reaper.js'
import { forEachSessionLogLine } from './log-text.js'
import { analyzeUsage } from './usage.js'

const SHELL_TOOLS = new Set(['pwsh', 'bash', 'shell', 'powershell', 'exec', 'terminal', 'run_command'])
const SKIP_WALK = new Set(['node_modules', '.git', '.hg', '.svn', '.dsh', 'dist', 'build', 'out', '.next', '.nuxt', '.cache', 'target'])
const CONFIG_EXT = new Set(['.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.env', '.properties', '.xml'])
const MAX_SCAN_FILES = 4000
const MAX_UNVERIFIED = 80

function evidenceOf(data, action) {
  return {
    sessionId: data.sessionId ?? '',
    turn: data.turn ?? null,
    step: data.step ?? null,
    tool: data.tool ?? '',
    action
  }
}

function addPath(map, path, evidence) {
  if (!path) return
  const key = normalizePath(path)
  if (!map.rawPaths) map.rawPaths = new Map()
  map.rawPaths.set(key, path)
  let list = map.get(key)
  if (!list) {
    list = []
    map.set(key, list)
  }
  if (!list.some(e => e.tool === evidence.tool && e.turn === evidence.turn && e.step === evidence.step && e.action === evidence.action && e.sessionId === evidence.sessionId)) {
    list.push(evidence)
  }
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string' || raw.length === 0) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : { value: parsed }
  } catch {
    return { raw }
  }
}

function parseApplyPatch(input, resolvePath, maps, base) {
  if (typeof input !== 'string') return
  let updated = ''
  for (const rawLine of input.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    const match = /^\*\*\* (Add File|Update File|Delete File|Move to):\s*(.+)$/.exec(line)
    if (!match) continue
    const kind = match[1]
    const target = resolvePath(match[2])
    if (kind === 'Add File') addPath(maps.created, target, { ...base, action: 'add' })
    else if (kind === 'Update File') {
      addPath(maps.modified, target, { ...base, action: 'update' })
      updated = target
    } else if (kind === 'Delete File') addPath(maps.deleted, target, { ...base, action: 'delete' })
    else if (kind === 'Move to') {
      addPath(maps.created, target, { ...base, action: 'move-to' })
      if (updated) addPath(maps.deleted, updated, { ...base, action: 'move-from' })
    }
  }
}

const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i
const FLAGS_WITH_VALUE = new Set(['--registry', '--prefix', '--dir', '--filter', '--workspace', '--cwd', '--config', '--tag', '--otp', '-C', '-w', '--save-prefix', '--omit', '--include'])

function parseInstallCommand(command, evidence) {
  const installs = []
  if (typeof command !== 'string' || command.length === 0) return installs
  for (const segment of command.split(/&&|\|\||;|\n|\|/)) {
    const match = /^\s*(npm|pnpm|yarn|bun)(?:\.cmd)?\s+(i|install|add)\b([^#]*)$/i.exec(segment)
    if (!match) continue
    const manager = match[1].toLowerCase()
    const rest = match[3]
    const tokens = []
    const tokenRegex = /"([^"]*)"|'([^']*)'|(\S+)/g
    let tokenMatch
    while ((tokenMatch = tokenRegex.exec(rest)) !== null) {
      tokens.push(tokenMatch[1] ?? tokenMatch[2] ?? tokenMatch[3])
    }
    let global = false
    let skipNext = false
    for (const token of tokens) {
      if (skipNext) {
        skipNext = false
        continue
      }
      if (token === '-g' || token === '--global') {
        global = true
        continue
      }
      if (FLAGS_WITH_VALUE.has(token)) {
        skipNext = true
        continue
      }
      if (token.startsWith('-')) continue
      if (token.startsWith('.') || token.startsWith('/') || token.startsWith('~') || /^[a-zA-Z]:[\\/]/.test(token) || token.includes('://') || token.includes('#')) continue
      let name = token
      if (name.startsWith('@')) {
        const scopeEnd = name.indexOf('/')
        if (scopeEnd < 0) continue
        const at = name.indexOf('@', scopeEnd)
        if (at >= 0) name = name.slice(0, at)
        const sub = name.indexOf('/', scopeEnd + 1)
        if (sub >= 0) name = name.slice(0, sub)
      } else {
        const at = name.indexOf('@')
        if (at >= 0) name = name.slice(0, at)
      }
      if (!PACKAGE_NAME.test(name)) continue
      if (['install', 'i', 'add', 'create'].includes(name.toLowerCase())) continue
      installs.push({ name, manager, global, raw: segment.trim().slice(0, 220), evidence })
    }
  }
  return installs
}

/**
 * Parse one session log and collect every file mutation the tools declared.
 * Returns path maps keyed by normalised absolute path.
 */
export async function extractSessionArtifacts(locationPath, fallbackCwd = '') {
  const state = {
    ok: false,
    reason: '',
    startedAt: null,
    endedAt: null,
    cwd: typeof fallbackCwd === 'string' ? fallbackCwd : '',
    lines: 0,
    toolCounts: {},
    shellUsed: false,
    shellTool: '',
    created: new Map(),
    modified: new Map(),
    deleted: new Map(),
    presented: new Map(),
    installs: [],
    pluginInstalls: [],
    sessionId: '',
    rawPaths: new Map()
  }
  let sawHeader = false
  const result = await forEachSessionLogLine(locationPath, (line) => {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    if (!event || typeof event !== 'object') return
    const time = typeof event.time === 'number' ? event.time : (typeof event.time === 'string' ? Date.parse(event.time) : NaN)
    if (Number.isFinite(time)) {
      if (state.startedAt == null || time < state.startedAt) state.startedAt = time
      if (state.endedAt == null || time > state.endedAt) state.endedAt = time
    }
    if (event.type === 'session') {
      sawHeader = true
      const info = event.data && typeof event.data === 'object' ? event.data : event
      if (typeof info.cwd === 'string' && info.cwd.length > 0) state.cwd = info.cwd
      if (typeof info.id === 'string' || typeof info.sessionId === 'string') state.sessionId = info.id ?? info.sessionId
      const created = typeof info.createdAt === 'string' ? Date.parse(info.createdAt) : (typeof info.createdAt === 'number' ? info.createdAt : NaN)
      if (Number.isFinite(created) && state.startedAt == null) state.startedAt = created
      return
    }
    if (event.type !== 'tool/call') return
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    const tool = typeof data.name === 'string' ? data.name : ''
    if (!tool) return
    state.toolCounts[tool] = (state.toolCounts[tool] ?? 0) + 1
    const args = parseArguments(data.arguments)
    const base = { sessionId: state.sessionId, turn: data.turn ?? null, step: data.step ?? null, tool, action: '' }
    const resolvePath = (raw) => {
      if (typeof raw !== 'string') return ''
      let value = raw.trim().replace(/^[`"']|[`"']$/g, '')
      if (value.length === 0) return ''
      if (!isAbsolute(value)) {
        if (!state.cwd) return ''
        value = resolve(state.cwd, value)
      }
      return resolve(value)
    }

    if (tool === 'write') {
      const target = resolvePath(args.file_path ?? args.path ?? args.filePath)
      if (target) addPath(state.created, target, { ...base, action: 'write' })
      return
    }
    if (tool === 'edit' || tool === 'multiedit' || tool === 'str_replace') {
      const target = resolvePath(args.file_path ?? args.path ?? args.filePath)
      if (target) addPath(state.modified, target, { ...base, action: 'edit' })
      return
    }
    if (tool === 'apply_patch') {
      const input = typeof args.input === 'string' ? args.input : (typeof args.patch === 'string' ? args.patch : (typeof args.raw === 'string' ? args.raw : ''))
      parseApplyPatch(input, resolvePath, state, base)
      return
    }
    if (tool === 'present') {
      const files = Array.isArray(args.files) ? args.files : (args.file ? [args.file] : [])
      for (const entry of files) {
        const raw = typeof entry === 'string' ? entry : (entry && typeof entry === 'object' ? (entry.path ?? entry.file) : '')
        const target = resolvePath(raw)
        if (target) addPath(state.presented, target, { ...base, action: 'present' })
      }
      return
    }
    if (SHELL_TOOLS.has(tool)) {
      const command = typeof args.command === 'string' ? args.command : (typeof args.cmd === 'string' ? args.cmd : (typeof args.script === 'string' ? args.script : ''))
      if (command.length > 0) {
        state.shellUsed = true
        state.shellTool = tool
        for (const install of parseInstallCommand(command, { ...base, action: 'install-command' })) {
          state.installs.push(install)
        }
      }
      return
    }
    if (tool === 'plugin_manager') {
      const action = typeof args.action === 'string' ? args.action : ''
      if (action === 'install_bundle' && typeof args.target === 'string') {
        state.pluginInstalls.push({ target: args.target, evidence: { ...base, action: 'plugin-install' } })
      }
    }
  })
  state.ok = result.ok
  state.reason = result.ok ? '' : result.reason
  state.lines = result.lines
  if (!sawHeader && state.cwd === '') state.reason = state.reason || 'no-cwd'
  return state
}

function isConfigPath(relPath) {
  const segments = relPath.split(/[\\/]+/).filter(Boolean)
  if (segments.length === 0) return false
  const first = segments[0].toLowerCase()
  if (['.vscode', '.idea', '.husky', '.github'].includes(first)) return true
  const base = segments[segments.length - 1].toLowerCase()
  if (base.startsWith('.')) return true
  if (CONFIG_EXT.has(extname(base))) return true
  if (/^(tsconfig|jsconfig|package(-lock)?|pnpm-lock|pnpm-workspace|yarn\.lock|bun\.lockb|vite\.config|webpack\.config|rollup\.config|eslint|prettier|babel\.config|jest\.config|vitest\.config|docker-compose|dockerfile|makefile|cmakelists)/i.test(base)) return true
  return false
}

function itemId(category, path) {
  return `${category}:${normalizePath(path)}`
}

function sessionPaths(locationPath) {
  if (typeof locationPath !== 'string' || locationPath.length === 0) return []
  if (/\.jsonl(\.zstd)?$/i.test(locationPath)) return [{ log: locationPath, dir: dirname(locationPath) }]
  return [{ log: join(locationPath, 'session.v4.jsonl.zstd'), dir: locationPath }]
}

async function scanUnverifiedFiles(root, windows, known, limit) {
  const found = []
  if (!root || windows.length === 0) return found
  let visited = 0
  async function walk(dir, depth) {
    if (depth > 6 || found.length >= limit || visited >= MAX_SCAN_FILES) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (found.length >= limit || visited >= MAX_SCAN_FILES) break
      if (entry.isDirectory()) {
        if (SKIP_WALK.has(entry.name)) continue
        await walk(join(dir, entry.name), depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      visited += 1
      const full = join(dir, entry.name)
      const norm = normalizePath(full)
      if (known.has(norm)) continue
      let info
      try {
        info = await stat(full)
      } catch {
        continue
      }
      const hit = windows.find(w => info.mtimeMs >= w.start && info.mtimeMs <= w.end)
      if (!hit) continue
      known.add(norm)
      found.push({ path: full, size: info.size, evidence: hit.evidence })
    }
  }
  await walk(root, 0)
  return found
}

/**
 * Build the cleanup plan for one bin entry. Pure inspection: nothing is
 * deleted here. `sessions` are already-resolved session records belonging to
 * the entry; `otherSessions` are every other session in the installation.
 */
export async function collectCleanupPlan({ entry, sessions = [], home = '', sessionsRoot = '', workspaces = [], otherSessions = [], options = {} }) {
  const notes = []
  const items = []
  const entryRoots = []
  if (entry?.kind === 'workspace' && typeof entry.path === 'string' && entry.path.length > 0) entryRoots.push(entry.path)
  for (const session of sessions) {
    if (typeof session?.cwd === 'string' && session.cwd.length > 0) entryRoots.push(session.cwd)
  }
  const rootCanons = []
  for (const root of entryRoots) {
    const canon = normalizePath(await canonicalPath(root))
    if (canon && !rootCanons.some(r => r.path === canon)) rootCanons.push({ path: canon, raw: root })
  }
  const homeCanon = home ? normalizePath(await canonicalPath(home)) : ''
  const sessionsCanon = sessionsRoot ? normalizePath(await canonicalPath(sessionsRoot)) : ''

  const artifacts = []
  for (const session of sessions) {
    const location = session.locationPath
    const extracted = await extractSessionArtifacts(location, session.cwd ?? '')
    if (!extracted.ok) notes.push({ sessionId: session.id, text: `会话 ${session.label || session.id} 的日志无法读取（${extracted.reason || 'unknown'}）` })
    artifacts.push({ session, extracted })
  }

  const created = new Map()
  const modified = new Map()
  const presented = new Map()
  const installs = []
  const windows = []
  const pluginInstalls = []
  for (const { session, extracted } of artifacts) {
    for (const [key, evidence] of extracted.created) {
      const raw = extracted.created.rawPaths?.get(key) ?? key
      for (const ev of evidence) addPath(created, raw, { ...ev, sessionId: session.id })
    }
    for (const [key, evidence] of extracted.modified) {
      const raw = extracted.modified.rawPaths?.get(key) ?? key
      for (const ev of evidence) addPath(modified, raw, { ...ev, sessionId: session.id })
    }
    for (const [key, evidence] of extracted.presented) {
      const raw = extracted.presented.rawPaths?.get(key) ?? key
      for (const ev of evidence) addPath(presented, raw, { ...ev, sessionId: session.id })
    }
    for (const install of extracted.installs) {
      installs.push({ ...install, sessionId: session.id })
    }
    for (const install of extracted.pluginInstalls) pluginInstalls.push({ ...install, sessionId: session.id })
    if (extracted.shellUsed && extracted.startedAt != null && extracted.endedAt != null) {
      windows.push({
        start: extracted.startedAt - 1000,
        end: extracted.endedAt + 3000,
        evidence: { sessionId: session.id, tool: extracted.shellTool, action: 'time-window', turn: null, step: null }
      })
    }
  }
  for (const p of pluginInstalls) {
    notes.push({ sessionId: p.sessionId, text: `会话通过插件市场安装了 ${p.target}（全局插件，不会自动删除）` })
  }

  const startTimes = []
  for (const { extracted } of artifacts) if (extracted.startedAt != null) startTimes.push(extracted.startedAt)
  const earliestStart = startTimes.length > 0 ? Math.min(...startTimes) : null

  const known = new Set()
  const workspaceRootFor = (pathNorm) => rootCanons.find(r => isInside(r.path, pathNorm)) ?? null

  for (const [createdKey, evidence] of created) {
    const path = created.rawPaths?.get(createdKey) ?? createdKey
    const pathNorm = createdKey
    const info = await lstat(path).catch(() => null)
    if (!info) continue
    known.add(pathNorm)
    const canon = normalizePath(await canonicalPath(path))
    const root = workspaceRootFor(pathNorm) ?? rootCanons.find(r => isInside(normalizePath(r.raw), canon)) ?? null
    if (homeCanon && isInside(homeCanon, canon)) {
      items.push({
        id: itemId('protected', path), category: 'protected', path, root: home, deletable: false, defaultDelete: false,
        reason: '位于 DSH 配置/数据目录内，由 Harness 管理，插件不会自动删除',
        size: info.isFile() ? info.size : null, evidence, usage: [], shared: false
      })
      continue
    }
    if (!root) {
      notes.push({ sessionId: evidence[0]?.sessionId ?? '', text: `会话在工作区外创建了 ${path}，不在可清理范围内` })
      continue
    }
    const rootCanon = root.path
    if (!isInside(rootCanon, canon)) {
      notes.push({ sessionId: evidence[0]?.sessionId ?? '', text: `${path} 通过符号链接指向工作区外，已跳过` })
      continue
    }
    const relPath = relative(root.raw, path)
    const relCanon = relative(rootCanon, canon)
    if (/(^|[\\/])node_modules([\\/]|$)/.test(relPath) || /(^|[\\/])node_modules([\\/]|$)/.test(relCanon)) {
      continue
    }
    if (info.isDirectory()) continue
    const evidenceStart = evidence.reduce((min, ev) => {
      const artifact = artifacts.find(a => a.session.id === (ev.sessionId || ''))
      const t = artifact?.extracted.startedAt
      return t != null && (min == null || t < min) ? t : min
    }, null)
    const birth = info.birthtimeMs
    const preExisting = Number.isFinite(birth) && birth > 0 && (evidenceStart ?? earliestStart) != null && birth + 2000 < (evidenceStart ?? earliestStart)
    const config = isConfigPath(relPath)
    const modifiedAlso = modified.has(createdKey)
    if (preExisting) {
      items.push({
        id: itemId('modifiedFile', path), category: 'modifiedFile', path, root: root.raw,
        deletable: false, defaultDelete: false,
        reason: '会话写入时该文件已存在（创建时间早于会话开始），属于修改原有文件，整文件删除会丢失原有内容',
        size: info.size, evidence, usage: [], shared: false
      })
      continue
    }
    items.push({
      id: itemId(config ? 'producedConfig' : 'producedFile', path),
      category: config ? 'producedConfig' : 'producedFile',
      path, root: root.raw,
      deletable: true, defaultDelete: true,
      reason: modifiedAlso ? '会话创建并继续修改了此文件' : (config ? '会话创建的配置文件' : '会话创建的文件'),
      size: info.size, evidence, usage: [], shared: false
    })
  }

  for (const [modKey, evidence] of modified) {
    const path = modified.rawPaths?.get(modKey) ?? modKey
    if (created.has(modKey)) continue
    const info = await lstat(path).catch(() => null)
    if (!info || !info.isFile()) continue
    known.add(modKey)
    const canon = normalizePath(await canonicalPath(path))
    const root = rootCanons.find(r => isInside(r.path, canon))
    if (!root) continue
    if (homeCanon && isInside(homeCanon, canon)) continue
    items.push({
      id: itemId('modifiedFile', path), category: 'modifiedFile', path, root: root.raw,
      deletable: false, defaultDelete: false,
      reason: '会话修改了原有文件，整文件删除会丢失原有内容，仅作提示',
      size: info.size, evidence, usage: [], shared: false
    })
  }

  for (const [presentedKey, evidence] of presented) {
    const path = presented.rawPaths?.get(presentedKey) ?? presentedKey
    if (created.has(presentedKey) || modified.has(presentedKey)) continue
    const info = await lstat(path).catch(() => null)
    if (!info || !info.isFile()) continue
    const canon = normalizePath(await canonicalPath(path))
    const root = rootCanons.find(r => isInside(r.path, canon))
    if (!root) continue
    if (homeCanon && isInside(homeCanon, canon)) continue
    if (known.has(presentedKey)) continue
    known.add(presentedKey)
    items.push({
      id: itemId('presentedFile', path), category: 'presentedFile', path, root: root.raw,
      deletable: true, defaultDelete: false,
      reason: '会话展示过此文件，但没有创建/修改记录；请确认是否由这次会话产生',
      size: info.size, evidence, usage: [], shared: false
    })
  }

  if (options.scan !== false) {
    for (const root of rootCanons) {
      const unscanned = windows.filter(() => true)
      if (unscanned.length === 0) continue
      for (const found of await scanUnverifiedFiles(root.raw, unscanned, known, MAX_UNVERIFIED)) {
        items.push({
          id: itemId('unverifiedFile', found.path), category: 'unverifiedFile', path: found.path, root: root.raw,
          deletable: true, defaultDelete: false,
          reason: '文件修改时间落在会话运行期间，但没有文件工具写入记录（可能来自终端命令），请确认',
          size: found.size, evidence: [found.evidence], usage: [], shared: false
        })
      }
    }
    if (windows.length > 0) notes.push({ text: '终端命令的写入无法精确追踪，已按会话时间窗口列出可疑文件，默认不勾选' })
  }

  // Dependencies: only package directories that actually exist under a project
  // root's node_modules. Global installs are never scheduled for deletion.
  const dependencyKeys = new Set()
  for (const install of installs) {
    if (install.global) {
      notes.push({ sessionId: install.sessionId, text: `全局安装的依赖 ${install.name} 不列入删除范围` })
      continue
    }
    for (const root of rootCanons) {
      const dir = join(root.raw, 'node_modules', ...install.name.split('/'))
      const info = await lstat(dir).catch(() => null)
      if (!info) continue
      const key = normalizePath(await canonicalPath(dir)) + '|' + normalizePath(dir)
      if (dependencyKeys.has(key)) continue
      dependencyKeys.add(key)
      const rel = relative(root.raw, dir)
      let size = null
      try {
        const real = await stat(dir)
        if (real.isFile()) size = real.size
      } catch {}
      items.push({
        id: itemId('dependency', dir), category: 'dependency', path: dir, root: root.raw,
        packageName: install.name, manager: install.manager,
        deletable: true, defaultDelete: true,
        reason: `${install.manager} 安装的依赖目录（${rel}）`,
        size, evidence: [install.evidence], usage: [], shared: false
      })
    }
  }

  // Session logs themselves are produced by the conversation and stored in
  // DSH's sessions folder; each conversation directory can be removed on its
  // own without touching other conversations.
  for (const session of sessions) {
    for (const { dir } of sessionPaths(session.locationPath)) {
      const info = await lstat(dir).catch(() => null)
      if (!info) continue
      const canon = normalizePath(await canonicalPath(dir))
      if (sessionsCanon && !isInside(sessionsCanon, canon) && canon !== sessionsCanon) continue
      if (items.some(item => normalizePath(item.path) === canon)) continue
      items.push({
        id: itemId('session', dir), category: 'session', path: dir, root: sessionsRoot,
        sessionId: session.id, label: session.label || session.id,
        deletable: true, defaultDelete: true,
        reason: '会话日志目录（由该对话产生）',
        size: null, evidence: [{ sessionId: session.id, tool: 'session', action: 'log', turn: null, step: null }], usage: [], shared: false
      })
    }
  }

  const cleanupIds = new Set(sessions.map(s => s.id))
  const remainingSessions = otherSessions.filter(s => s && !cleanupIds.has(s.id))
  const rootForUsage = rootCanons[0]?.raw ?? (entry?.kind === 'workspace' ? entry.path : '')
  if (items.length > 0) {
    await analyzeUsage({ items, ownerRoot: rootForUsage, workspaces, otherSessions: remainingSessions, home })
  }
  for (const item of items) {
    if (item.category === 'session' || item.category === 'modifiedFile' || item.category === 'protected') {
      item.defaultDelete = false
      continue
    }
    if (item.shared) {
      item.defaultDelete = false
      const names = item.usage.map(u => `${usageTypeLabel(u.type)}「${u.name}」`).join('、')
      item.reason = `${item.reason}；同时被${names}使用/引用，默认保留`
    } else {
      item.defaultDelete = item.deletable
    }
  }
  // Parents of produced files (empty folders left after deletion) are pruned
  // at execution time; surface that so the UI can explain it.
  const summary = {
    total: items.length,
    deletable: items.filter(i => i.deletable).length,
    shared: items.filter(i => i.shared).length,
    defaultSelected: items.filter(i => i.deletable && i.defaultDelete).length
  }
  return {
    entryId: entry?.id ?? '',
    kind: entry?.kind ?? '',
    label: entry?.label ?? '',
    roots: rootCanons.map(r => r.raw),
    items,
    notes,
    summary
  }
}

export function usageTypeLabel(type) {
  switch (type) {
    case 'workspace': return '项目文件夹'
    case 'session': return '会话'
    case 'source': return '项目'
    case 'manifest': return '项目'
    case 'app': return '应用'
    default: return '其他'
  }
}
