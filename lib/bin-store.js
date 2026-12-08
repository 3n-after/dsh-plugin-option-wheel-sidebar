/**
 * Recycle-bin store for the option-wheel sidebar.
 *
 * The bin is a small JSON document at `~/.dsh/plugins/option-wheel-sidebar/bin.json`.
 * It records *what* was removed and *enough to put it back* — never a copy of
 * anything. Restoring a workspace means re-registering its path and re-linking
 * its sessions; restoring a session means un-archiving it. That keeps the bin
 * cheap and makes "permanently delete" mean exactly one thing: drop the record,
 * and optionally the session files the Host wrote.
 *
 * Writes are atomic (temp file + rename) and serialized with a directory lock,
 * so two DSH windows cannot interleave a read-modify-write on the same list.
 * `OPTION_WHEEL_HOME` overrides the base directory; the tests use it.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const PLUGIN_ID = 'option-wheel-sidebar'

const LOCK_TIMEOUT_MS = 8_000
const LOCK_STALE_MS = 10_000

/** How many records the bin keeps before the oldest are dropped. */
export const MAX_ENTRIES = 500

/**
 * The DSH home directory.
 *
 * `DSH_HOME` wins when set, which is what the session store honours too, so the
 * purge step deletes from the directory the Host actually writes to.
 */
export function dshHome(env = process.env) {
  const override = env?.DSH_HOME
  if (typeof override === 'string' && override.length > 0) return override
  return join(homedir(), '.dsh')
}

export function baseHome() {
  const override = process.env.OPTION_WHEEL_HOME
  if (typeof override === 'string' && override.length > 0) return override
  return join(dshHome(), 'plugins', PLUGIN_ID)
}

export function binPath(home = baseHome()) {
  return join(home, 'bin.json')
}

async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Rename with a short retry.
 *
 * On Windows a rename onto a file another process currently has open fails with
 * EPERM/EBUSY for a few milliseconds — a transient condition rather than a real
 * error, because the reader is mid-`readFile` and will close it.
 */
async function renameWithRetry(from, to, attempts = 25) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const transient = error?.code === 'EPERM' || error?.code === 'EBUSY' || error?.code === 'EACCES'
      if (!transient || attempt >= attempts) throw error
      await delay(10 + attempt * 4)
    }
  }
}

/**
 * Directory-based cross-process lock. `mkdir` is atomic on every platform we
 * run on; a lock older than `LOCK_STALE_MS` is assumed to belong to a crashed
 * process and is reclaimed.
 */
async function withLock(home, operation) {
  const lockDir = join(home, '.bin.lock')
  await mkdir(home, { recursive: true })
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  let acquired = false
  while (!acquired) {
    try {
      await mkdir(lockDir)
      acquired = true
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      try {
        const info = await stat(lockDir)
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await rm(lockDir, { recursive: true, force: true })
          continue
        }
      } catch {
        continue
      }
      if (Date.now() > deadline) {
        throw new Error(`option-wheel-sidebar: timed out waiting for the bin lock at ${lockDir}`)
      }
      await delay(25)
    }
  }
  try {
    return await operation()
  } finally {
    await rm(lockDir, { recursive: true, force: true })
  }
}

/** Coerce one caller-supplied record into the stored shape, or drop it. */
function normalizeEntry(raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  const kind = raw.kind === 'workspace' ? 'workspace' : raw.kind === 'session' ? 'session' : undefined
  if (kind === undefined) return undefined
  if (typeof raw.refId !== 'string' || raw.refId.length === 0) return undefined
  const label = typeof raw.label === 'string' && raw.label.trim() !== ''
    ? raw.label.trim().slice(0, 200)
    : raw.refId
  const path = typeof raw.path === 'string' ? raw.path : ''
  const sessionIds = Array.isArray(raw.sessionIds)
    ? raw.sessionIds.filter((id) => typeof id === 'string' && id.length > 0)
    : kind === 'session' ? [raw.refId] : []
  return {
    id: typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : randomUUID(),
    kind,
    refId: raw.refId,
    label,
    path,
    sessionIds,
    deletedAt: typeof raw.deletedAt === 'string' && raw.deletedAt !== ''
      ? raw.deletedAt
      : new Date().toISOString(),
  }
}

/** Read the whole document. A corrupt or missing file yields an empty list. */
async function readDocument(home) {
  let raw
  try {
    raw = JSON.parse(await readFile(binPath(home), 'utf8'))
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.name !== 'SyntaxError') throw error
    raw = undefined
  }
  if (raw === null || typeof raw !== 'object') return { version: 1, entries: [] }
  const entries = Array.isArray(raw.entries)
    ? raw.entries.map(normalizeEntry).filter((entry) => entry !== undefined)
    : []
  return { version: 1, entries }
}

async function writeDocument(home, document) {
  await mkdir(home, { recursive: true })
  const target = binPath(home)
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(document, null, 2), 'utf8')
  await renameWithRetry(temp, target)
}

export class BinStore {
  #home

  constructor(options = {}) {
    this.#home = options.home ?? baseHome()
  }

  get home() {
    return this.#home
  }

  /** Every record, newest first. */
  async list() {
    const document = await readDocument(this.#home)
    const entries = document.entries.slice()
    entries.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)))
    return entries
  }

  /**
   * Append records, de-duplicating by `kind` + `refId`.
   *
   * Re-adding something already in the bin must not create a second row: a user
   * who deletes, restores and deletes again should see one entry, not two that
   * fight over the same session.
   */
  async add(rawEntries) {
    const incoming = (Array.isArray(rawEntries) ? rawEntries : [rawEntries])
      .map(normalizeEntry)
      .filter((entry) => entry !== undefined)
    if (incoming.length === 0) return { added: [], entries: await this.list() }
    return withLock(this.#home, async () => {
      const document = await readDocument(this.#home)
      const added = []
      for (const entry of incoming) {
        const existing = document.entries.find(
          (candidate) => candidate.kind === entry.kind && candidate.refId === entry.refId,
        )
        if (existing !== undefined) continue
        document.entries.push(entry)
        added.push(entry)
      }
      // Keep the document bounded; the oldest records go first.
      if (document.entries.length > MAX_ENTRIES) {
        document.entries.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)))
        document.entries = document.entries.slice(0, MAX_ENTRIES)
      }
      await writeDocument(this.#home, document)
      return { added, entries: document.entries }
    })
  }

  /** Remove records by bin id and return them, so the caller can act on them. */
  async take(ids) {
    const wanted = new Set(Array.isArray(ids) ? ids : [ids])
    return withLock(this.#home, async () => {
      const document = await readDocument(this.#home)
      const removed = []
      document.entries = document.entries.filter((entry) => {
        if (!wanted.has(entry.id)) return true
        removed.push(entry)
        return false
      })
      await writeDocument(this.#home, document)
      return removed
    })
  }

  /** Read records without removing them. */
  async find(ids) {
    const wanted = new Set(Array.isArray(ids) ? ids : [ids])
    const entries = await this.list()
    return entries.filter((entry) => wanted.has(entry.id))
  }

  /** Drop every record. */
  async clear() {
    return withLock(this.#home, async () => {
      const document = await readDocument(this.#home)
      const removed = document.entries
      await writeDocument(this.#home, { version: 1, entries: [] })
      return removed
    })
  }
}
