import { readFile, readdir, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { createZstdDecompress, zstdDecompressSync } from 'node:zlib'
import { join } from 'node:path'

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd]
// Never try to inflate something absurd: a session log that large is not
// something we want to parse in the plugin host process.
export const MAX_COMPRESSED_BYTES = 64 * 1024 * 1024
export const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024

async function resolveLogFile(locationPath) {
  if (typeof locationPath !== 'string' || locationPath.length === 0) {
    return { ok: false, reason: 'no-location' }
  }
  let info
  try {
    info = await stat(locationPath)
  } catch {
    return { ok: false, reason: 'missing' }
  }
  if (info.isFile()) return { ok: true, file: locationPath }
  if (!info.isDirectory()) return { ok: false, reason: 'not-file-or-directory' }
  let names
  try {
    names = await readdir(locationPath)
  } catch (error) {
    return { ok: false, reason: error?.message ?? String(error) }
  }
  const candidates = []
  for (const name of names) {
    if (!/\.jsonl(\.zstd)?$/i.test(name)) continue
    try {
      const fileInfo = await stat(join(locationPath, name))
      if (fileInfo.isFile()) candidates.push({ file: join(locationPath, name), mtime: fileInfo.mtimeMs, size: fileInfo.size })
    } catch {}
  }
  if (candidates.length === 0) return { ok: false, reason: 'no-log-file' }
  candidates.sort((a, b) => b.mtime - a.mtime || b.size - a.size)
  return { ok: true, file: candidates[0].file }
}

/**
 * Read and (when needed) decompress one session log. Returns decoded text;
 * never throws. `file` is the concrete log file that was read.
 */
export async function readSessionLogText(locationPath) {
  const resolved = await resolveLogFile(locationPath)
  if (!resolved.ok) return { ok: false, reason: resolved.reason, text: '', file: '' }
  const file = resolved.file
  let info
  try {
    info = await stat(file)
  } catch {
    return { ok: false, reason: 'missing', text: '', file }
  }
  if (info.size > MAX_COMPRESSED_BYTES) {
    return { ok: false, reason: 'too-large', text: '', file }
  }
  let buffer
  try {
    buffer = await readFile(file)
  } catch (error) {
    return { ok: false, reason: error?.message ?? String(error), text: '', file }
  }
  const isZstdMagic = buffer.length >= 4 && ZSTD_MAGIC.every((byte, index) => buffer[index] === byte)
  if (isZstdMagic || /\.zstd$/i.test(file)) {
    try {
      const out = zstdDecompressSync(buffer)
      if (out.length > MAX_UNCOMPRESSED_BYTES) {
        return { ok: false, reason: 'too-large', text: '', file }
      }
      return { ok: true, reason: '', text: out.toString('utf8'), file }
    } catch (error) {
      return { ok: false, reason: `zstd: ${error?.message ?? String(error)}`, text: '', file }
    }
  }
  return { ok: true, reason: '', text: buffer.toString('utf8'), file }
}

async function locateLog(locationPath) {
  return resolveLogFile(locationPath)
}

/**
 * Stream decoded log text chunk by chunk. Used for large logs (tens of MB
 * compressed) where holding the whole decoded string would be wasteful.
 * `onChunk` receives strings in file order and may be async.
 */
export async function streamSessionLogText(locationPath, onChunk) {
  const resolved = await locateLog(locationPath)
  if (!resolved.ok) return { ok: false, reason: resolved.reason, file: '', bytes: 0 }
  const file = resolved.file
  let info
  try {
    info = await stat(file)
  } catch {
    return { ok: false, reason: 'missing', file, bytes: 0 }
  }
  if (info.size > MAX_COMPRESSED_BYTES) return { ok: false, reason: 'too-large', file, bytes: 0 }
  const isZstd = /\.zstd$/i.test(file)
  const source = createReadStream(file)
  const decoder = new StringDecoder('utf8')
  const stream = isZstd ? source.pipe(createZstdDecompress()) : source
  let bytes = 0
  let aborted = false
  try {
    for await (const chunk of stream) {
      bytes += chunk.length
      if (bytes > MAX_UNCOMPRESSED_BYTES) {
        aborted = true
        stream.destroy()
        source.destroy()
        break
      }
      const text = decoder.write(chunk)
      if (text.length > 0) await onChunk(text)
    }
    const tail = decoder.end()
    if (!aborted && tail.length > 0) await onChunk(tail)
    return { ok: !aborted, reason: aborted ? 'too-large' : '', file, bytes }
  } catch (error) {
    source.destroy()
    return { ok: false, reason: error?.message ?? String(error), file, bytes }
  }
}

/**
 * Parse a session log line by line without loading the whole file.
 * `onLine` receives each non-empty trimmed line; JSON parsing stays with the
 * caller so malformed lines can be skipped individually.
 */
export async function forEachSessionLogLine(locationPath, onLine) {
  let carry = ''
  let lineCount = 0
  const result = await streamSessionLogText(locationPath, async (chunk) => {
    carry += chunk
    const parts = carry.split('\n')
    carry = parts.pop() ?? ''
    for (const part of parts) {
      const line = part.trim()
      if (line.length === 0) continue
      lineCount += 1
      await onLine(line)
    }
    // A single absurd line should not exhaust memory.
    if (carry.length > 64 * 1024 * 1024) carry = ''
  })
  const last = carry.trim()
  if (result.ok && last.length > 0) {
    lineCount += 1
    await onLine(last)
  }
  return { ...result, lines: lineCount }
}
