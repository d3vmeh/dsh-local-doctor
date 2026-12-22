/** Builds dsh session events with a running clock. Every free text field carries SECRET so leaks show up. */
export const SECRET = 'SECRET-do-not-print'
export function log({ id = 'session-aaaabbbb-1', start = Date.parse('2026-12-10T10:00:00Z'), v4 = true } = {}) {
  const events = []; let now = start; let seq = 0; let turn = 0; let step = 0; let n = 0
  const add = (type, data = {}) => { events.push({ type, seq: seq++, time: now, data }); return api }
  const finish = (failure) => ({ type: 'chunk', time: now, chunk: { type: 'finish', reason: { kind: 'error', failure } } })
  const api = {
    events,
    wait(s) { now += s * 1000; return api },
    route(provider, model, maxTokens = 16384, contextWindow = 100000) {
      add('request/header', { header: { config: { provider, model, maxTokens }, system: SECRET } })
      return add('request/context', { provider, model, contextWindow })
    },
    turn() { turn += 1; step = 0; return add('turn/start', { turn }) },
    step() { step += 1; return add('step/start', { turn, step }) },
    reply(seconds, usage = { inputTokens: 100, outputTokens: 50 }) {
      api.wait(seconds)
      return add('assistant/message', { turn, step, usage, message: { role: 'assistant', content: [{ type: 'text', text: SECRET }] } })
    },
    endStep() { return add('step/end', { turn, step }) },
    tool(seconds) {
      const callId = `call-${n++}`
      add('tool/call', { turn, step, callId, name: SECRET, arguments: { path: SECRET } }).wait(seconds)
      return add('tool/result', { turn, step, message: v4 ? { toolCallId: callId, content: [{ type: 'text', text: SECRET }] } : { content: [{ type: 'tool-result', toolCallId: callId, content: SECRET }] } })
    },
    compact(seconds, error, t = turn) {
      const compactionId = `c-${n++}`
      add('compaction/start', { compactionId, turn: t }).wait(seconds)
      return add('compaction/end', { compactionId, turn: t, ...(error && { error }) })
    },
    failed(failure) { return v4 ? add('assistant/attempt', { turn, step, stream: [finish(failure)] }) : add('llm/retry', { turn, step, failure, retry: 1 }) },
    end(reason = { kind: 'completed' }) { return add('turn/end', { turn, reason }) },
  }
  add('session', {}); Object.assign(events[0], { id, version: v4 ? 4 : 0, createdAt: start + 5, cwd: `/home/${SECRET}` })
  return api
}
export const NOT_SMALLER = 'summary is not smaller than the shadowed content (347 estimated framed tokens >= 49)'
