import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientSource = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

/** Pull a pure function declaration out of the browser bundle and run it in node. */
function loadPureFunction(name) {
  const start = clientSource.indexOf('function ' + name + '(')
  assert.ok(start >= 0, 'missing pure function ' + name)
  let depth = 0
  let opened = false
  let end = -1
  for (let i = start; i < clientSource.length; i++) {
    const ch = clientSource[i]
    if (ch === '{') { depth++; opened = true } else if (ch === '}') {
      depth--
      if (opened && depth === 0) { end = i + 1; break }
    }
  }
  assert.ok(end > start, 'unbalanced braces for ' + name)
  return new Function(clientSource.slice(start, end) + '\nreturn ' + name)()
}

const stepOutputRate = loadPureFunction('stepOutputRate')
const smoothChartPaths = loadPureFunction('smoothChartPaths')

test('stepOutputRate anchors baseline on first sample without inventing speed', () => {
  const s0 = stepOutputRate({ out: null, at: 0, rate: 0, lastActiveAt: 0 }, 1000, 5000)
  assert.equal(s0.rate, 0)
  assert.equal(s0.out, 1000)
  const s1 = stepOutputRate(s0, 1200, 6000)
  assert.equal(s1.rate, 200)
  assert.ok(s1.lastActiveAt > 0)
})

test('stepOutputRate smooths bursts with EMA and decays to zero when idle', () => {
  let s = stepOutputRate(null, 0, 1000)
  s = stepOutputRate(s, 100, 2000) // 100 tok/s initial burst
  assert.ok(Math.abs(s.rate - 100) < 1e-6)
  s = stepOutputRate(s, 120, 3000) // 20 tok/s burst next second: smoothed down
  assert.ok(s.rate < 100 && s.rate > 20, 'expected smoothed rate, got ' + s.rate)
  for (let t = 4000; t <= 12000; t += 1000) s = stepOutputRate(s, 120, t)
  assert.equal(s.rate, 0, 'rate settles to 0 after >6s of no new output')
})

test('stepOutputRate ignores counter resets and huge reload jumps and short intervals', () => {
  const s = stepOutputRate(null, 500, 1000)
  const reset = stepOutputRate(s, 200, 2000) // outTokens went down
  assert.equal(reset.rate, 0)
  const spike = stepOutputRate(reset, 100000, 3000) // 99,800 tok/s -> ignored
  assert.equal(spike.rate, 0)
  const early = stepOutputRate(spike, 100100, 3050) // <150ms -> baseline not consumed
  assert.equal(early.out, 100000)
})

test('smoothChartPaths builds smooth line and closed area and handles flat series', () => {
  const s = smoothChartPaths([1, 3, 2, 5, 4])
  assert.ok(s && s.line.startsWith('M 0.00 ') && s.line.includes(' C '))
  assert.ok(s.area.endsWith(' L 100 30 L 0 30 Z'))
  assert.equal(smoothChartPaths([1]), null)
  assert.equal(smoothChartPaths(null), null)
  const flat = smoothChartPaths([7, 7, 7])
  assert.ok(flat.line.includes('M 0.00 19.00'))
})

test('smoothChartPaths honors fixed domain and exposes glowing endpoint point', () => {
  const s = smoothChartPaths([0.5, 0.75, 1], { min: 0.5, max: 1 })
  assert.ok(s)
  assert.equal(s.end.x, 100)
  assert.ok(s.end.y < 10, 'top of domain maps near top of viewBox, got y=' + s.end.y)
  const floor = smoothChartPaths([0, 0], { min: 0 })
  assert.ok(floor.end.y > 20, 'zero on fixed-zero baseline stays at bottom, got y=' + floor.end.y)
})

test('rate card replaces the old cache-write card in the dashboard', () => {
  assert.ok(clientSource.includes("key: 'rate', label: text('tokenRate')"))
  assert.ok(clientSource.includes('ows-card__beat'), 'compact live dot keeps Token rate label untruncated')
  assert.ok(!clientSource.includes("card('write'"))
  assert.ok(!clientSource.includes('trend.write'))
})
