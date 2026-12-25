/**
 * dsh-plugin-option-wheel-sidebar — Host half.
 *
 * The Client half renders the two-level OptionWheel; this half owns the one
 * thing a browser page cannot do: the recycle bin, which has to survive a
 * reload and, on a permanent delete, remove session files from disk.
 *
 * Three deliberate constraints shape the design:
 *
 * 1. The bin stores *records*, not copies. A workspace entry remembers its path
 *    and session ids; a session entry remembers its id. Restoring re-registers
 *    the workspace or un-archives the session, which is exactly reversible
 *    because the underlying session logs were never touched.
 * 2. Deleting a workspace registration never touches the project folder. The
 *    optional "also delete stored conversation data" step only removes session
 *    directories under `<dsh home>/sessions`, and every path is re-validated
 *    against that root before it is removed.
 * 3. Removing a session from the wheel is `archiveSession`, the same durable
 *    signal the shipped sidebar uses. Nothing is destroyed on the way into the
 *    bin, so "restore" is a no-op on the file system.
 */

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BinStore, PLUGIN_ID, dshHome } from './lib/bin-store.js'
import {
  canonicalPath,
  normalizePath,
  pruneEmptyParents,
  pruneEmptyProjectDir,
  removeArtifact,
  removeSessionDir,
} from './lib/reaper.js'
import { collectCleanupPlan } from './lib/artifacts.js'
import { HardwareMonitor } from './lib/hardware.js'

export const name = PLUGIN_ID

const ROUTE_PREFIX = `/${PLUGIN_ID}`
const MAX_JSON_BODY = 1 * 1024 * 1024

function send(res, status, body) {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(payload)
}

function sendError(res, status, code, message, extra = {}) {
  send(res, status, { ok: false, error: { code, message, ...extra } })
}

async function readBody(req, limit) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) {
      const error = new Error(`request body exceeds ${limit} bytes`)
      error.code = 'BODY_TOO_LARGE'
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(req) {
  const buffer = await readBody(req, MAX_JSON_BODY)
  if (buffer.length === 0) return {}
  let parsed
  try {
    parsed = JSON.parse(buffer.toString('utf8'))
  } catch {
    const error = new Error('request body is not valid JSON')
    error.code = 'BODY_NOT_JSON'
    throw error
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const error = new Error('request body must be a JSON object')
    error.code = 'BODY_NOT_OBJECT'
    throw error
  }
  return parsed
}

function isLoopback(req) {
  const address = req.socket?.remoteAddress ?? ''
  return address === '127.0.0.1'
    || address === '::1'
    || address === '::ffff:127.0.0.1'
    || address.startsWith('127.')
}

function originAllowed(req, origin) {
  const header = req.headers.origin
  if (typeof header !== 'string' || header.length === 0) return true
  return header === origin
}

export async function apply(ctx) {
  const logger = ctx.logger ?? console
  const home = dshHome(process.env)
  const sessionsRoot = join(home, 'sessions')
  const store = new BinStore({ home: join(home, 'plugins', PLUGIN_ID) })
  let hardware = null
  try { hardware = ctx.get('optionWheelHardwareMonitor') } catch { hardware = null }
  if (!hardware || typeof hardware.snapshot !== 'function') hardware = new HardwareMonitor()

  /**
   * Session ids belonging to one workspace path, according to the store.
   *
   * The recorded `sessionIds` list is a snapshot taken when the row was
   * removed; a session started afterwards would be missed. Reading the durable
   * headers instead makes the "delete the data too" step cover everything the
   * folder actually owns.
   */
  const sessionsForPath = async (path) => {
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined) return undefined
    const target = await canonicalPath(path)
    if (target === '') return []
    const snapshots = await persistence.list()
    const matches = []
    for (const snapshot of snapshots) {
      const cwd = snapshot?.header?.cwd
      if (typeof cwd !== 'string' || cwd.length === 0) continue
      if ((await canonicalPath(cwd)) !== target) continue
      matches.push({ id: snapshot.header.id, location: snapshot.location })
    }
    return matches
  }

  /** Snapshot lookup for a set of ids, tolerating a missing persistence service. */
  const snapshotsById = async (ids) => {
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined) return undefined
    const wanted = new Set(ids)
    const snapshots = await persistence.list()
    const map = new Map()
    for (const snapshot of snapshots) {
      const id = snapshot?.header?.id
      if (typeof id === 'string' && wanted.has(id)) map.set(id, snapshot)
    }
    return map
  }

  const locationPathOf = (snapshot) => {
    const location = snapshot?.location
    if (typeof location === 'string') return location
    if (location && typeof location === 'object' && typeof location.path === 'string') return location.path
    return ''
  }

  const sessionRecordOf = (snapshot) => {
    const header = snapshot?.header ?? {}
    const id = typeof header.id === 'string' ? header.id : ''
    return {
      id,
      label: header.title || header.name || header.label || id,
      cwd: typeof header.cwd === 'string' ? header.cwd : '',
      locationPath: locationPathOf(snapshot),
      createdAt: header.createdAt ?? snapshot?.createdAt ?? ''
    }
  }

  const allSessionRecords = async () => {
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined) return undefined
    const list = await persistence.list()
    return list.map(sessionRecordOf).filter(record => record.id.length > 0)
  }

  /** Sessions belonging to a bin entry, resolved from persistence headers. */
  const sessionsForEntry = async (entry, records) => {
    if (records === undefined) return []
    if (entry.kind === 'workspace') {
      const target = typeof entry.path === 'string' && entry.path.length > 0 ? await canonicalPath(entry.path) : ''
      const wanted = new Set(Array.isArray(entry.sessionIds) ? entry.sessionIds : [])
      const out = []
      for (const record of records) {
        if (record.id && wanted.has(record.id)) {
          out.push(record)
          continue
        }
        if (target === '' || !record.cwd) continue
        if ((await canonicalPath(record.cwd)) === target) out.push(record)
      }
      return out
    }
    return records.filter(record => record.id === entry.refId)
  }

  const restoreEntry = async (entry) => {
    const notes = []
    if (entry.kind === 'workspace') {
      const registry = ctx.get('workspaceRegistry')
      if (registry === undefined) {
        return { ok: false, reason: 'workspace-registry-unavailable' }
      }
      if (typeof entry.path !== 'string' || entry.path.length === 0) {
        return { ok: false, reason: 'no-path' }
      }
      // `create` reuses an existing registration for the same canonical path,
      // so restoring twice is harmless.
      const workspace = await registry.create(entry.path, entry.label)
      // Sessions are re-attached by canonical cwd automatically; the explicit
      // pass covers a session whose header cwd spelling drifted.
      for (const sessionId of entry.sessionIds) {
        try {
          await workspace.attachSession(sessionId)
        } catch (error) {
          notes.push({ sessionId, reason: error?.message ?? String(error) })
        }
      }
      return { ok: true, workspaceId: workspace.id, notes }
    }
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined) {
      return { ok: false, reason: 'workspace-registry-unavailable' }
    }
    await registry.unarchiveSession(entry.refId)
    return { ok: true, sessionId: entry.refId, notes }
  }

  const purgeEntry = async (entry, deleteFiles) => {
    const result = { id: entry.id, kind: entry.kind, refId: entry.refId, deleted: [], skipped: [] }
    if (!deleteFiles) return result
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined) {
      result.skipped.push({ reason: 'session-persistence-unavailable' })
      return result
    }

    const targets = []
    if (entry.kind === 'workspace') {
      const owned = await sessionsForPath(entry.path)
      if (owned === undefined) {
        result.skipped.push({ reason: 'session-persistence-unavailable' })
        return result
      }
      for (const row of owned) targets.push(row)
    } else {
      const map = await snapshotsById([entry.refId])
      if (map === undefined) {
        result.skipped.push({ reason: 'session-persistence-unavailable' })
        return result
      }
      const snapshot = map.get(entry.refId)
      if (snapshot !== undefined) {
        targets.push({ id: entry.refId, location: snapshot.location })
      } else {
        result.skipped.push({ sessionId: entry.refId, reason: 'session-not-found' })
      }
    }

    const projectDirs = new Set()
    for (const row of targets) {
      const outcome = await removeSessionDir(sessionsRoot, row.location?.path)
      if (outcome.removed) result.deleted.push(outcome.path)
      else result.skipped.push({ sessionId: row.id, reason: outcome.reason })
      if (outcome.projectDir) projectDirs.add(outcome.projectDir)
    }
    for (const dir of projectDirs) {
      if (await pruneEmptyProjectDir(sessionsRoot, dir)) result.deleted.push(dir)
    }
    return result
  }

  /** Registered workspace folders, from the live registry or storage file. */
  const listWorkspaces = async () => {
    const registry = ctx.get('workspaceRegistry')
    let raw
    try {
      if (registry && typeof registry.list === 'function') raw = await registry.list()
      if (!raw && registry && typeof registry.all === 'function') raw = await registry.all()
    } catch {
      raw = undefined
    }
    if (!raw) {
      try {
        const text = await readFile(join(home, 'storages', 'workspace.json'), 'utf8')
        const parsed = JSON.parse(text)
        const table = parsed?.tables?.workspaces
        raw = table && typeof table === 'object'
          ? Object.entries(table).map(([id, value]) => ({ id, ...(value && typeof value === 'object' ? value : {}) }))
          : []
      } catch {
        raw = []
      }
    }
    let list = []
    if (raw instanceof Map) list = [...raw.values()].map((value, index) => ({ id: value?.id ?? `ws-${index}`, ...(value ?? {}) }))
    else if (Array.isArray(raw)) list = raw
    else if (raw && typeof raw === 'object') list = Object.entries(raw).map(([id, value]) => ({ id, ...(value && typeof value === 'object' ? value : {}) }))
    const out = []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const path = item.path ?? item.cwd ?? item.folder?.path
      if (typeof path !== 'string' || path.length === 0) continue
      out.push({
        id: item.id ?? item.workspaceId ?? '',
        title: item.title || item.label || item.name || '',
        path
      })
    }
    return out
  }

  /**
   * Inspect every requested bin entry: which files/configs/dependencies/logs
   * its conversations produced, and who else would be affected.
   */
  const buildPlans = async (entries, options = {}) => {
    const records = await allSessionRecords()
    const workspaces = await listWorkspaces()
    const plans = []
    const sessionsByEntry = new Map()
    for (const entry of entries) {
      const sessions = await sessionsForEntry(entry, records)
      sessionsByEntry.set(entry.id, sessions)
      const cleanupIds = new Set(sessions.map(session => session.id))
      const otherSessions = (records ?? []).filter(record => !cleanupIds.has(record.id))
      let plan
      try {
        plan = await collectCleanupPlan({
          entry,
          sessions,
          home,
          sessionsRoot,
          workspaces,
          otherSessions,
          options
        })
      } catch (error) {
        plan = {
          entryId: entry.id,
          kind: entry.kind,
          label: entry.label ?? '',
          roots: [],
          items: [],
          notes: [{ text: `扫描失败：${error?.message ?? String(error)}` }],
          summary: { total: 0, deletable: 0, shared: 0, defaultSelected: 0 }
        }
      }
      if (records === undefined) {
        plan.notes.unshift({ text: '会话持久化服务不可用，无法读取会话日志与文件记录' })
      }
      plans.push(plan)
    }
    return { plans, sessionsByEntry }
  }

  /**
   * Delete only items that exist in a fresh inspection plan and are marked
   * deletable there. The browser sends item ids, never paths.
   */
  const executeCleanup = async (entries, selectedIds) => {
    const selected = new Set(Array.isArray(selectedIds) ? selectedIds.filter(id => typeof id === 'string') : [])
    const cleanup = []
    const deleted = []
    if (selected.size === 0) return { cleanup, deleted }
    const { plans, sessionsByEntry } = await buildPlans(entries)
    const emptyDirs = new Set()
    const removedPaths = new Set()
    for (const plan of plans) {
      const entry = entries.find(candidate => candidate.id === plan.entryId)
      if (!entry) continue
      const sessions = sessionsByEntry.get(entry.id) ?? []
      for (const item of plan.items) {
        if (!selected.has(item.id)) continue
        if (!item.deletable) {
          cleanup.push({ itemId: item.id, path: item.path, category: item.category, removed: false, reason: 'not-deletable' })
          continue
        }
        if (removedPaths.has(item.path)) {
          cleanup.push({ itemId: item.id, path: item.path, category: item.category, removed: true, reason: '' })
          continue
        }
        if (item.category === 'session') {
          const session = sessions.find(candidate => candidate.id === item.sessionId)
          if (!session || !session.locationPath) {
            cleanup.push({ itemId: item.id, path: item.path, category: item.category, removed: false, reason: 'session-not-found' })
            continue
          }
          const outcome = await removeSessionDir(sessionsRoot, session.locationPath)
          if (outcome.removed) {
            deleted.push(outcome.path)
            removedPaths.add(item.path)
            if (outcome.projectDir) emptyDirs.add(outcome.projectDir)
          }
          cleanup.push({ itemId: item.id, path: item.path, category: item.category, removed: outcome.removed, reason: outcome.reason ?? '' })
          continue
        }
        const options = item.category === 'dependency'
          ? { allowDirectory: true, directoryPrefix: 'node_modules' }
          : {}
        const outcome = await removeArtifact(item.root, item.path, options)
        if (outcome.removed) {
          deleted.push(outcome.path)
          removedPaths.add(item.path)
          if (item.category !== 'dependency' && item.root) {
            for (const dir of await pruneEmptyParents(item.root, dirname(item.path))) deleted.push(dir)
          }
        }
        cleanup.push({ itemId: item.id, path: item.path, category: item.category, removed: outcome.removed, reason: outcome.reason ?? '' })
      }
    }
    for (const dir of emptyDirs) {
      if (await pruneEmptyProjectDir(sessionsRoot, dir)) deleted.push(dir)
    }
    return { cleanup, deleted }
  }

  // ── HTTP API ─────────────────────────────────────────────────────────────

  /**
   * Admission for every HTTP call.
   *
   * First the DSH connection trust fence (Host/Origin + browser-session
   * authentication), then the loopback check; writes additionally require the
   * web GUI's own origin. A plain web page cannot satisfy the first check
   * because it has no DSH session cookie.
   */
  const guard = async (req, res, { write = false } = {}) => {
    if (!isLoopback(req)) {
      sendError(res, 403, 'FORBIDDEN', 'The recycle bin API only answers requests from this machine.')
      return false
    }
    if (write) {
      const origin = ctx.get('webServer')?.getOrigin?.() ?? ''
      if (!originAllowed(req, origin)) {
        sendError(res, 403, 'CROSS_ORIGIN', 'State-changing requests must come from the web GUI origin.')
        return false
      }
    }
    return true
  }

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const disposers = []
      const add = (spec) => disposers.push(webCtx.webServer.register(spec))
      disposers.push(() => { if (typeof hardware.stop === 'function') hardware.stop() })

      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/bin`,
        // `required` makes the web server itself demand the DSH browser-session
        // cookie before the handler runs, so the loopback check below is a
        // second fence rather than the only one.
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'GET') return sendError(res, 405, 'METHOD', 'Use GET.')
          if (!(await guard(req, res))) return
          try {
            const entries = await store.list()
            send(res, 200, { ok: true, entries })
          } catch (error) {
            logger.warn?.(`option-wheel-sidebar: bin list failed: ${error?.message ?? String(error)}`)
            sendError(res, 500, 'BIN_LIST_FAILED', error?.message ?? String(error))
          }
        },
      })

      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/bin/add`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendError(res, 405, 'METHOD', 'Use POST.')
          if (!(await guard(req, res, { write: true }))) return
          try {
            const body = await readJson(req)
            const incoming = Array.isArray(body.entries) ? body.entries : []
            if (incoming.length === 0) {
              return sendError(res, 400, 'BAD_REQUEST', 'entries must be a non-empty array')
            }
            const { added, entries } = await store.add(incoming)
            send(res, 200, { ok: true, added, entries })
          } catch (error) {
            sendError(res, 500, 'BIN_ADD_FAILED', error?.message ?? String(error))
          }
        },
      })

      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/bin/restore`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendError(res, 405, 'METHOD', 'Use POST.')
          if (!(await guard(req, res, { write: true }))) return
          try {
            const body = await readJson(req)
            const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string') : []
            if (ids.length === 0) return sendError(res, 400, 'BAD_REQUEST', 'ids must be a non-empty array')
            // Take first, restore second: a record that fails to restore stays
            // out of the bin only if the caller is told, so the removal is done
            // per entry and a failure is put back.
            const taken = await store.take(ids)
            const restored = []
            const failed = []
            for (const entry of taken) {
              try {
                const outcome = await restoreEntry(entry)
                if (outcome.ok === true) {
                  restored.push({ ...entry, ...outcome })
                } else {
                  failed.push({ id: entry.id, reason: outcome.reason })
                  await store.add(entry)
                }
              } catch (error) {
                failed.push({ id: entry.id, reason: error?.message ?? String(error) })
                await store.add(entry)
              }
            }
            send(res, 200, { ok: failed.length === 0, restored, failed })
          } catch (error) {
            sendError(res, 500, 'BIN_RESTORE_FAILED', error?.message ?? String(error))
          }
        },
      })

      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/bin/inspect`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendError(res, 405, 'METHOD', 'Use POST.')
          if (!(await guard(req, res, { write: true }))) return
          try {
            const body = await readJson(req)
            const ids = Array.isArray(body.ids) ? body.ids.filter(id => typeof id === 'string') : []
            if (ids.length === 0) return sendError(res, 400, 'BAD_REQUEST', 'ids must be a non-empty array')
            const entries = await store.find(ids)
            const { plans } = await buildPlans(entries)
            send(res, 200, { ok: true, plans })
          } catch (error) {
            logger.warn?.(`option-wheel-sidebar: bin inspect failed: ${error?.message ?? String(error)}`)
            sendError(res, 500, 'BIN_INSPECT_FAILED', error?.message ?? String(error))
          }
        },
      })

      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/bin/purge`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendError(res, 405, 'METHOD', 'Use POST.')
          if (!(await guard(req, res, { write: true }))) return
          try {
            const body = await readJson(req)
            const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string') : []
            if (ids.length === 0) return sendError(res, 400, 'BAD_REQUEST', 'ids must be a non-empty array')
            const deleteFiles = body.deleteFiles === true
            const cleanupSelection = Array.isArray(body.cleanup)
              ? body.cleanup.filter((id) => typeof id === 'string')
              : null
            const taken = await store.take(ids)
            const results = []
            let cleanup = []
            let deleted = []
            if (cleanupSelection !== null) {
              try {
                const outcome = await executeCleanup(taken, cleanupSelection)
                cleanup = outcome.cleanup
                deleted = outcome.deleted
              } catch (error) {
                cleanup = [{ itemId: '', path: '', category: '', removed: false, reason: error?.message ?? String(error) }]
              }
              for (const entry of taken) {
                results.push({ id: entry.id, kind: entry.kind, refId: entry.refId, deleted: [], skipped: [] })
              }
              return send(res, 200, { ok: true, purged: results, cleanup, deleted })
            }
            for (const entry of taken) {
              try {
                results.push(await purgeEntry(entry, deleteFiles))
              } catch (error) {
                results.push({
                  id: entry.id,
                  kind: entry.kind,
                  refId: entry.refId,
                  deleted: [],
                  skipped: [{ reason: error?.message ?? String(error) }],
                })
              }
            }
            send(res, 200, { ok: true, purged: results, cleanup, deleted })
          } catch (error) {
            sendError(res, 500, 'BIN_PURGE_FAILED', error?.message ?? String(error))
          }
        },
      })

      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/bin/empty`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendError(res, 405, 'METHOD', 'Use POST.')
          if (!(await guard(req, res, { write: true }))) return
          try {
            const removed = await store.clear()
            send(res, 200, { ok: true, removed: removed.length })
          } catch (error) {
            sendError(res, 500, 'BIN_EMPTY_FAILED', error?.message ?? String(error))
          }
        },
      })

      /**
       * GET /stats?sessionId=… — token numbers for the sidebar dashboard.
       *
       * `tokenUsage` and `contextPressure` are Session projections: the host
       * folds them off the event log, so the browser cannot derive them itself.
       * A live Session is read straight from the registry; a stored one falls
       * back to the checkpoint cache. Absent either, `values` is null and the
       * panel shows its empty state instead of guessing zeros.
       */
      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/stats`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'GET') return sendError(res, 405, 'METHOD', 'Use GET.')
          if (!(await guard(req, res))) return
          const sessionId = new URL(req.url ?? '/', 'http://localhost').searchParams.get('sessionId') ?? ''
          if (sessionId === '') return sendError(res, 400, 'BAD_REQUEST', 'sessionId is required')
          try {
            let projections
            try { projections = ctx.get('sessionProjections') } catch { projections = undefined }
            if (projections === undefined || typeof projections.getProjections !== 'function') {
              return send(res, 200, { ok: true, values: null })
            }
            const keys = ['tokenUsage', 'contextPressure']
            let values = null
            let live
            try { live = ctx.get('sessions')?.get?.(sessionId) } catch { live = undefined }
            if (live !== undefined) {
              values = projections.getProjections(live, keys)?.values ?? null
            } else {
              let header
              try { header = (await ctx.get('sessionPersistence')?.stat?.(sessionId))?.header } catch { header = undefined }
              if (header !== undefined) values = projections.getProjectionsFromCache(header, keys)?.values ?? null
            }
            send(res, 200, { ok: true, values })
          } catch (error) {
            logger.warn?.(`option-wheel-sidebar: stats failed: ${error?.message ?? String(error)}`)
            sendError(res, 500, 'STATS_FAILED', error?.message ?? String(error))
          }
        },
      })

      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/hardware`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'GET') return sendError(res, 405, 'METHOD', 'Use GET.')
          if (!(await guard(req, res))) return
          try {
            send(res, 200, hardware.snapshot())
          } catch (error) {
            logger.warn?.(`option-wheel-sidebar: hardware failed: ${error?.message ?? String(error)}`)
            sendError(res, 500, 'HARDWARE_FAILED', error?.message ?? String(error))
          }
        },
      })

      return () => {
        for (const dispose of disposers) dispose()
      }
    })
  })

  logger.info?.(`option-wheel-sidebar: recycle bin ready (data=${store.home})`)
}
