/**
 * Integration test for the Host half without a running DSH.
 *
 * A fake Cordis context is enough: the plugin only touches `ctx.get`, one
 * `ctx.inject(['webServer'])` and `ctx.logger`, so the test can drive the real
 * HTTP handlers with a fake request/response pair and a fake session store.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const ORIGIN = 'http://127.0.0.1:1234'

function makeRequest({ method = 'GET', body, origin, cookie, remote = '127.0.0.1' } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  const headers = {}
  if (origin !== undefined) headers.origin = origin
  if (cookie !== undefined) headers.cookie = cookie
  return {
    method,
    headers,
    socket: { remoteAddress: remote },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function makeResponse() {
  return {
    statusCode: 0,
    headers: {},
    payload: '',
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value
    },
    end(payload) {
      this.payload = payload
    },
    get json() {
      return JSON.parse(this.payload)
    },
  }
}

/** Boot the plugin against a temp DSH home and return its routes. */
async function boot(options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'ows-host-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home

  const sessionsRoot = join(home, 'sessions')
  await mkdir(sessionsRoot, { recursive: true })

  const routes = new Map()
  const persistence = options.persistence === undefined
    ? { list: async () => [] }
    : options.persistence

  const ctx = {
    logger: { info() {}, warn() {} },
    get(key) {
      if (key === 'webServer') return { getOrigin: () => ORIGIN }
      if (key === 'sessionPersistence') return persistence
      if (key === 'workspaceRegistry') return options.registry
      return undefined
    },
    ...(options.connection !== undefined ? { connection: options.connection } : {}),
    inject(deps, callback) {
      callback({
        effect(fn) {
          const dispose = fn()
          return typeof dispose === 'function' ? dispose : () => {}
        },
        webServer: {
          register(spec) {
            routes.set(spec.path, spec.handler)
            return () => routes.delete(spec.path)
          },
        },
      })
    },
  }

  const module = await import('../index.js?' + Math.random())
  await module.apply(ctx)
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous

  const call = async (path, request) => {
    const handler = routes.get(`/option-wheel-sidebar${path}`)
    assert.ok(handler, `route ${path} is registered`)
    const res = makeResponse()
    await handler(request, res)
    return res
  }

  return { home, sessionsRoot, call, routes }
}

test('the five bin routes are registered', async () => {
  const { routes } = await boot()
  for (const path of ['/bin', '/bin/add', '/bin/restore', '/bin/purge', '/bin/empty']) {
    assert.ok(routes.has(`/option-wheel-sidebar${path}`), `missing ${path}`)
  }
})

test('a fresh bin answers with an empty entry list', async () => {
  const { call } = await boot()
  const res = await call('/bin', makeRequest())
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json, { ok: true, entries: [] })
})

test('add then list round-trips a workspace record', async () => {
  const { call } = await boot()
  const added = await call('/bin/add', makeRequest({
    method: 'POST',
    origin: ORIGIN,
    body: { entries: [{ kind: 'workspace', refId: 'ws-1', label: 'demo', path: 'D:/work/demo', sessionIds: ['s1'] }] },
  }))
  assert.equal(added.statusCode, 200)
  assert.equal(added.json.added.length, 1)
  assert.equal(added.json.added[0].label, 'demo')

  const listed = await call('/bin', makeRequest())
  assert.equal(listed.json.entries.length, 1)
  assert.equal(listed.json.entries[0].refId, 'ws-1')
})

test('a write from another origin is refused', async () => {
  const { call } = await boot()
  const res = await call('/bin/add', makeRequest({
    method: 'POST',
    origin: 'http://evil.example',
    body: { entries: [{ kind: 'session', refId: 'x' }] },
  }))
  assert.equal(res.statusCode, 403)
  assert.equal(res.json.error.code, 'CROSS_ORIGIN')
})

test('a write from a non-loopback peer is refused', async () => {
  const { call } = await boot()
  const res = await call('/bin/add', makeRequest({
    method: 'POST',
    remote: '10.0.0.5',
    body: { entries: [{ kind: 'session', refId: 'x' }] },
  }))
  assert.equal(res.statusCode, 403)
  assert.equal(res.json.error.code, 'FORBIDDEN')
})

test('purging a session without deleteFiles leaves every file alone', async () => {
  const sessionDir = join(tmpdir(), 'ows-untouched-' + Date.now())
  await mkdir(sessionDir, { recursive: true })
  const { call } = await boot({
    persistence: {
      list: async () => [{ header: { id: 's1' }, location: { kind: 'file', path: join(sessionDir, 'session.v4.jsonl.zstd') } }],
    },
  })
  await call('/bin/add', makeRequest({
    method: 'POST', origin: ORIGIN, body: { entries: [{ kind: 'session', refId: 's1' }] },
  }))
  const [entry] = (await call('/bin', makeRequest())).json.entries
  const res = await call('/bin/purge', makeRequest({
    method: 'POST', origin: ORIGIN, body: { ids: [entry.id], deleteFiles: false },
  }))
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json.purged[0].deleted, [])
  assert.deepEqual(await readdir(sessionDir), [])
})

test('purging with deleteFiles removes the session directory and its empty project dir', async () => {
  let sessionsRoot = ''
  const host = await boot({
    persistence: {
      list: async () => [{
        header: { id: 's1', cwd: 'D:/work/demo' },
        location: { kind: 'file', path: join(sessionsRoot, '--D-work-demo--', 'session-1', 'session.v4.jsonl.zstd') },
      }],
    },
  })
  sessionsRoot = host.sessionsRoot
  await mkdir(join(sessionsRoot, '--D-work-demo--', 'session-1'), { recursive: true })

  await host.call('/bin/add', makeRequest({
    method: 'POST', origin: ORIGIN,
    body: { entries: [{ kind: 'workspace', refId: 'ws-1', path: 'D:/work/demo', sessionIds: ['s1'] }] },
  }))
  const [entry] = (await host.call('/bin', makeRequest())).json.entries
  const res = await host.call('/bin/purge', makeRequest({
    method: 'POST', origin: ORIGIN, body: { ids: [entry.id], deleteFiles: true },
  }))

  assert.equal(res.statusCode, 200)
  assert.equal(res.json.purged[0].deleted.length, 2, 'session dir and project dir')
  assert.deepEqual(await readdir(sessionsRoot), [])
})

test('purging a workspace never touches the project folder itself', async () => {
  const project = await mkdtemp(join(tmpdir(), 'ows-project-'))
  await mkdir(join(project, 'src'), { recursive: true })
  const { call } = await boot()
  await call('/bin/add', makeRequest({
    method: 'POST', origin: ORIGIN,
    body: { entries: [{ kind: 'workspace', refId: 'ws-1', path: project, sessionIds: [] }] },
  }))
  const [entry] = (await call('/bin', makeRequest())).json.entries
  await call('/bin/purge', makeRequest({
    method: 'POST', origin: ORIGIN, body: { ids: [entry.id], deleteFiles: true },
  }))
  assert.deepEqual(await readdir(project), ['src'])
})

test('restore re-registers a workspace and un-archives a session', async () => {
  const created = []
  const unarchived = []
  const { call } = await boot({
    registry: {
      create: async (path, title) => {
        created.push({ path, title })
        return { id: 'ws-restored', attachSession: async (sessionId) => { created.push({ attached: sessionId }) } }
      },
      unarchiveSession: async (sessionId) => { unarchived.push(sessionId) },
    },
  })
  await call('/bin/add', makeRequest({
    method: 'POST', origin: ORIGIN,
    body: { entries: [
      { kind: 'workspace', refId: 'ws-1', label: 'demo', path: 'D:/work/demo', sessionIds: ['s1'] },
      { kind: 'session', refId: 's2' },
    ] },
  }))
  const entries = (await call('/bin', makeRequest())).json.entries
  const res = await call('/bin/restore', makeRequest({
    method: 'POST', origin: ORIGIN, body: { ids: entries.map((entry) => entry.id) },
  }))

  assert.equal(res.statusCode, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.restored.length, 2)
  assert.deepEqual(created[0], { path: 'D:/work/demo', title: 'demo' })
  assert.deepEqual(created[1], { attached: 's1' })
  assert.deepEqual(unarchived, ['s2'])
  assert.deepEqual((await call('/bin', makeRequest())).json.entries, [])
})

test('a failed restore puts the record back in the bin', async () => {
  const { call } = await boot() // no workspaceRegistry
  await call('/bin/add', makeRequest({
    method: 'POST', origin: ORIGIN,
    body: { entries: [{ kind: 'workspace', refId: 'ws-1', path: 'D:/work/demo' }] },
  }))
  const [entry] = (await call('/bin', makeRequest())).json.entries
  const res = await call('/bin/restore', makeRequest({
    method: 'POST', origin: ORIGIN, body: { ids: [entry.id] },
  }))
  assert.equal(res.statusCode, 200)
  assert.equal(res.json.ok, false)
  assert.equal(res.json.failed.length, 1)
  assert.equal((await call('/bin', makeRequest())).json.entries.length, 1)
})

test('empty clears the whole bin', async () => {
  const { call } = await boot()
  await call('/bin/add', makeRequest({
    method: 'POST', origin: ORIGIN,
    body: { entries: [{ kind: 'session', refId: 'a' }, { kind: 'session', refId: 'b' }] },
  }))
  const res = await call('/bin/empty', makeRequest({ method: 'POST', origin: ORIGIN, body: {} }))
  assert.equal(res.json.removed, 2)
  assert.deepEqual((await call('/bin', makeRequest())).json.entries, [])
})

test('wrong methods are rejected with 405', async () => {
  const { call } = await boot()
  const res = await call('/bin/add', makeRequest({ method: 'GET' }))
  assert.equal(res.statusCode, 405)
})

// ── DSH connection trust fence ────────────────────────────────────────────
// requestRejection is the service DSH exposes to gate a route with its
// Host/Origin trust checks plus browser-session authentication. These tests
// use a stand-in that returns a rejection for requests without a cookie.

/** Fake connection: admits only requests carrying a valid-looking cookie. */
function authConnection({ rejection = 401 } = {}) {
  return {
    requestRejection(req) {
      const cookie = String(req.headers.cookie ?? '')
      return cookie.includes('dsh-auth-') ? undefined : rejection
    },
  }
}

test('an unauthenticated read is refused by the DSH trust fence', async () => {
  const { call } = await boot({ connection: authConnection() })
  const res = await call('/bin', makeRequest())
  assert.equal(res.statusCode, 401)
  assert.equal(res.json.error.code, 'UNAUTHORIZED')
})

test('an authenticated read reaches the handler', async () => {
  const { call } = await boot({ connection: authConnection() })
  const res = await call('/bin', makeRequest({ cookie: 'dsh-auth-abc=valid' }))
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json, { ok: true, entries: [] })
})

test('a 403 from the trust fence is preserved', async () => {
  const { call } = await boot({ connection: authConnection({ rejection: 403 }) })
  const res = await call('/bin', makeRequest())
  assert.equal(res.statusCode, 403)
  assert.equal(res.json.error.code, 'FORBIDDEN')
})

test('an unauthenticated write is refused even with the right origin', async () => {
  const { call } = await boot({ connection: authConnection() })
  const res = await call('/bin/add', makeRequest({
    method: 'POST',
    origin: ORIGIN,
    body: { entries: [{ kind: 'session', refId: 'x' }] },
  }))
  assert.equal(res.statusCode, 401)
  assert.equal(res.json.error.code, 'UNAUTHORIZED')
})

test('all five routes are gated by the trust fence', async () => {
  const { call } = await boot({ connection: authConnection() })
  const cases = [
    ['/bin', {}],
    ['/bin/add', { method: 'POST', body: { entries: [{ kind: 'session', refId: 'x' }] } }],
    ['/bin/restore', { method: 'POST', body: { ids: ['x'] } }],
    ['/bin/purge', { method: 'POST', body: { ids: ['x'] } }],
    ['/bin/empty', { method: 'POST', body: {} }],
  ]
  for (const [path, request] of cases) {
    const res = await call(path, makeRequest(request))
    assert.equal(res.statusCode, 401, `${path} should require DSH authentication`)
  }
})

test('a runtime without the connection service keeps the manual checks', async () => {
  // No `connection` on ctx: the plugin falls back to loopback/origin checks.
  const { call } = await boot()
  const res = await call('/bin', makeRequest())
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json, { ok: true, entries: [] })
})
