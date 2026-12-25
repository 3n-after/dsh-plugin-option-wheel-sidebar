/**
 * Unit tests for hardware telemetry helpers, the HardwareMonitor worker
 * lifecycle (with a fake child process — never a real PowerShell or app launch),
 * and the `/hardware` HTTP route contract.
 */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import {
  HardwareMonitor,
  computeCpuUsage,
  isNvidiaGpu,
  isVirtualGpu,
  kelvinToC,
  mergeGpus,
  parseNvidiaSmiCsv,
  pickLhmTemps,
  shortCpuModel,
  shortGpuModel,
} from '../lib/hardware.js'

const ORIGIN = 'http://127.0.0.1:4321'

test('shortCpuModel and shortGpuModel trim vendor noise without mangling product names', () => {
  assert.equal(shortCpuModel('AMD Ryzen 7 8845H w/ Radeon 780M Graphics      '), 'Ryzen 7 8845H')
  assert.equal(shortCpuModel('Intel(R) Core(TM) i7-13700H CPU @ 2.40GHz'), 'Core i7-13700H CPU')
  assert.equal(shortGpuModel('NVIDIA GeForce RTX 4060 Laptop GPU'), 'RTX 4060 Laptop')
  assert.equal(shortGpuModel('AMD Radeon 780M Graphics'), 'Radeon 780M')
  assert.equal(shortCpuModel(''), '')
  assert.equal(shortGpuModel(null), '')
})

test('isVirtualGpu and isNvidiaGpu classify adapters', () => {
  assert.ok(isVirtualGpu('GameViewer Virtual Display Adapter'))
  assert.ok(isVirtualGpu('Microsoft Basic Render Driver'))
  assert.ok(!isVirtualGpu('AMD Radeon 780M Graphics'))
  assert.ok(!isVirtualGpu('NVIDIA GeForce RTX 4060 Laptop GPU'))
  assert.ok(isNvidiaGpu('NVIDIA GeForce RTX 4060 Laptop GPU'))
  assert.ok(!isNvidiaGpu('AMD Radeon 780M Graphics'))
})

test('parseNvidiaSmiCsv handles comma rows, N/A and blank lines and converts MiB to bytes', () => {
  const rows = parseNvidiaSmiCsv('NVIDIA GeForce RTX 4060 Laptop GPU, 49, 31, 1557, 8188\n\n')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'NVIDIA GeForce RTX 4060 Laptop GPU')
  assert.equal(rows[0].temp, 49)
  assert.equal(rows[0].usage, 31)
  assert.equal(rows[0].vramUsed, 1557 * 1024 * 1024)
  assert.equal(rows[0].vramTotal, 8188 * 1024 * 1024)

  const na = parseNvidiaSmiCsv(['NVIDIA RTX A2000, N/A, 105, N/A, 4096'])
  assert.equal(na[0].temp, null)
  assert.equal(na[0].usage, 100, 'usage clamped to 100')
  assert.equal(na[0].vramUsed, null)
  assert.deepEqual(parseNvidiaSmiCsv(''), [])
})

test('computeCpuUsage computes non-idle delta percentage from cumulative CPU times', () => {
  const prev = [{ times: { user: 50, nice: 0, sys: 50, idle: 100, irq: 0 } }]
  const next = [{ times: { user: 80, nice: 0, sys: 70, idle: 150, irq: 0 } }]
  // total delta = 100, idle delta = 50 -> 50% busy
  assert.equal(computeCpuUsage(prev, next), 50)
  assert.equal(computeCpuUsage(next, next), null, 'zero delta returns null rather than NaN')
})

test('kelvinToC accepts ACPI Kelvin and Celsius without letting out-of-range values through', () => {
  assert.equal(kelvinToC(321.15), 48)
  assert.equal(kelvinToC(47.5), 47.5)
  assert.equal(kelvinToC(0), null)
  assert.equal(kelvinToC(999), null)
  assert.equal(kelvinToC('bad'), null)
})

test('pickLhmTemps finds CPU package and GPU core sensors only when present', () => {
  const picked = pickLhmTemps([
    { sensorType: 'Load', name: 'CPU Total', value: 40, id: '/amdcpu/0/load/0' },
    { sensorType: 'Temperature', name: 'CPU Package', value: 63.5, id: '/amdcpu/0/temperature/2' },
    { sensorType: 'Temperature', name: 'GPU Core', value: 54, id: '/gpu-nvidia/0/temperature/0' },
    { sensorType: 'Temperature', name: 'GPU Core', value: 44, id: '/gpu-amd/0/temperature/0' },
  ])
  assert.deepEqual(picked, { cpu: 63.5, nvidiaGpu: 54, amdGpu: 44 })
  assert.equal(pickLhmTemps(undefined).cpu, null)
})

test('mergeGpus deduplicates LUIDs, drops virtual adapters, keeps NVIDIA first with exact temps', () => {
  const gpus = mergeGpus({
    adapters: [
      '1728f|AMD Radeon 780M Graphics',
      '1860a|NVIDIA GeForce RTX 4060 Laptop GPU',
      '1a2b3|NVIDIA GeForce RTX 4060 Laptop GPU',
      '30001|GameViewer Virtual Display Adapter',
    ],
    gpuUsage: { '1728f': 12.4 },
    nvidia: ['NVIDIA GeForce RTX 4060 Laptop GPU, 51, 37, 1500, 8188'],
    tzTemp: 46,
  })
  assert.equal(gpus.length, 2)
  assert.equal(gpus[0].kind, 'nvidia')
  assert.equal(gpus[0].shortName, 'RTX 4060 Laptop')
  assert.equal(gpus[0].usage, 37)
  assert.equal(gpus[0].temp, 51)
  assert.equal(gpus[0].tempSource, 'nvidia-smi')
  assert.equal(gpus[1].name, 'AMD Radeon 780M Graphics')
  assert.equal(gpus[1].usage, 12.4)
  assert.equal(gpus[1].temp, 46)
  assert.equal(gpus[1].tempSource, 'thermal-zone')
})

test('HardwareMonitor prefers LHM exact CPU temp over ACPI thermal zone and stops its worker on dispose', () => {
  let spawned = 0
  let killed = 0
  const children = []
  const fakeSpawn = () => {
    spawned += 1
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.kill = () => { killed += 1; return true }
    children.push(child)
    return child
  }
  const mon = new HardwareMonitor({ platform: 'win32', spawnImpl: fakeSpawn })
  try {
    const first = mon.snapshot()
    assert.equal(spawned, 1, 'spawns one persistent PowerShell worker on first request')
    assert.equal(first.ok, true)
    assert.ok(first.mem.total > 0)
    assert.equal(first.warmingUp, true)

    children[0].stdout.write('not-json\n' + JSON.stringify({
      ts: Date.now(),
      adapters: ['1728f|AMD Radeon 780M Graphics'],
      gpuUsage: { '1728f': 20 },
      tzKelvin: 320,
      nvidia: [],
      lhm: [{ sensorType: 'Temperature', name: 'CPU Package', value: 58.2, id: '/amdcpu/0/temperature/1' }],
    }) + '\n')

    mon.snapshot()
    assert.equal(mon.snapshot().cpu.temp, 58.2)
    assert.equal(mon.snapshot().cpu.tempSource, 'lhm')
    assert.equal(mon.snapshot().gpus[0].tempSource, 'thermal-zone')
    mon.snapshot()
    assert.equal(spawned, 1, 'reuses the running worker instead of spawning per request')

    mon.stop()
    assert.equal(killed, 1)
    assert.equal(mon.proc, null)
    mon.snapshot()
    assert.equal(spawned, 1, 'never respawns after stop()')
  } finally {
    mon.stop()
  }
})

test('HardwareMonitor never spawns a PowerShell worker off Windows', () => {
  const mon = new HardwareMonitor({ platform: 'linux', spawnImpl: () => { throw new Error('must not spawn') } })
  const snap = mon.snapshot()
  assert.equal(snap.ok, true)
  assert.equal(snap.gpus.length, 0)
  assert.equal(snap.warmingUp, false)
  mon.stop()
})

test('/hardware route requires GET and loopback and disposes its monitor with the plugin effect', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const home = await mkdtemp(join(tmpdir(), 'ows-hw-route-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = home

  let stopped = 0
  let calls = 0
  const stubMonitor = {
    snapshot() {
      calls += 1
      return { ok: true, cpu: { usage: 25 }, gpus: [], mem: { total: 10, free: 4, used: 6 } }
    },
    stop() { stopped += 1 },
  }

  const routes = new Map()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    get(key) {
      if (key === 'optionWheelHardwareMonitor') return stubMonitor
      if (key === 'webServer') return { getOrigin: () => ORIGIN }
      if (key === 'sessionPersistence') return { list: async () => [] }
      return undefined
    },
    inject(deps, cb) {
      cb({
        effect(fn) {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
          return dispose
        },
        webServer: { register(spec) { routes.set(spec.path, spec.handler); return () => {} } },
      })
    },
  }

  try {
    const mod = await import('../index.js?' + Math.random())
    await mod.apply(ctx)
    const handler = routes.get('/option-wheel-sidebar/hardware')
    assert.ok(handler, '/hardware route registered')

    const invoke = async (method, remote = '127.0.0.1', headers = {}) => {
      const res = { statusCode: 0, payload: '', setHeader() {}, end(p) { this.payload = p } }
      await handler({ method, headers, socket: { remoteAddress: remote } }, res)
      return res
    }

    const ok = await invoke('GET')
    assert.equal(ok.statusCode, 200)
    assert.equal(JSON.parse(ok.payload).cpu.usage, 25)
    assert.equal(calls, 1)

    const post = await invoke('POST')
    assert.equal(post.statusCode, 405)

    const remote = await invoke('GET', '192.168.1.5')
    assert.equal(remote.statusCode, 403)

    for (const fn of disposers) fn()
    assert.equal(stopped, 1, 'hardware monitor stopped when the plugin effect is disposed')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await rm(home, { recursive: true, force: true })
  }
})
