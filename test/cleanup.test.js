import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { collectCleanupPlan, extractSessionArtifacts } from '../lib/artifacts.js'
import { normalizePath } from '../lib/reaper.js'

function line(event) {
  return JSON.stringify(event)
}

async function makeLog(dir, name, events) {
  await mkdir(dir, { recursive: true })
  const file = join(dir, name)
  await writeFile(file, events.map(line).join('\n') + '\n', 'utf8')
  return file
}

test('extractSessionArtifacts parses writes, patches, presentations and installs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ows-artifacts-'))
  const project = join(root, 'project')
  await mkdir(project, { recursive: true })
  const log = await makeLog(join(root, 'logs'), 'session.v4.jsonl', [
    { type: 'session', time: 1000, data: { id: 's1', cwd: project } },
    { type: 'tool/call', time: 2000, data: { name: 'write', turn: 1, step: 1, arguments: JSON.stringify({ file_path: 'a.txt' }) } },
    { type: 'tool/call', time: 2100, data: { name: 'edit', turn: 1, step: 2, arguments: JSON.stringify({ file_path: join(project, 'b.txt') }) } },
    { type: 'tool/call', time: 2200, data: { name: 'apply_patch', turn: 1, step: 3, arguments: JSON.stringify({ input: '*** Begin Patch\n*** Add File: sub/c.txt\n+hi\n*** End Patch' }) } },
    { type: 'tool/call', time: 2300, data: { name: 'present', turn: 1, step: 4, arguments: JSON.stringify({ files: ['d.md'] }) } },
    { type: 'tool/call', time: 2400, data: { name: 'pwsh', turn: 1, step: 5, arguments: JSON.stringify({ command: 'npm install express lodash --save' }) } },
  ])
  const state = await extractSessionArtifacts(log)
  assert.equal(state.ok, true)
  assert.equal(state.cwd, project)
  assert.equal(state.created.size, 2)
  assert.equal(state.modified.size, 1)
  assert.equal(state.presented.size, 1)
  assert.deepEqual(state.installs.map((item) => item.name).sort(), ['express', 'lodash'])
  const createdKeys = [...state.created.keys()].map(normalizePath).sort()
  assert.deepEqual(createdKeys, [normalizePath(join(project, 'a.txt')), normalizePath(join(project, 'sub', 'c.txt'))].sort())
})

test('collectCleanupPlan separates produced files, deps, logs and shared usage', async () => {
  const now = Date.now()
  const past = now - 300_000
  const root = await mkdtemp(join(tmpdir(), 'ows-plan-'))
  const home = join(root, 'home')
  const sessionsRoot = join(home, 'sessions')
  const project = join(root, 'project')
  const otherProject = join(root, 'other-project')
  await mkdir(project, { recursive: true })
  await mkdir(otherProject, { recursive: true })
  const produced = join(project, 'new.txt')
  const config = join(project, 'config.json')
  const existing = join(project, 'existing.txt')
  await writeFile(produced, 'new', 'utf8')
  await writeFile(config, '{}', 'utf8')
  await writeFile(existing, 'old', 'utf8')
  await mkdir(join(project, 'node_modules', 'express'), { recursive: true })
  await writeFile(join(project, 'node_modules', 'express', 'index.js'), 'module.exports = {}\n', 'utf8')
  await writeFile(join(otherProject, 'package.json'), JSON.stringify({ dependencies: { express: '^5.0.0' } }), 'utf8')

  const logDir = join(sessionsRoot, '--proj--', 'session-a')
  const logFile = await makeLog(logDir, 'session.v4.jsonl', [
    { type: 'session', time: past, data: { id: 's1', cwd: project, createdAt: past } },
    { type: 'tool/call', time: past + 1, data: { name: 'write', turn: 1, step: 1, arguments: JSON.stringify({ file_path: produced }) } },
    { type: 'tool/call', time: past + 2, data: { name: 'write', turn: 1, step: 2, arguments: JSON.stringify({ file_path: config }) } },
    { type: 'tool/call', time: past + 3, data: { name: 'edit', turn: 1, step: 3, arguments: JSON.stringify({ file_path: existing }) } },
    { type: 'tool/call', time: past + 4, data: { name: 'pwsh', turn: 1, step: 4, arguments: JSON.stringify({ command: 'npm install express' }) } },
  ])
  const otherLog = await makeLog(join(sessionsRoot, '--other--', 'session-b'), 'session.v4.jsonl', [
    { type: 'session', time: past, data: { id: 's2', cwd: otherProject, createdAt: past } },
    { type: 'tool/call', time: past + 5, data: { name: 'read', turn: 1, step: 1, arguments: JSON.stringify({ file_path: produced }) } },
  ])

  const plan = await collectCleanupPlan({
    entry: { kind: 'session', refId: 's1', label: 'Build' },
    sessions: [{ id: 's1', label: 'Build', cwd: project, locationPath: logFile }],
    home,
    sessionsRoot,
    workspaces: [{ id: 'w2', title: 'Other App', path: otherProject }],
    otherSessions: [{ id: 's2', label: 'Other chat', cwd: otherProject, locationPath: otherLog }],
  })

  const byPath = new Map(plan.items.map((item) => [normalizePath(item.path), item]))
  const producedItem = byPath.get(normalizePath(produced))
  assert.ok(producedItem, 'produced file listed')
  assert.equal(producedItem.category, 'producedFile')
  assert.equal(producedItem.shared, true)
  assert.equal(producedItem.defaultDelete, false)
  assert.ok(producedItem.usage.some((usage) => usage.type === 'session'), 'session usage named')
  assert.match(producedItem.reason || '', /Other chat/)

  const configItem = byPath.get(normalizePath(config))
  assert.ok(configItem, 'config listed')
  assert.equal(configItem.category, 'producedConfig')
  assert.equal(configItem.defaultDelete, true)
  assert.equal(configItem.shared, false)

  const existingItem = byPath.get(normalizePath(existing))
  assert.ok(existingItem, 'existing modified file listed as kept')
  assert.equal(existingItem.category, 'modifiedFile')
  assert.equal(existingItem.deletable, false)

  const depItem = plan.items.find((item) => item.category === 'dependency' && item.packageName === 'express')
  assert.ok(depItem, 'dependency listed')
  assert.equal(depItem.shared, true)
  assert.equal(depItem.defaultDelete, false)
  assert.ok(depItem.usage.some((usage) => usage.type === 'manifest'))
  assert.ok(depItem.usage.some((usage) => usage.name === 'Other App'))

  const sessionItem = plan.items.find((item) => item.category === 'session')
  assert.ok(sessionItem, 'session log listed')
  assert.equal(sessionItem.deletable, true)
  assert.equal(sessionItem.defaultDelete, false)
  assert.equal(sessionItem.shared, false)
})
