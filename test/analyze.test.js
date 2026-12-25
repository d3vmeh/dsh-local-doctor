import { describe, expect, it } from 'vitest'
import { analyze } from '../src/analyze.js'
import { NOT_SMALLER, SECRET, log } from './log.js'

const IDLE = { code: 'TIMEOUT', message: 'pi-ai stream idle timeout after 300000ms' }

describe('analyze', () => {
  it.each([true, false])('adds up model, tool and compaction time (v4 log: %s)', (v4) => {
    const l = log({ v4 }).route('p', 'm').turn().step().reply(10).tool(3).endStep().compact(20).step().reply(5).endStep().end()
    expect(analyze(l.events)).toMatchObject({ id: 'aaaabbbb', steps: 2, modelMs: 15000, toolMs: 3000, compactMs: 20000, turns: 1 })
  })
  it('does not count parallel tool calls twice', () => {
    const l = log().route('p', 'm').turn().step().reply(1)
    const t = l.events.at(-1).time
    const call = (callId, from, to) => { l.events.push({ type: 'tool/call', time: t + from, data: { callId } }, { type: 'tool/result', time: t + to, data: { message: { toolCallId: callId } } }) }
    call('a', 0, 4000); call('b', 1000, 6000)
    expect(analyze(l.events).toolMs).toBe(6000)
  })
  it('keeps waiting for an approval apart from tool time', () => {
    const l = log().route('p', 'm').turn().step().reply(1); const t = l.events.at(-1).time
    const at = (type, s, data) => l.events.push({ type, time: t + s * 1000, data })
    at('tool/call', 0, { callId: 'a' }); at('approval/asked', 1, { id: 'q', callId: 'a' }); at('approval/decided', 61, { id: 'q' }); at('tool/result', 65, { message: { toolCallId: 'a' } })
    expect(analyze(l.events)).toMatchObject({ toolMs: 5000, approvalMs: 60000 })
  })
  it('uses the first result of a tool call, because dsh logs a pruned result again', () => {
    const l = log().route('p', 'm').turn().step().reply(1).tool(2); const again = structuredClone(l.events.at(-1)); again.time += 3600000
    l.events.push(again)
    expect(analyze(l.events).toolMs).toBe(2000)
  })
  it('counts steps in a row that compaction ran before, and why each attempt failed', () => {
    const l = log().route('p', 'm', 32768, 262144).turn().step().reply(1).endStep()
    for (const e of [NOT_SMALLER, undefined, 'summarization truncated at the token cap (incomplete checkpoint)', 'summarization produced no text summary content', '503: down']) l.compact(10, e).step().reply(1).endStep()
    const s = analyze(l.step().reply(1).endStep().compact(10).step().end().events)
    expect(s.compaction).toMatchObject([{ route: 'p/m', window: 262144, maxTokens: 32768, attempts: 6, longestRun: 5, ms: 60000, reasons: { ok: 2, 'not smaller': 1, 'cut off': 1, empty: 1, other: 1 } }])
  })
  it('counts a failed model switch on every turn as a run and leaves manual compaction out', () => {
    const l = log().route('p', 'm').turn().step().reply(1).endStep().end()
    for (let i = 0; i < 4; i += 1) l.turn().compact(5, NOT_SMALLER).end({ kind: 'error', error: { code: 'MODEL_SWITCH_COMPACTION_FAILED' } })
    l.compact(9, undefined, null)
    expect(analyze(l.events).compaction[0]).toMatchObject({ longestRun: 4, attempts: 4 })
  })
  it('forgets what a restart interrupted', () => {
    const l = log().route('p', 'm').turn().step().reply(1).endStep().end()
    const t = l.events.at(-1).time
    l.events.push({ type: 'compaction/start', seq: 900, time: t + 1000, data: { compactionId: 'x', turn: null } })
    expect(analyze(l.events, { now: t + 7300000 }).running).toMatchObject({ kind: 'compaction' })
    // dsh writes this marker when it opens the session again; whatever was open then never finished.
    l.events.push({ type: 'session/end-seed', seq: 901, time: t + 7200000, data: {} })
    expect(analyze(l.events, { now: t + 7300000 }).running).toBeUndefined()
  })
  it('judges a cut-off turn by the reply that was cut, also when the turn went on after it', () => {
    const l = log().route('p', 'm', 16384, 100000).turn().step().reply(60, { inputTokens: 1000, outputTokens: 16384 })
    l.events.at(-1).data.stream = [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } }]
    l.endStep().step().reply(2, { inputTokens: 18000, outputTokens: 120 }).endStep().end({ kind: 'max-tokens' })
    expect(analyze(l.events).cuts).toMatchObject([{ output: 16384, prompt: 1000, ms: 60000 }])
    // The next turn starts fresh: without a marked reply, the last one counts.
    l.turn().step().reply(3, { inputTokens: 500, outputTokens: 77 }).endStep().end({ kind: 'max-tokens' })
    expect(analyze(l.events).cuts[1]).toMatchObject({ output: 77, prompt: 500 })
  })
  it('counts a failed switch on dsh 0.2.2, which opens the step before it compacts', () => {
    const l = log().route('p', 'm').turn().step().reply(1).endStep().end()
    for (let i = 0; i < 4; i += 1) l.turn().step().compact(5, NOT_SMALLER).endStep().end({ kind: 'error', error: { code: 'MODEL_SWITCH_COMPACTION_FAILED' } })
    expect(analyze(l.events).compaction[0]).toMatchObject({ longestRun: 4, attempts: 4 })
  })
  it('keeps recovery from a full context out of the run', () => {
    const l = log().route('p', 'm').turn()
    for (let i = 0; i < 4; i += 1) l.step().failed({ code: 'CONTEXT_WINDOW_EXCEEDED', message: 'x' }).compact(5).reply(1).endStep()
    expect(analyze(l.end().events).compaction[0]).toMatchObject({ longestRun: 0, attempts: 4 })
  })
  it('does not count attempts that dsh-context-budget skipped', () => {
    const l = log().route('p', 'm').turn().step().reply(1).endStep()
    for (const e of [NOT_SMALLER, NOT_SMALLER, ...Array(5).fill('context-budget paused compaction because it ran on 2 steps in a row without helping. Run /compact or start a new session')]) l.compact(1, e).step().reply(1).endStep()
    expect(analyze(l.end().events).compaction[0]).toMatchObject({ attempts: 2, skipped: 5, longestRun: 2 })
  })
  it.each([true, false])('finds retried and final timeouts once each (v4 log: %s)', (v4) => {
    const l = log({ v4 }).route('p', 'm').turn().step().wait(300).failed(IDLE).wait(300)
    if (v4) l.failed(IDLE)
    l.end({ kind: 'error', error: IDLE })
    expect(analyze(l.events).timeouts).toMatchObject([
      { route: 'p/m', kind: 'idle', ms: 300000, limitMs: 300000, final: false },
      { route: 'p/m', kind: 'idle', ms: 300000, limitMs: 300000, final: true },
    ])
  })
  it('counts a failure once when dsh 0.2+ logs both the attempt and its retry, without the retry delay', () => {
    const l = log().route('p', 'm').turn().step().wait(300).failed(IDLE)
    l.events.push({ type: 'llm/retry', time: l.events.at(-1).time, data: { failure: IDLE, retry: 1 } })
    l.wait(30); l.events.push({ type: 'llm/retry-started', time: l.events.at(-1).time + 30000, data: {} })
    l.wait(300).failed(IDLE).end({ kind: 'error', error: IDLE })
    expect(analyze(l.events).timeouts).toMatchObject([{ ms: 300000, final: false }, { ms: 300000, final: true }])
  })
  it('tells the timeout kinds apart and finds one that ended a compaction', () => {
    const l = log().route('p', 'm').turn().step().wait(301).end({ kind: 'error', error: { code: 'TIMEOUT', message: 'Request timed out.' } })
      .turn().step().wait(302).end({ kind: 'error', error: { code: 'TRANSPORT', message: 'terminated' } })
      .turn().compact(300, IDLE.message).step().end()
      .turn().step().wait(2).end({ kind: 'error', error: { code: 'TRANSPORT', message: 'Connection error.' } })
    const s = analyze(l.events)
    expect(s.timeouts.map((t) => [t.kind, t.ms])).toEqual([['headers', 301000], ['cut', 302000], ['idle', 300000]])
    expect(s.otherErrors).toEqual({ TRANSPORT: 1 })
  })
  it.each([
    [10, 'Request timed out.', 'connect'], [60, 'Request timed out.', 'request'], [300, 'Request timed out.', 'headers'], [600, 'Request timed out.', 'request'],
    [700, 'Request timed out. Node.js fetch timed out waiting for response headers; configure a matching undici fetch', 'headers'],
  ])('after %i s, "%s" is a %s timeout', (seconds, message, kind) => {
    expect(analyze(log().route('p', 'm').turn().step().wait(seconds).end({ kind: 'error', error: { code: 'TIMEOUT', message } }).events).timeouts[0].kind).toBe(kind)
  })
  it('allows for a late report of the 5 minute limit on dsh 0.1 only', () => {
    const at = (v4) => analyze(log({ v4 }).route('p', 'm').turn().step().wait(360).end({ kind: 'error', error: { code: 'TIMEOUT', message: 'Request timed out.' } }).events).timeouts[0].kind
    expect([at(false), at(true)]).toEqual(['headers', 'request'])
  })
  it('counts failed requests as waiting, but not the compaction inside a step', () => {
    const l = log().route('p', 'm').turn().step().wait(300).failed(IDLE).end({ kind: 'error', error: IDLE })
      .turn().step().wait(1).failed({ code: 'CONTEXT_WINDOW_EXCEEDED', message: 'x' }).compact(300).reply(5).endStep().end()
      .turn().step().compact(200).reply(4).endStep().end()
    expect(analyze(l.events)).toMatchObject({ modelMs: 310000, compactMs: 500000 })
  })
  it('leaves out what a fork copied from its parent, but keeps the model it runs on', () => {
    const l = log().route('p', 'm', 1000, 9000).turn().step().reply(50).endStep().compact(20, NOT_SMALLER).step().reply(1).endStep().end()
    l.events.push({ type: 'session/end-seed', time: l.events.at(-1).time, data: { inherited: true } })
    l.turn().compact(7, NOT_SMALLER).step().reply(3).endStep().end()
    expect(analyze(l.events)).toMatchObject({ id: 'aaaabbbb', turns: 1, steps: 1, modelMs: 3000, compactMs: 7000, routes: { 'p/m': 1 }, compaction: [{ route: 'p/m', window: 9000, attempts: 1 }] })
  })
  it('leaves out copied events on dsh 0.1, which stores their number in the header', () => {
    const l = log({ v4: false }).route('p', 'm').turn().step().reply(50).endStep().compact(20, NOT_SMALLER).step().reply(1).endStep().end()
    l.events[0].seedLength = l.events.length
    l.turn().step().reply(3).endStep().end()
    expect(analyze(l.events)).toMatchObject({ turns: 1, modelMs: 3000, compaction: [], routes: { 'p/m': 1 } })
  })
  it('counts nothing for a dsh 0.1 fork that did nothing itself', () => {
    const l = log({ v4: false }).route('p', 'm').turn().step().reply(50).endStep().end()
    l.events[0].seedLength = l.events.length
    expect(analyze(l.events)).toMatchObject({ turns: 0, modelMs: 0 })
  })
  it('does not reset at the marker of a resumed session', () => {
    const l = log().route('p', 'm').turn().step().reply(5).endStep().end()
    l.events.push({ type: 'session/end-seed', time: l.events.at(-1).time, data: {} })
    expect(analyze(l.events)).toMatchObject({ turns: 1, modelMs: 5000 })
  })
  it('takes the start from the first turn, because createdAt can be later', () => {
    const l = log().turn()
    expect(analyze(l.events).start).toBe(l.events[1].time)
  })
  it('lets nothing but plain names, numbers and codes through', () => {
    const t = 1.7e12
    const s = analyze([{ type: 'session', id: 'session-\u001b[2J/ho me', createdAt: SECRET, version: SECRET }, { type: 'turn/start', time: t },
      { type: 'request/header', time: t, data: { header: { config: { provider: 'p', model: `/home/${SECRET}/models/x.gguf\u202egnp`, maxTokens: SECRET } } } },
      { type: 'request/context', time: t, data: { provider: 'p', model: `/home/${SECRET}/models/x.gguf\u202egnp`, contextWindow: SECRET } },
      { type: 'step/start', time: t }, { type: 'assistant/message', time: t + 1, data: { usage: { outputTokens: SECRET, inputTokens: SECRET } } }, { type: 'turn/end', time: t + 2, data: { reason: { kind: 'max-tokens' } } },
      ...['AKIAIOSFODNN7EXAMPLE', '__proto__', SECRET].map((code) => ({ type: 'turn/end', time: t + 3, data: { reason: { kind: 'error', error: { code } } } }))])
    expect(JSON.stringify(s)).not.toContain(SECRET)
    expect(JSON.stringify(s)).not.toMatch(/AKIA|\\u001b|\u202e/)
    expect(s).toMatchObject({ routes: { 'p/x.gguf gnp': 1 }, otherErrors: { UNKNOWN: 3 } })
  })
  it('notes how much a cut-off reply was allowed to write', () => {
    const l = log().route('p', 'm', 32768, 262144).turn().step().reply(8, { inputTokens: 1000, cacheReadTokens: 99000, outputTokens: 865 }).end({ kind: 'max-tokens' })
    expect(analyze(l.events).cuts).toMatchObject([{ route: 'p/m', output: 865, maxTokens: 32768, prompt: 100000, window: 262144, ms: 8000 }])
  })
  it('survives odd events', () => {
    expect(analyze([{ type: 'turn/end' }, { type: 'tool/result', time: 5 }, null, { type: 'compaction/end', data: null }, 7])).toMatchObject({ steps: 0, timeouts: [] })
  })
})
