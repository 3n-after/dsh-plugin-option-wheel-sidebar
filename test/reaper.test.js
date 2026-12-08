import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  isInside,
  normalizePath,
  projectDirOf,
  pruneEmptyProjectDir,
  removeSessionDir,
} from '../lib/reaper.js'

async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), 'ows-reaper-'))
  const sessions = join(root, 'sessions')
  await mkdir(sessions, { recursive: true })
  return { root, sessions }
}

test('isInside rejects a sibling that shares a prefix', () => {
  assert.equal(isInside(normalizePath('C:/dsh/sessions'), normalizePath('C:/dsh/sessions-x/1')), false)
  assert.equal(isInside(normalizePath('C:/dsh/sessions'), normalizePath('C:/dsh/sessions/1')), true)
  assert.equal(isInside(normalizePath('C:/dsh/sessions'), normalizePath('C:/dsh/sessions')), true)
  assert.equal(isInside('', normalizePath('C:/dsh/sessions/1')), false)
})

test('removeSessionDir refuses a path outside the sessions root', async () => {
  const { root, sessions } = await sandbox()
  const outside = join(root, 'project')
  await mkdir(outside, { recursive: true })
  await writeFile(join(outside, 'keep.txt'), 'keep', 'utf8')

  const outcome = await removeSessionDir(sessions, outside)
  assert.equal(outcome.removed, false)
  assert.equal(outcome.reason, 'outside-sessions-root')
  assert.deepEqual(await readdir(outside), ['keep.txt'])
})

test('removeSessionDir refuses the sessions root itself', async () => {
  const { sessions } = await sandbox()
  const outcome = await removeSessionDir(sessions, sessions)
  assert.equal(outcome.removed, false)
  assert.equal(outcome.reason, 'outside-sessions-root')
})

test('removeSessionDir removes one session directory and leaves its siblings', async () => {
  const { sessions } = await sandbox()
  const project = join(sessions, '--D-proj--')
  const one = join(project, 'session-1')
  const two = join(project, 'session-2')
  await mkdir(one, { recursive: true })
  await mkdir(two, { recursive: true })
  await writeFile(join(one, 'session.v4.jsonl.zstd'), 'x', 'utf8')

  const outcome = await removeSessionDir(sessions, one)
  assert.equal(outcome.removed, true)
  assert.equal(normalizePath(outcome.projectDir), normalizePath(project))
  assert.deepEqual(await readdir(project), ['session-2'])
})

test('removeSessionDir removes the whole session directory when handed a file inside it', async () => {
  const { sessions } = await sandbox()
  const sessionDir = join(sessions, '--D-proj--', 'session-1')
  await mkdir(sessionDir, { recursive: true })
  await writeFile(join(sessionDir, 'session.v4.jsonl.zstd'), 'x', 'utf8')

  const outcome = await removeSessionDir(sessions, join(sessionDir, 'session.v4.jsonl.zstd'))
  assert.equal(outcome.removed, true)
  assert.deepEqual(await readdir(join(sessions, '--D-proj--')), [])
})

test('removeSessionDir refuses a traversal segment', async () => {
  const { sessions } = await sandbox()
  const outcome = await removeSessionDir(sessions, join(sessions, '--D-proj--', '..', '..', 'x'))
  assert.equal(outcome.removed, false)
  assert.equal(outcome.reason, 'outside-sessions-root')
})

test('removeSessionDir reports a missing location instead of guessing one', async () => {
  const { sessions } = await sandbox()
  const outcome = await removeSessionDir(sessions, '')
  assert.equal(outcome.removed, false)
  assert.equal(outcome.reason, 'no-location')
})

test('pruneEmptyProjectDir removes only an empty project directory', async () => {
  const { sessions } = await sandbox()
  const empty = join(sessions, '--D-empty--')
  const busy = join(sessions, '--D-busy--')
  await mkdir(empty, { recursive: true })
  await mkdir(busy, { recursive: true })
  await mkdir(join(busy, 'session-1'), { recursive: true })

  assert.equal(await pruneEmptyProjectDir(sessions, empty), true)
  assert.equal(await pruneEmptyProjectDir(sessions, busy), false)
  assert.deepEqual(await readdir(sessions), ['--D-busy--'])
})

test('pruneEmptyProjectDir never removes the sessions root', async () => {
  const { sessions } = await sandbox()
  assert.equal(await pruneEmptyProjectDir(sessions, sessions), false)
  assert.deepEqual(await readdir(sessions), [])
})

test('projectDirOf mirrors the session layout', () => {
  const dir = projectDirOf(join('C:', 'dsh', 'sessions', '--D-proj--', 'session-1'))
  assert.equal(normalizePath(dir).endsWith('/sessions/--d-proj--'), true)
  assert.equal(projectDirOf(''), '')
})