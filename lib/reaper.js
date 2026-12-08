/**
 * File-system side of the recycle bin: the only code in this plugin that
 * deletes anything.
 *
 * It is a separate module for one reason — every deletion has to be proved to
 * stay inside `<dsh home>/sessions`, and that proof is worth testing on its own
 * rather than through a running DSH.
 *
 * The rules:
 *
 * 1. The path from a session snapshot is treated as a location *inside* a
 *    session directory, never as a deletion target in itself. The target is
 *    re-derived from the sessions root plus the first two path segments, so a
 *    snapshot that names a file, or a hand-edited `bin.json`, cannot aim this at
 *    a project folder, a drive root, or the sessions root.
 * 2. Segments `''`, `.` and `..` are refused; the result is a refusal reason,
 *    not a thrown error, so one bad row cannot fail a whole purge.
 * 3. A project directory is pruned only when it is empty afterwards, so a
 *    folder that gained a session since the snapshot is left alone.
 */

import { readdir, realpath, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/** Comparable form of a directory path (slashes unified, case-folded on Windows). */
export function normalizePath(value) {
  if (typeof value !== 'string' || value.length === 0) return ''
  let path = value.replace(/\\/g, '/').replace(/\/+$/, '')
  if (process.platform === 'win32') path = path.toLowerCase()
  return path
}

/** Resolve symlinks when the path exists, otherwise fall back to the spelling. */
export async function canonicalPath(value) {
  if (typeof value !== 'string' || value.length === 0) return ''
  try {
    return normalizePath(await realpath(value))
  } catch {
    return normalizePath(value)
  }
}

/** True when `child` is `root` itself or sits underneath it. */
export function isInside(root, child) {
  if (root === '' || child === '') return false
  if (child === root) return true
  return child.startsWith(root.endsWith('/') ? root : root + '/')
}

/** The project directory a session location belongs to. */
export function projectDirOf(locationPath) {
  if (typeof locationPath !== 'string' || locationPath.length === 0) return ''
  return dirname(resolve(locationPath))
}

const REPLACEMENT_RE = /[<>:"|?*]/g

function safeSegment(segment) {
  const trimmed = String(segment ?? '').trim()
  if (trimmed === '' || trimmed === '.' || trimmed === '..') return ''
  if (REPLACEMENT_RE.test(trimmed)) return ''
  return trimmed
}

/**
 * Split a session location into `[project, session]` names relative to the
 * sessions root, or `null` when the location is outside it or malformed.
 */
export function sessionSegments(sessionsRoot, locationPath) {
  const root = normalizePath(sessionsRoot)
  const absolute = normalizePath(resolve(locationPath))
  if (root === '' || absolute === '' || absolute === root) return null
  if (!isInside(root, absolute)) return null
  const relative = absolute.slice(root.length + 1)
  const parts = relative.split('/').map(safeSegment)
  if (parts.some((part) => part === '')) return null
  if (parts.length >= 2) return [parts[0], parts[1]]
  return [parts[0]]
}

/**
 * Remove the session directory a snapshot location lives in.
 *
 * Returns `{ path, projectDir, removed, reason }`: `path` is the directory that
 * was targeted, `projectDir` the folder to prune afterwards (when it exists).
 */
export async function removeSessionDir(sessionsRoot, locationPath) {
  if (typeof locationPath !== 'string' || locationPath.length === 0) {
    return { path: '', projectDir: '', removed: false, reason: 'no-location' }
  }
  const segments = sessionSegments(sessionsRoot, locationPath)
  if (segments === null) {
    return { path: '', projectDir: '', removed: false, reason: 'outside-sessions-root' }
  }
  const target = join(sessionsRoot, ...segments)
  const projectDir = segments.length >= 2 ? join(sessionsRoot, segments[0]) : ''
  try {
    await rm(target, { recursive: true, force: true })
    return { path: target, projectDir, removed: true }
  } catch (error) {
    return { path: target, projectDir, removed: false, reason: error?.message ?? String(error) }
  }
}

/** Remove a project directory if, and only if, it is empty and inside the root. */
export async function pruneEmptyProjectDir(sessionsRoot, dirPath) {
  if (typeof dirPath !== 'string' || dirPath.length === 0) return false
  const absolute = resolve(dirPath)
  const root = normalizePath(sessionsRoot)
  if (normalizePath(absolute) === root || !isInside(root, normalizePath(absolute))) return false
  try {
    const left = await readdir(absolute)
    if (left.length > 0) return false
    await rm(absolute, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}