/**
 * Hardware telemetry for the sidebar panel.
 *
 * What Windows gives us without admin rights or a kernel driver:
 *   - CPU model + exact CPU load (os.cpus() delta)
 *   - RAM total / used / free (os.totalmem / os.freemem)
 *   - NVIDIA GPU model, temperature, load, VRAM (`nvidia-smi`)
 *   - per-adapter GPU load for iGPUs via PDH `GPU Engine` counters
 *   - an ACPI thermal-zone temperature (a motherboard zone reference, NOT the
 *     exact CPU die temperature, so callers are told via `tempSource`)
 *
 * Exact CPU / iGPU die temperatures are only filled in when the user is already
 * running LibreHardwareMonitor (it publishes sensors over WMI). We never
 * install a driver, start a monitoring app, or invent a temperature.
 *
 * One long-lived PowerShell child does the slow queries on a loop and writes one
 * JSON line per sample; spawning PowerShell per request would burn CPU. The loop
 * only runs while the client keeps polling and stops after IDLE_STOP_MS without
 * requests. All parsing helpers are pure functions for unit tests.
 */

import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import os from 'node:os'

const IDLE_STOP_MS = 20_000
const RESPAWN_BACKOFF_MS = 8_000
const MIB = 1024 * 1024

export function shortCpuModel(model) {
  const raw = String(model || '').trim()
  if (!raw) return ''
  return raw
    .replace(/\s*\(R\)\s*/gi, ' ')
    .replace(/\s*\(TM\)\s*/gi, ' ')
    .replace(/\s+w\/\s+.*$/i, '')
    .replace(/\s+with\s+Radeon.*$/i, '')
    .replace(/\s+@\s+.*$/i, '')
    .replace(/^AMD\s+/i, '')
    .replace(/^Intel\s+Core\s+/i, 'Core ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function shortGpuModel(name) {
  const raw = String(name || '').trim()
  if (!raw) return ''
  return raw
    .replace(/^NVIDIA\s+/i, '')
    .replace(/^GeForce\s+/i, '')
    .replace(/^AMD\s+/i, '')
    .replace(/\s+Graphics$/i, '')
    .replace(/\s+GPU$/i, '')
    .replace(/^Radeon\s+/i, 'Radeon ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function isVirtualGpu(name) {
  return /virtual|basic render|gameviewer|parsec|sunlogin|idd|indirect display|remote display|meta virtual/i
    .test(String(name || ''))
}

export function isNvidiaGpu(name) {
  return /nvidia|geforce|quadro|rtx|gtx/i.test(String(name || ''))
}

/** Parse `nvidia-smi --format=csv,noheader,nounits` lines; VRAM converted MiB -> bytes. */
export function parseNvidiaSmiCsv(lines) {
  const arr = Array.isArray(lines) ? lines : String(lines || '').split(/\r?\n/)
  const out = []
  const num = (s) => {
    const n = Number.parseFloat(String(s ?? '').trim())
    return Number.isFinite(n) ? n : null
  }
  for (const line of arr) {
    const text = String(line || '').trim()
    if (!text) continue
    const parts = text.split(',').map((p) => p.trim())
    if (parts.length < 5) continue
    const vramUsedMib = num(parts[3])
    const vramTotalMib = num(parts[4])
    out.push({
      name: parts[0] || '',
      temp: num(parts[1]),
      usage: num(parts[2]) === null ? null : Math.min(100, Math.max(0, num(parts[2]))),
      vramUsed: vramUsedMib === null ? null : vramUsedMib * MIB,
      vramTotal: vramTotalMib === null ? null : vramTotalMib * MIB,
    })
  }
  return out
}

function timesTotal(t) {
  return (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0)
}

function sumTimes(cpus) {
  let idle = 0
  let total = 0
  for (const cpu of Array.isArray(cpus) ? cpus : []) {
    const t = cpu?.times || {}
    idle += t.idle || 0
    total += timesTotal(t)
  }
  return { idle, total }
}

export function computeCpuUsage(prev, next) {
  const a = sumTimes(prev)
  const b = sumTimes(next)
  const totalDelta = b.total - a.total
  if (totalDelta <= 0) return null
  const idleDelta = Math.max(0, b.idle - a.idle)
  const usage = ((totalDelta - idleDelta) / totalDelta) * 100
  return Math.min(100, Math.max(0, usage))
}

export function kelvinToC(value) {
  const k = Number(value)
  if (!Number.isFinite(k) || k <= 0) return null
  const c = k > 150 ? k - 273.15 : k
  if (c < -10 || c > 125) return null
  return Math.round(c * 10) / 10
}

/** Pick exact temperatures out of LibreHardwareMonitor's flat WMI Sensor list. */
export function pickLhmTemps(sensors) {
  const list = Array.isArray(sensors)
    ? sensors.filter((s) => s && String(s.sensorType || '') === 'Temperature' && Number.isFinite(Number(s.value)))
    : []
  const isCpuId = (s) => /\/(amdcpu|intelcpu|cpu)\//i.test(String(s.id || ''))
  const cpuPkg = list.find((s) => isCpuId(s) && /package|tctl|tdie/i.test(s.name || ''))
    || list.find((s) => isCpuId(s) && /ccd|core/i.test(s.name || ''))
    || list.find(isCpuId)
  const gpuCore = (kind) => list.find((s) =>
    new RegExp(`/gpu-${kind}/`, 'i').test(String(s.id || '')) && /core|temp/i.test(s.name || ''))
  return {
    cpu: cpuPkg ? Number(cpuPkg.value) : null,
    nvidiaGpu: gpuCore('nvidia') ? Number(gpuCore('nvidia').value) : null,
    amdGpu: gpuCore('amd') ? Number(gpuCore('amd').value) : null,
  }
}

/**
 * Combine DXGI adapters, PDH per-LUID load, nvidia-smi rows and optional LHM
 * sensors into the `gpus` array returned to the browser.
 */
export function mergeGpus({ adapters, gpuUsage, nvidia, lhmTemps, tzTemp } = {}) {
  const usageMap = gpuUsage && typeof gpuUsage === 'object' ? gpuUsage : {}
  const smiRows = parseNvidiaSmiCsv(nvidia || [])
  const usedSmi = new Set()
  const seenNames = new Set()
  const out = []

  for (const item of Array.isArray(adapters) ? adapters : []) {
    const parts = String(item || '').split('|')
    const luid = String(parts[0] || '').toLowerCase().replace(/^0+/, '') || '0'
    const name = (parts.slice(1).join('|') || '').trim()
    if (!name || isVirtualGpu(name)) continue
    const dedupeKey = name.toLowerCase()
    if (seenNames.has(dedupeKey)) continue
    seenNames.add(dedupeKey)

    const nvidiaGpu = isNvidiaGpu(name)
    const pdhKey = Object.keys(usageMap).find((k) => (k.toLowerCase().replace(/^0+/, '') || '0') === luid)
    const pdhVal = pdhKey !== undefined ? Number(usageMap[pdhKey]) : null

    let smi = null
    if (nvidiaGpu && smiRows.length > 0) {
      let idx = smiRows.findIndex((r, i) => !usedSmi.has(i) && r.name === name)
      if (idx < 0) idx = smiRows.findIndex((_, i) => !usedSmi.has(i))
      if (idx >= 0) {
        smi = smiRows[idx]
        usedSmi.add(idx)
      }
    }
    const lhmGpuTemp = nvidiaGpu ? lhmTemps?.nvidiaGpu : lhmTemps?.amdGpu

    let temp = null
    let tempSource = null
    if (smi && smi.temp !== null) {
      temp = smi.temp
      tempSource = 'nvidia-smi'
    } else if (lhmGpuTemp !== undefined && lhmGpuTemp !== null) {
      temp = lhmGpuTemp
      tempSource = 'lhm'
    } else if (!nvidiaGpu) {
      temp = tzTemp ?? null
      tempSource = temp !== null ? 'thermal-zone' : null
    }

    let usage = null
    if (smi && smi.usage !== null) usage = smi.usage
    else if (pdhVal !== null && Number.isFinite(pdhVal)) usage = Math.min(100, Math.max(0, pdhVal))

    out.push({
      id: luid,
      name,
      shortName: shortGpuModel(name),
      kind: nvidiaGpu ? 'nvidia' : 'gpu',
      usage,
      temp,
      tempSource,
      vramUsed: smi ? smi.vramUsed : null,
      vramTotal: smi ? smi.vramTotal : null,
    })
  }

  // Hosts where DXGI enumeration failed can still report nvidia-smi cards.
  for (let i = 0; i < smiRows.length; i++) {
    if (usedSmi.has(i)) continue
    const r = smiRows[i]
    out.push({
      id: `smi-${out.length}`,
      name: r.name,
      shortName: shortGpuModel(r.name),
      kind: 'nvidia',
      usage: r.usage,
      temp: r.temp,
      tempSource: r.temp !== null ? 'nvidia-smi' : null,
      vramUsed: r.vramUsed,
      vramTotal: r.vramTotal,
    })
  }

  // Put discrete NVIDIA cards first so the panel defaults to the dGPU.
  out.sort((a, b) => (a.kind === 'nvidia' ? 0 : 1) - (b.kind === 'nvidia' ? 0 : 1))
  return out
}

const PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$src = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
public static class OwsDxPdh {
  [StructLayout(LayoutKind.Sequential)] public struct LUID { public uint LowPart; public int HighPart; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DXGI_ADAPTER_DESC {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
    public uint VendorId, DeviceId, SubSysId, Revision;
    public IntPtr DedicatedVideoMemory, DedicatedSystemMemory, SharedSystemMemory;
    public LUID AdapterLuid;
  }
  [ComImport, Guid("2411e7e1-12ac-4ccf-bd14-9798e8534dc0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IDXGIAdapter {
    [PreserveSig] int SetPrivateData(ref Guid Name, uint DataSize, IntPtr pData);
    [PreserveSig] int SetPrivateDataInterface(ref Guid Name, IntPtr pUnknown);
    [PreserveSig] int GetPrivateData(ref Guid Name, ref uint pDataSize, IntPtr pData);
    [PreserveSig] int GetParent(ref Guid riid, out IntPtr ppParent);
    [PreserveSig] int EnumOutputs(uint Output, out IntPtr ppOutput);
    [PreserveSig] int GetDesc(out DXGI_ADAPTER_DESC pDesc);
  }
  [ComImport, Guid("7b7166ec-21c7-44ae-b21a-c9ae321ae369"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IDXGIFactory {
    [PreserveSig] int SetPrivateData(ref Guid Name, uint DataSize, IntPtr pData);
    [PreserveSig] int SetPrivateDataInterface(ref Guid Name, IntPtr pUnknown);
    [PreserveSig] int GetPrivateData(ref Guid Name, ref uint pDataSize, IntPtr pData);
    [PreserveSig] int GetParent(ref Guid riid, out IntPtr ppParent);
    [PreserveSig] int EnumAdapters(uint Adapter, out IntPtr ppAdapter);
  }
  [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid riid, out IDXGIFactory ppFactory);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhOpenQuery(string dataSource, IntPtr userData, out IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhAddEnglishCounter(IntPtr query, string fullCounterPath, IntPtr userData, out IntPtr counter);
  [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhGetFormattedCounterArray(IntPtr counter, uint dwFormat, ref uint lpdwBufferSize, out uint lpcItems, IntPtr itemBuffer);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhGetFormattedCounterArray(IntPtr counter, uint dwFormat, ref uint lpdwBufferSize, out uint lpcItems, byte[] itemBuffer);
  static readonly Regex LuidRe = new Regex("_luid_0x[0-9a-fA-F]+_0x([0-9a-fA-F]+)_", RegexOptions.Compiled);

  public static List<string> ListGpus() {
    var list = new List<string>();
    try {
      Guid iid = new Guid("7b7166ec-21c7-44ae-b21a-c9ae321ae369");
      IDXGIFactory f; if (CreateDXGIFactory1(ref iid, out f) != 0) return list;
      for (uint i = 0; i < 16; i++) {
        IntPtr p; if (f.EnumAdapters(i, out p) != 0) break;
        var a = (IDXGIAdapter)Marshal.GetObjectForIUnknown(p);
        DXGI_ADAPTER_DESC d; a.GetDesc(out d);
        list.Add(d.AdapterLuid.LowPart.ToString("x") + "|" + d.Description);
        Marshal.ReleaseComObject(a); Marshal.Release(p);
      }
      Marshal.ReleaseComObject(f);
    } catch {}
    return list;
  }
  public static IntPtr OpenGpuQuery(out IntPtr counter) {
    IntPtr q, c; counter = IntPtr.Zero;
    if (PdhOpenQuery(null, IntPtr.Zero, out q) != 0) return IntPtr.Zero;
    if (PdhAddEnglishCounter(q, "\\\\GPU Engine(*)\\\\Utilization Percentage", IntPtr.Zero, out c) != 0) return IntPtr.Zero;
    counter = c; PdhCollectQueryData(q); return q;
  }
  public static Dictionary<string, double> ReadGpuUsage(IntPtr q, IntPtr c) {
    var res = new Dictionary<string, double>();
    if (q == IntPtr.Zero) return res;
    try {
      PdhCollectQueryData(q);
      uint size = 0, items = 0;
      PdhGetFormattedCounterArray(c, 0x00000200, ref size, out items, IntPtr.Zero);
      if (size == 0) return res;
      byte[] buf = new byte[size];
      if (PdhGetFormattedCounterArray(c, 0x00000200, ref size, out items, buf) != 0) return res;
      GCHandle pin = GCHandle.Alloc(buf, GCHandleType.Pinned);
      try {
        IntPtr basePtr = pin.AddrOfPinnedObject();
        int stride = Marshal.SizeOf(typeof(PdhItem));
        for (int i = 0; i < (int)items; i++) {
          IntPtr ptr = IntPtr.Add(basePtr, i * stride);
          string name = Marshal.PtrToStringUni(Marshal.ReadIntPtr(ptr, 0));
          if (name == null) continue;
          var m = LuidRe.Match(name);
          if (!m.Success) continue;
          double val = BitConverter.Int64BitsToDouble(Marshal.ReadInt64(ptr, 16));
          string key = m.Groups[1].Value.ToLowerInvariant();
          double cur; res.TryGetValue(key, out cur);
          res[key] = Math.Min(100.0, cur + Math.Max(0, Math.Min(100, val)));
        }
      } finally { pin.Free(); }
    } catch {}
    return res;
  }
  [StructLayout(LayoutKind.Sequential)] public struct PdhItem { public IntPtr name; public uint status; public double value; }
}
'@
try { Add-Type -TypeDefinition $src -Language CSharp } catch {}
$gpus = @()
try { $gpus = [OwsDxPdh]::ListGpus() } catch {}
$q = [IntPtr]::Zero
$c = [IntPtr]::Zero
try { $q = [OwsDxPdh]::OpenGpuQuery([ref]$c) } catch {}
$lhm = @()
$tick = 0
while ($true) {
  try {
    $usage = @{}
    if ($q -ne [IntPtr]::Zero) { $usage = [OwsDxPdh]::ReadGpuUsage($q, $c) }
    $tz = $null
    $t = Get-CimInstance -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($t -and $t.Temperature -gt 0) { $tz = [double]$t.Temperature }
    if (($tick % 6) -eq 0) {
      $s = Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Sensor -ErrorAction SilentlyContinue
      if ($s) {
        $lhm = @($s | ForEach-Object { @{ sensorType = [string]$_.SensorType; name = [string]$_.Name; value = [double]$_.Value; id = [string]$_.Identifier } })
      } else { $lhm = @() }
    }
    $smi = @()
    $smiRaw = & nvidia-smi --query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>$null
    if ($LASTEXITCODE -eq 0 -and $smiRaw) { $smi = @($smiRaw) }
    $obj = [ordered]@{
      ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      adapters = $gpus
      gpuUsage = $usage
      tzKelvin = $tz
      nvidia = $smi
      lhm = $lhm
    }
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 5))
    [Console]::Out.Flush()
  } catch {}
  $tick++
  Start-Sleep -Milliseconds 1300
}
`

export class HardwareMonitor {
  constructor(options = {}) {
    this.spawnImpl = options.spawnImpl || spawn
    this.platform = options.platform || process.platform
    this.proc = null
    this.rl = null
    this.lastSample = null
    this.lastSpawnAt = 0
    this.lastRequestAt = 0
    this.prevCpuTimes = null
    this.lastCpuSampleAt = 0
    this.stopped = false
    this.idleTimer = null
  }

  ingestLine(line) {
    try {
      const data = JSON.parse(line)
      if (data && typeof data === 'object' && Array.isArray(data.adapters)) this.lastSample = data
    } catch {
      // Ignore non-JSON stdout lines (e.g. Add-Type host chatter).
    }
  }

  ensureRunning() {
    this.lastRequestAt = Date.now()
    if (this.platform !== 'win32' || this.stopped) return
    if (!this.proc && Date.now() - this.lastSpawnAt >= RESPAWN_BACKOFF_MS) {
      this.startWorker()
    }
    if (!this.idleTimer) {
      this.idleTimer = setInterval(() => {
        if (Date.now() - this.lastRequestAt > IDLE_STOP_MS) this.stopWorker()
      }, 5000)
      if (typeof this.idleTimer.unref === 'function') this.idleTimer.unref()
    }
  }

  startWorker() {
    this.lastSpawnAt = Date.now()
    let child
    try {
      child = this.spawnImpl('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-Command', PS_SCRIPT,
      ], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    } catch {
      return
    }
    this.proc = child
    const rl = createInterface({ input: child.stdout })
    this.rl = rl
    rl.on('line', (line) => this.ingestLine(line))
    const onGone = () => {
      if (this.proc !== child) return
      try { rl.close() } catch { /* ignore */ }
      this.rl = null
      this.proc = null
    }
    child.on('error', onGone)
    child.on('exit', onGone)
  }

  stopWorker() {
    const child = this.proc
    this.proc = null
    if (this.rl) {
      try { this.rl.close() } catch { /* ignore */ }
      this.rl = null
    }
    if (child) {
      try { child.kill() } catch { /* already gone */ }
    }
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
  }

  stop() {
    this.stopped = true
    this.stopWorker()
  }

  snapshot() {
    this.ensureRunning()

    const now = Date.now()
    const cpus = os.cpus()
    let cpuUsage = null
    if (this.prevCpuTimes && now - this.lastCpuSampleAt >= 250) {
      cpuUsage = computeCpuUsage(this.prevCpuTimes, cpus)
      this.prevCpuTimes = cpus
      this.lastCpuSampleAt = now
    } else if (!this.prevCpuTimes) {
      this.prevCpuTimes = cpus
      this.lastCpuSampleAt = now
    }
    const model = String(cpus?.[0]?.model || os.model?.() || '').trim()
    const totalMem = os.totalmem()
    const freeMem = os.freemem()

    const sample = this.lastSample
    const lhmTemps = pickLhmTemps(sample?.lhm)
    let cpuTemp = null
    let cpuTempSource = null
    if (lhmTemps.cpu !== null) {
      cpuTemp = lhmTemps.cpu
      cpuTempSource = 'lhm'
    } else if (sample) {
      const tz = kelvinToC(sample.tzKelvin)
      if (tz !== null) {
        cpuTemp = tz
        cpuTempSource = 'thermal-zone'
      }
    }

    let gpus = sample
      ? mergeGpus({
        adapters: sample.adapters,
        gpuUsage: sample.gpuUsage,
        nvidia: sample.nvidia,
        lhmTemps,
        tzTemp: kelvinToC(sample.tzKelvin),
      })
      : []
    if (this.platform === 'win32' && (!sample || gpus.length === 0)) {
      const cachedSmi = this._lastFallbackSmi
      if (cachedSmi && gpus.length === 0) {
        gpus = mergeGpus({
          nvidia: cachedSmi.raw,
          adapters: cachedSmi.raw.map((line, i) => `smi${i}|${String(line).split(',')[0]}`),
        })
      }
      if (!this._fallbackBusy && (!cachedSmi || Date.now() - cachedSmi.at > 3000)) {
        this._fallbackBusy = true
        execFile('nvidia-smi', ['--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { timeout: 2000, windowsHide: true }, (err, stdout) => {
          this._fallbackBusy = false
          if (!err && stdout) {
            const lines = String(stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
            this._lastFallbackSmi = { at: Date.now(), raw: lines }
          }
        })
      }
    }

    return this._buildCpuResponse(model, cpuUsage, cpuTemp, cpuTempSource, totalMem, freeMem, gpus)
  }

  _buildCpuResponse(model, cpuUsage, cpuTemp, cpuTempSource, totalMem, freeMem, gpus) {
    return {
      ok: true,
      cpu: {
        model,
        shortModel: shortCpuModel(model),
        cores: Array.isArray(os.cpus()) ? os.cpus().length : null,
        usage: cpuUsage === null ? null : Math.round(cpuUsage),
        temp: cpuTemp,
        tempSource: cpuTempSource,
      },
      gpus,
      mem: {
        total: totalMem,
        free: freeMem,
        used: Math.max(0, totalMem - freeMem),
      },
      warmingUp: !this.lastSample && this.platform === 'win32',
      ts: Date.now(),
    }
  }
}
