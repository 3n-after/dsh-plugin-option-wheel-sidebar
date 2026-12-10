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

import { join } from 'node:path'
import { BinStore, PLUGIN_ID, dshHome } from './lib/bin-store.js'
import {
  canonicalPath,
  normalizePath,
  pruneEmptyProjectDir,
  removeSessionDir,
} from './lib/reaper.js'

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

/**
 * The composition's connection service, typed locally: the full contract lives
 * in @deepseek-ai/dsh-client-connection. This is the same service the built-in
 * plugins use to gate their own web routes.
 *
 * `requestRejection(req)` applies DSH's Host/Origin trust fence and verifies
 * the browser-session cookie (or an API credential) in one call. It returns
 * 401 / 403 when the request must be refused, and undefined when admitted.
 */
function connectionOf(ctx) {
  return Reflect.get(ctx, 'connection')
}

export async function apply(ctx) {
  const connection = connectionOf(ctx)
  const hasConnection = connection !== undefined && typeof connection.requestRejection === 'function'

  /**
   * DSH-level admission for every HTTP call.
   *
   * This is the check the marketplace disclosure was about: previously only
   * loopback + Origin were inspected, so a page open in the user's browser
   * could reach these routes cross-site. `requestRejection` closes that by
   * requiring the signed, HttpOnly session cookie that the DSH web GUI carries
   * on its own same-origin fetches. Older runtimes without the service fall
   * back to the manual checks below rather than failing closed entirely.
   */
  const rejectUntrusted = (req, res) => {
    if (!hasConnection) return false
    const rejection = connection.requestRejection(req)
    if (rejection === undefined) return false
    sendError(
      res,
      rejection,
      rejection === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
      'This request is not admitted by DSH.',
    )
    return true
  }

  const logger = ctx.logger ?? console
  const home = dshHome(process.env)
  const sessionsRoot = join(home, 'sessions')
  const store = new BinStore({ home: join(home, 'plugins', PLUGIN_ID) })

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
    if (rejectUntrusted(req, res)) return false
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

      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/bin`,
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
        path: `${ROUTE_PREFIX}/bin/purge`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendError(res, 405, 'METHOD', 'Use POST.')
          if (!(await guard(req, res, { write: true }))) return
          try {
            const body = await readJson(req)
            const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string') : []
            if (ids.length === 0) return sendError(res, 400, 'BAD_REQUEST', 'ids must be a non-empty array')
            const deleteFiles = body.deleteFiles === true
            const taken = await store.take(ids)
            const results = []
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
            send(res, 200, { ok: true, purged: results })
          } catch (error) {
            sendError(res, 500, 'BIN_PURGE_FAILED', error?.message ?? String(error))
          }
        },
      })

      add({
        kind: 'exact',
        path: `${ROUTE_PREFIX}/bin/empty`,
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

      return () => {
        for (const dispose of disposers) dispose()
      }
    })
  })

  logger.info?.(`option-wheel-sidebar: recycle bin ready (data=${store.home})`)
}
