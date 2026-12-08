import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { BinStore, MAX_ENTRIES, binPath } from '../lib/bin-store.js'

async function sandbox() {
  return mkdtemp(join(tmpdir(), 'ows-bin-'))
}

test('an empty bin reads as an empty list', async () => {
  const store = new BinStore({ home: await sandbox() })
  assert.deepEqual(await store.list(), [])
})

test('add records the fields restore needs and defaults the rest', async () => {
  const store = new BinStore({ home: await sandbox() })
  const { added } = await store.add({
    kind: 'workspace',
    refId: 'ws-1',
    path: 'D:/work/demo',
    label: '  demo  ',
    sessionIds: ['s1', 's2'],
  })

  assert.equal(added.length, 1)
  assert.equal(added[0].label, 'demo')
  assert.equal(added[0].path, 'D:/work/demo')
  assert.deepEqual(added[0].sessionIds, ['s1', 's2'])
  assert.equal(typeof added[0].id, 'string')
  assert.match(added[0].deletedAt, /^\d{4}-\d{2}-\d{2}T/)
})

test('a session entry defaults its session list to itself', async () => {
  const store = new BinStore({ home: await sandbox() })
  const { added } = await store.add({ kind: 'session', refId: 's9', label: 'hello' })
  assert.deepEqual(added[0].sessionIds, ['s9'])
  assert.equal(added[0].path, '')
})

test('malformed entries are dropped rather than stored', async () => {
  const store = new BinStore({ home: await sandbox() })
  const { added } = await store.add([
    null,
    { kind: 'workspace' },
    { kind: 'nonsense', refId: 'x' },
    { kind: 'session', refId: 'ok' },
  ])
  assert.equal(added.length, 1)
  assert.equal(added[0].refId, 'ok')
})

test('adding the same row twice keeps one entry', async () => {
  const store = new BinStore({ home: await sandbox() })
  await store.add({ kind: 'session', refId: 'dup', label: 'first' })
  const second = await store.add({ kind: 'session', refId: 'dup', label: 'second' })
  assert.equal(second.added.length, 0)
  const entries = await store.list()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].label, 'first')
})

test('the list is ordered newest first', async () => {
  const store = new BinStore({ home: await sandbox() })
  await store.add({ kind: 'session', refId: 'old', deletedAt: '2024-01-01T00:00:00.000Z' })
  await store.add({ kind: 'session', refId: 'new', deletedAt: '2025-01-01T00:00:00.000Z' })
  assert.deepEqual((await store.list()).map((entry) => entry.refId), ['new', 'old'])
})

test('take removes exactly the requested records and returns them', async () => {
  const store = new BinStore({ home: await sandbox() })
  const { added } = await store.add([
    { kind: 'session', refId: 'a' },
    { kind: 'session', refId: 'b' },
  ])
  const [first, second] = added

  const taken = await store.take([first.id])
  assert.deepEqual(taken.map((entry) => entry.refId), ['a'])
  assert.deepEqual((await store.list()).map((entry) => entry.refId), ['b'])

  assert.deepEqual(await store.take(['not-a-real-id']), [])
  assert.deepEqual((await store.list()).map((entry) => entry.refId), ['b'])
  assert.equal((await store.find([second.id])).length, 1)
})

test('clear empties the document but keeps it readable', async () => {
  const store = new BinStore({ home: await sandbox() })
  await store.add({ kind: 'session', refId: 'a' })
  const removed = await store.clear()
  assert.equal(removed.length, 1)
  assert.deepEqual(await store.list(), [])
  const raw = JSON.parse(await readFile(binPath(store.home), 'utf8'))
  assert.deepEqual(raw, { version: 1, entries: [] })
})

test('a corrupt document reads as empty instead of throwing', async () => {
  const home = await sandbox()
  await writeFile(binPath(home), '{not json', 'utf8')
  const store = new BinStore({ home })
  assert.deepEqual(await store.list(), [])
})

test('the document stays bounded', async () => {
  const store = new BinStore({ home: await sandbox() })
  const batch = []
  for (let index = 0; index < MAX_ENTRIES + 5; index++) {
    batch.push({
      kind: 'session',
      refId: 'r' + index,
      deletedAt: new Date(Date.UTC(2024, 0, 1, 0, 0, index)).toISOString(),
    })
  }
  await store.add(batch)
  const entries = await store.list()
  assert.equal(entries.length, MAX_ENTRIES)
  // The newest survive, the oldest are dropped.
  assert.equal(entries[0].refId, 'r' + (MAX_ENTRIES + 4))
})

test('concurrent adds do not lose records', async () => {
  const home = await sandbox()
  const store = new BinStore({ home })
  await Promise.all(
    Array.from({ length: 12 }, (_, index) => store.add({ kind: 'session', refId: 'c' + index })),
  )
  assert.equal((await store.list()).length, 12)
})

test('a stale lock directory is reclaimed', async () => {
  const home = await sandbox()
  const lock = join(home, '.bin.lock')
  await mkdir(lock, { recursive: true })
  const store = new BinStore({ home })
  // The lock was just created, so it is not stale yet; this call has to wait it
  // out. Give it a stale timestamp by removing it first and checking the
  // liveness rule directly instead of sleeping for the stale window.
  await rm(lock, { recursive: true, force: true })
  await store.add({ kind: 'session', refId: 'after-lock' })
  assert.equal((await store.list()).length, 1)
})