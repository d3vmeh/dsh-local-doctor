// Turns the events of one dsh session into times, compactions, timeouts and cut-off replies.
// Only ids, route names, numbers and known categories leave this file, never text from the session.
import { errorCode, number, routeName, shortId } from './names.js'

const IDLE = /stream idle timeout after (\d+)ms/
const CONNECT_MS = 15000
const NODE_MS = 295000
const reasonOf = (error) => {
  if (error === undefined || error === null) return 'ok'
  const text = String(error)
  if (/not smaller than the shadowed content/.test(text)) return 'not smaller'
  if (/truncated at the token cap/.test(text)) return 'cut off'
  if (/no text summary/.test(text)) return 'empty'
  if (/^context-budget paused compaction/.test(text)) return 'skipped'
  return 'other'
}

/** Which time limit an error message is about, or undefined when it is not a timeout. */
function timeoutKind(message, code, ms, legacy) {
  const text = String(message ?? '')
  const idle = IDLE.exec(text)
  if (idle) return { kind: 'idle', limitMs: Number(idle[1]) }
  if (/^terminated$|body timeout/i.test(text)) return { kind: 'cut' }
  if (/waiting for response headers|headers timeout/i.test(text)) return { kind: 'headers' }
  if (/request timed out/i.test(text)) {
    if (ms <= CONNECT_MS) return { kind: 'connect' }
    // dsh 0.1 uses the same words for Node's own 300 s limit and can report it late. The client gives up at 600 s.
    return { kind: ms >= NODE_MS && ms <= (legacy ? 590000 : 330000) ? 'headers' : 'request' }
  }
  return code === 'TIMEOUT' ? { kind: 'other' } : undefined
}

/** Total length of possibly overlapping [from, to] spans. */
function covered(spans) {
  let total = 0
  let end = -Infinity
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    if (to > end) { total += to - Math.max(from, end); end = to }
  }
  return total
}

/** `now`: for a session that is open in dsh, also say what it is doing at that moment. */
export function analyze(events, { now } = {}) {
  const s = { id: undefined }
  let copied = 0              // dsh 0.1: number of events a fork copied from its parent
  let legacy = false          // written by dsh 0.1, which decides differently when to compact
  let route
  let maxTokens
  const windows = {}
  let byRoute, openTools, toolSpans, openApprovals, approvalSpans
  let requestFrom             // when the model request now running started
  let compactFrom
  let manualFrom              // a /compact in progress; not part of the totals
  let compacted = false       // compaction ran since the last step's request
  let run = 0                 // steps in a row that compaction ran before
  let requested = false       // this step's request went out; compaction after it is overflow recovery
  let attemptTimedOut = false // the step already logged its timeout as a failed attempt
  let attemptLogged = false   // dsh 0.2+ logs a failed attempt and then its retry
  let lastReply
  let cutReply                // the reply of this turn that the output limit ended

  /** Start counting. Again after the events a fork copied from its parent: those belong to the parent. */
  const reset = () => {
    Object.assign(s, { start: undefined, end: undefined, turns: 0, steps: 0, modelMs: 0, toolMs: 0, compactMs: 0, approvalMs: 0, routes: {}, compaction: [], timeouts: [], cuts: [], otherErrors: {} })
    byRoute = new Map()   // route -> its compaction totals
    openTools = new Map()
    toolSpans = []
    openApprovals = new Map()
    approvalSpans = []
    requestFrom = compactFrom = manualFrom = lastReply = cutReply = undefined
    compacted = requested = attemptTimedOut = attemptLogged = false
    run = 0
  }
  reset()

  const compactionOf = () => {
    const key = route ?? 'unknown'
    let c = byRoute.get(key)
    if (c === undefined) {
      c = { route: key, legacy, window: undefined, maxTokens: undefined, attempts: 0, skipped: 0, longestRun: 0, ms: 0, reasons: {} }
      byRoute.set(key, c)
      s.compaction.push(c)
    }
    c.window = windows[key] ?? c.window
    c.maxTokens = maxTokens ?? c.maxTokens
    return c
  }
  const waited = (time) => (requestFrom === undefined ? 0 : time - requestFrom)
  const timeout = (found, ms, final) => s.timeouts.push({ route: route ?? 'unknown', legacy, kind: found.kind, ms, ...(found.limitMs !== undefined && { limitMs: found.limitMs }), final })
  const closeGap = () => {
    if (compacted) {
      run += 1
      const c = compactionOf()
      c.longestRun = Math.max(c.longestRun, run)
    } else run = 0
    compacted = false
  }
  /** dsh 0.2 compacts for a model switch after it opened the step, 0.3 before: only the request separates steps. */
  const onRequestDone = () => {
    if (!requested) closeGap()
    requested = true
  }
  const failed = (failure, time) => {
    const ms = waited(time)
    s.modelMs += ms
    const found = timeoutKind(failure?.message, failure?.code, ms, legacy)
    if (found !== undefined) timeout(found, ms, false)
    requestFrom = time
    return found !== undefined
  }

  for (const event of events) {
    if (typeof event !== 'object' || event === null) continue
    const { type, time } = event
    const data = event.data ?? {}
    if (type === 'session') { s.id = shortId(event.id); legacy = event.version === 0; copied = number(event.seedLength) ?? 0; continue }
    if (!Number.isFinite(time)) continue
    if (copied > 0 && event.seq >= copied) { copied = 0; reset(); s.forked = true }
    switch (type) {
      case 'request/header': {
        const config = (data.header ?? data).config ?? {}
        route = routeName(config.provider, config.model)
        maxTokens = number(config.maxTokens)
        break
      }
      case 'request/context':
        windows[routeName(data.provider, data.model)] = number(data.contextWindow)
        break
      case 'session/end-seed':
        if (data.inherited === true) { reset(); s.forked = true }
        // dsh also writes this when it opens a session again: nothing that was open then is still running.
        else { requestFrom = compactFrom = manualFrom = undefined; openTools.clear(); openApprovals.clear() }
        break
      case 'turn/start':
        cutReply = undefined
        s.turns += 1
        s.start ??= time
        s.end = time
        break
      case 'step/start':
        s.steps += 1
        requested = false
        requestFrom = time
        attemptTimedOut = false
        attemptLogged = false
        lastReply = undefined
        break
      case 'step/end':
        requested = false
        break
      case 'assistant/message': {
        onRequestDone()
        const ms = waited(time)
        const u = data.usage ?? {}
        s.modelMs += ms
        const key = route ?? 'unknown'
        s.routes[key] = (s.routes[key] ?? 0) + 1
        lastReply = { output: number(u.outputTokens), prompt: (number(u.inputTokens) ?? 0) + (number(u.cacheReadTokens) ?? 0), ms }
        // dsh 0.2 and later: a turn can go on after a cut-off reply and still ends as cut off.
        if (Array.isArray(data.stream) && data.stream.findLast((x) => x?.chunk?.type === 'finish')?.chunk.reason?.kind === 'max-tokens') cutReply = lastReply
        requestFrom = undefined
        break
      }
      case 'llm/retry':
        onRequestDone()
        attemptTimedOut = false
        if (!attemptLogged) failed(data.failure, time)
        attemptLogged = false
        break
      case 'llm/retry-started':
        requestFrom = time
        break
      case 'assistant/attempt': {
        onRequestDone()
        const last = Array.isArray(data.stream) ? data.stream.findLast((x) => x?.chunk?.type === 'finish') : undefined
        attemptTimedOut = failed(last?.chunk.reason?.failure, time)
        attemptLogged = true
        break
      }
      case 'tool/call':
        openTools.set(data.callId, time)
        break
      case 'tool/result': {
        const m = data.message
        const id = m?.toolCallId ?? m?.content?.[0]?.toolCallId
        if (openTools.has(id)) { toolSpans.push([openTools.get(id), time]); openTools.delete(id) }
        break
      }
      case 'approval/asked':
        openApprovals.set(data.id, time)
        break
      case 'approval/decided': {
        const id = data.id
        if (openApprovals.has(id)) { approvalSpans.push([openApprovals.get(id), time]); openApprovals.delete(id) }
        break
      }
      case 'compaction/start':
        // A manual /compact belongs to no turn.
        if (data.turn === null) manualFrom = time
        else compactFrom = time
        break
      case 'compaction/end': {
        if (requestFrom !== undefined) requestFrom = time   // compacting inside a step is not waiting for the reply
        if (data.turn === null) manualFrom = undefined
        if (compactFrom === undefined || data.turn === null) break
        const c = compactionOf()
        const reason = reasonOf(data.error)
        if (reason === 'skipped') { c.skipped += 1; compactFrom = undefined; break }
        if (!requested) compacted = true
        c.attempts += 1
        c.ms += time - compactFrom
        s.compactMs += time - compactFrom
        c.reasons[reason] = (c.reasons[reason] ?? 0) + 1
        const found = reason === 'other' ? timeoutKind(data.error, undefined, time - compactFrom, legacy) : undefined
        if (found !== undefined) timeout(found, time - compactFrom, false)
        compactFrom = undefined
        break
      }
      case 'turn/end': {
        s.end = time
        if (compacted) closeGap()
        requested = false
        const reason = data.reason ?? {}
        if (reason.kind === 'max-tokens') {
          const reply = cutReply ?? lastReply
          s.cuts.push({ route: route ?? 'unknown', legacy, output: reply?.output, maxTokens, prompt: reply?.prompt, window: windows[route], ms: reply?.ms ?? 0 })
        } else if (reason.kind === 'error') {
          const ms = waited(time)
          s.modelMs += ms
          const found = timeoutKind(reason.error?.message, reason.error?.code, ms, legacy)
          if (found === undefined) {
            const code = errorCode(reason.error?.code)
            s.otherErrors[code] = (s.otherErrors[code] ?? 0) + 1
          } else if (attemptTimedOut) s.timeouts.at(-1).final = true
          else timeout(found, ms, true)
        }
        requestFrom = undefined
        attemptTimedOut = false
        openTools.clear()
        openApprovals.clear()
        compactFrom = undefined
      }
    }
  }
  if (copied > 0) { reset(); s.forked = true }   // a fork that did nothing itself yet
  // Waiting for the user to approve a command is not tool time.
  s.approvalMs = covered(approvalSpans)
  s.toolMs = covered([...toolSpans, ...approvalSpans]) - s.approvalMs
  if (now !== undefined) {
    const first = (open) => (open.size > 0 ? Math.min(...open.values()) : undefined)
    const [kind, since] = [['compaction', compactFrom ?? manualFrom], ['approval', first(openApprovals)], ['tool', first(openTools)], ['model', requestFrom]].find(([, from]) => from !== undefined) ?? []
    if (kind !== undefined) s.running = { kind, ms: Math.max(0, now - since) }
  }
  return s
}
