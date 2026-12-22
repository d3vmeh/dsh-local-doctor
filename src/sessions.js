import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { constants, zstdDecompressSync } from 'node:zlib'
import { analyze } from './analyze.js'

// session.jsonl(.zstd) on dsh 0.1, session.v4.jsonl(.zstd) later.
const LOG = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

/** Newest log of every session folder: dsh can leave the older format next to the new one. */
function findLogs(dir, out) {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
  let newest
  for (const entry of entries) {
    if (entry.isDirectory()) { findLogs(join(dir, entry.name), out); continue }
    const m = LOG.exec(entry.name)
    const version = Number(m?.[1] ?? 0)
    if (m && (newest === undefined || version > newest.version)) newest = { version, path: join(dir, entry.name), packed: m[2] !== undefined }
  }
  if (newest !== undefined) out.push(newest)
}

/** Unpack every frame: dsh appends one per write, Node 22 stops after the first and Node 24 does not. */
function unpack(raw) {
  const parts = []
  for (let at = 0; at < raw.length;) {
    const result = zstdDecompressSync(raw.subarray(at), { info: true, finishFlush: constants.ZSTD_e_flush })
    parts.push(Buffer.from(result.buffer))   // a copy: the original keeps a much larger block alive
    if (!(result.engine.bytesWritten > 0)) break
    at += result.engine.bytesWritten
  }
  return Buffer.concat(parts)
}

function readEvents({ path, packed }) {
  const raw = readFileSync(path)
  const bytes = packed ? unpack(raw) : raw
  const events = []
  // Line by line: a very long session does not fit in one string.
  for (let from = 0; from < bytes.length;) {
    const newline = bytes.indexOf(10, from)
    const to = newline < 0 ? bytes.length : newline
    if (to > from) try { events.push(JSON.parse(bytes.toString('utf8', from, to))) } catch { /* the last write can be cut short */ }
    from = to + 1
  }
  return events
}

/** Summaries of all sessions under a dsh home folder. */
export function readSessions(home) {
  const logs = []
  findLogs(join(home, 'sessions'), logs)
  const sessions = []
  let damaged = 0
  for (const log of logs) {
    try { sessions.push(analyze(readEvents(log))) } catch { damaged += 1 }
  }
  return { sessions, damaged, found: logs.length > 0 }
}
