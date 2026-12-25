// The dsh plugin: /local-doctor in the chat. The npx command is in bin/cli.js.
import { Worker } from 'node:worker_threads'
import { analyze } from './analyze.js'
import { findProblems } from './findings.js'
import { dshHome } from './home.js'
import { printSession } from './print.js'
import { readSettings } from './settings.js'

export const name = 'local-doctor'
export const inject = ['commands']

const USAGE = 'Usage: /local-doctor for this session, /local-doctor all for the last 30 days, or /local-doctor all 90 to look further back.'
const ok = (text) => ({ kind: 'success', text: text.trimEnd() })
const failed = (text) => ({ kind: 'error', text })

async function thisSession(agent) {
  const { session } = agent
  // readEvents on dsh 0.3 and later, snapshotEvents on 0.2, plain events on 0.1.
  const events = typeof session.readEvents === 'function' ? await session.readEvents() : session.snapshotEvents?.() ?? session.events
  const summary = analyze([{ type: 'session', ...session.header }, ...events], { now: Date.now() })
  if (summary.steps === 0 && summary.running === undefined) return ok(`Nothing to report yet: this session has no steps${summary.forked ? ' since it was forked' : ''}.`)
  return ok(printSession(summary, findProblems([summary], readSettings(dshHome())), { chat: true }))
}

const oldNode = () => {
  const [major, minor] = process.versions.node.split('.').map(Number)
  return major < 22 || (major === 22 && minor < 15) || (major === 23 && minor < 8)   // no zstd in node:zlib
}

/** Runs the overview in a worker. Requests for the same period share one scan, which stops when nobody waits for it. */
function createScans() {
  const scans = new Map()   // key -> { result, waiting, worker }
  const forget = (key, scan) => { if (scans.get(key) === scan) scans.delete(key) }
  function start(key, home, days) {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { workerData: { home, days } })
    const result = new Promise((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('stopped')))   // no effect after a message
    }).finally(() => forget(key, scan))
    const scan = { result, waiting: 0, worker }
    scans.set(key, scan)
    return scan
  }
  return {
    async read(home, days, signal) {
      signal?.throwIfAborted()
      const key = `${days} ${home}`
      const scan = scans.get(key) ?? start(key, home, days)
      scan.waiting += 1
      let leave
      const aborted = new Promise((_, reject) => { leave = () => reject(signal.reason) })
      signal?.addEventListener('abort', leave, { once: true })
      try { return await Promise.race([scan.result, aborted]) } finally {
        signal?.removeEventListener('abort', leave)
        scan.waiting -= 1
        if (scan.waiting === 0) {
          forget(key, scan)   // before it has stopped, so that a new request starts a new scan
          scan.worker.terminate()
        }
      }
    },
    stop() { for (const { worker } of scans.values()) worker.terminate() },
  }
}

export function apply(ctx) {
  const scans = createScans()

  async function handler({ agent, rawInput = '', signal }) {
    const input = /^(?:(all)(?:\s+(\d{1,5}))?)?$/.exec(rawInput.trim())
    const days = Number(input?.[2] ?? 30)
    if (input === null || days === 0) return failed(USAGE)
    try {
      if (input[1] === undefined) return await thisSession(agent)
      const text = await scans.read(dshHome(), days, signal)
      return text === undefined ? failed('No dsh session logs found. Sessions stored in SQLite can only be checked one at a time, with /local-doctor.') : ok(text)
    } catch {
      if (signal?.aborted) return failed('Cancelled.')
      if (input[1] === undefined) return failed('This session could not be read.')
      return failed(oldNode() ? 'Reading the session logs needs Node 22.15 or newer (in the 23 line, 23.8 or newer). /local-doctor without "all" still works.' : 'The session logs could not be read.')
    }
  }

  ctx.effect(() => ctx.commands.register({
    name: 'local-doctor',
    description: 'Show where time went in this session, and which setting to change',
    input: { hint: 'all [days]' },
    handler,
  }), 'local-doctor: command')
  ctx.effect(() => () => scans.stop(), 'local-doctor: worker')
}
