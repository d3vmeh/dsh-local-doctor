import { describe, expect, it } from 'vitest'
import { analyze } from '../src/analyze.js'
import { findProblems } from '../src/findings.js'
import { printOverview, printSession } from '../src/print.js'
import { NOT_SMALLER, SECRET, log } from './log.js'

const settings = (values = {}) => ({ route: () => values })
const IDLE = { code: 'TIMEOUT', message: `pi-ai stream idle timeout after 300000ms` }
const looping = (id, error, n = 4, seconds = 60, route = ['gpu', 'm', 32768, 262144]) => {
  const l = log({ id }).route(...route).turn().step().reply(1).endStep()
  for (let i = 0; i < n; i += 1) l.compact(seconds, error).step().reply(1).endStep()
  return analyze(l.end().events)
}
const timedOut = (id = 'session-tttttttt') => analyze(log({ id }).route('gpu', 'm').turn().step().wait(300).end({ kind: 'error', error: IDLE }).events)
const cut = (output, extra = {}) => analyze(log({ id: 'session-cccccccc' }).route('gpu', 'm', 32768, 262144).turn().step().reply(8, { inputTokens: 90000, outputTokens: output, ...extra }).end({ kind: 'max-tokens' }).events)
const advice = (f) => f.advice.join(' ')

describe('findProblems', () => {
  it('groups by problem and model, biggest time loss first', () => {
    const f = findProblems([timedOut(), looping('session-aaaaaaaa', NOT_SMALLER), looping('session-bbbbbbbb', NOT_SMALLER, 5)], settings())
    expect(f.map((x) => [x.kind, x.route, x.ms, x.sessions.map((s) => s.id)])).toEqual([
      ['compaction', 'gpu/m', 540000, ['bbbbbbbb', 'aaaaaaaa']],
      ['timeout', 'gpu/m', 300000, ['tttttttt']],
    ])
  })
  it('leaves normal compaction alone', () => {
    expect(findProblems([looping('session-a', undefined, 2)], settings())).toEqual([])
  })
  it('reports a loop dsh-context-budget is holding back, without suggesting it again', () => {
    const l = log({ id: 'session-a' }).route('gpu', 'm', 32768, 131072).turn().step().reply(1).endStep()
    for (const e of [NOT_SMALLER, NOT_SMALLER, ...Array(5).fill('context-budget paused compaction because it ran on 2 steps in a row')]) l.compact(60, e).step().reply(1).endStep()
    const s = analyze(l.end().events)
    const [f] = findProblems([s], settings())
    expect(f).toMatchObject({ kind: 'compaction', count: 2, skipped: 5 })
    expect(advice(f)).not.toMatch(/same author/)
    expect(printSession(s, [f])).toMatch(/5 more skipped by dsh-context-budget/)
  })
  it('explains the trigger with the numbers of the session and the headroom of today', () => {
    const [f] = findProblems([looping('session-a', NOT_SMALLER, 4, 60, ['gpu', 'm', 32768, 131072])], settings({ headroom: 16384 }))
    expect(advice(f)).toMatch(/81920/)
    expect(advice(f)).toMatch(/maxTokens.*32768/)
    expect(advice(f)).toMatch(/dsh-context-budget/)
  })
  // dsh 0.2 to 0.4 write the same log format, and dsh 0.4 (from 0.4.0-alpha.2) decides differently when to compact.
  const ON_04 = /The log does not say which dsh wrote these sessions, and the numbers and settings above follow dsh 0\.2 and 0\.3\. dsh 0\.4 does not count maxTokens, keeps 32768 tokens free by default, and turns compaction off when a summary does not fit in the headroom\. On dsh 0\.4, type \/context-budget in a session \(plugin dsh-context-budget\) for the lines to change\./
  it('says that its compaction numbers are those of dsh 0.2 and 0.3, and where dsh 0.4 users get theirs', () => {
    const loop = (values, route = ['gpu', 'm', 32768, 131072]) => advice(findProblems([looping('session-a', NOT_SMALLER, 4, 60, route)], settings(values))[0])
    expect(loop()).toMatch(ON_04)
    expect(loop({ headroom: 16384 }, ['gpu', 'm', 16384, 262144])).toMatch(ON_04)                 // the thresholdRatio advice
    expect(loop({ headroom: 16384, window: 262144, maxTokens: 32768 })).toMatch(ON_04)           // "may already be solved"
    expect(advice(findProblems([looping('session-a', 'summarization truncated at the token cap (incomplete checkpoint)')], settings({ headroom: 16384, summaryMax: 16384 }))[0])).toMatch(ON_04)
    // once per finding, and after the settings it is about
    expect(loop().match(/The log does not say/g)).toHaveLength(1)
    expect(loop().indexOf('Try:')).toBeLessThan(loop().indexOf('The log does not say'))
  })
  it('leaves that out for dsh 0.1 sessions and for failures that are not about settings', () => {
    const l = log({ id: 'session-o', v4: false }).route('gpu', 'm', 32768, 131072).turn().step().reply(1).endStep()
    for (let i = 0; i < 4; i += 1) l.compact(60, NOT_SMALLER).step().reply(1).endStep()
    expect(advice(findProblems([analyze(l.end().events)], settings())[0])).not.toMatch(/dsh 0\.4/)
    expect(advice(findProblems([looping('session-a', 'fetch failed')], settings())[0])).not.toMatch(/dsh 0\.4/)
  })
  it('says when the window or maxTokens has changed enough since', () => {
    const old = looping('session-a', NOT_SMALLER, 4, 60, ['gpu', 'm', 32768, 131072])
    const f = advice(findProblems([old], settings({ headroom: 16384, window: 262144, maxTokens: 32768 }))[0])
    expect(f).toMatch(/window is 262144 today.*at about 209715.*may already be solved/i)
    expect(f).not.toMatch(/Try:/)
    expect(advice(findProblems([old], settings({ headroom: 16384, window: 131072, maxTokens: 32768 }))[0])).toMatch(/Try:/)
  })
  it('never sends people to a preset file, which dsh 0.2 and later ignore, and explains how only when needed', () => {
    const loop = (values) => advice(findProblems([looping('session-a', NOT_SMALLER, 4, 60, ['gpu', 'm', 32768, 131072])], settings(values))[0])
    expect(loop({})).toMatch(/How to change compaction settings/)
    expect(loop({})).not.toMatch(/agent preset|\.agent-presets/)
    expect(loop({ window: 1048576 })).not.toMatch(/How to change/)
    expect(advice(findProblems([timedOut()], settings())[0])).not.toMatch(/How to change/)
  })
  it('names the limit most timeouts hit', () => {
    const long = analyze(log().route('gpu', 'm').turn().step().wait(1800).end({ kind: 'error', error: { code: 'TIMEOUT', message: 'pi-ai stream idle timeout after 1800000ms' } }).events)
    expect(advice(findProblems([timedOut(), timedOut('session-u'), long], settings())[0])).toMatch(/gave up after 300 s/)
  })
  const CUT = 'summarization truncated at the token cap (incomplete checkpoint)'
  it('suggests a longer summary only when that is longer than today', () => {
    const at = (values) => advice(findProblems([looping('session-a', CUT)], settings(values))[0])
    expect(at({ headroom: 16384, summaryMax: 16384 })).toMatch(/at most 16384 tokens.*maxTokens: 32768.*compaction settings.*https:\/\/github\.com\/d3vmeh\/dsh-context-budget#changing/)
    expect(at({})).toMatch(/at most 65536 tokens/)
    expect(at({})).not.toMatch(/maxTokens: 32768/)
    expect(at({ summaryMax: null })).not.toMatch(/at most/)
  })
  it('does not let one cut-off summary decide the advice', () => {
    const l = log({ id: 'session-a' }).route('gpu', 'm', 32768, 262144).turn().step().reply(1).endStep()
    for (let i = 0; i < 20; i += 1) l.compact(60, i === 3 ? CUT : undefined).step().reply(1).endStep()
    expect(advice(findProblems([analyze(l.end().events)], settings())[0])).not.toMatch(/reasoning counts/i)
  })
  it('keeps the length of a summary when it suggests less headroom', () => {
    expect(advice(findProblems([looping('session-a', NOT_SMALLER, 4, 60, ['gpu', 'm', 32768, 131072])], settings())[0])).toMatch(/smaller headroomTokens.*together with maxTokens/)
  })
  it('names thresholdRatio when that is what decides', () => {
    const f = advice(findProblems([looping('session-a', NOT_SMALLER, 4, 60, ['gpu', 'm', 16384, 262144])], settings({ headroom: 16384 }))[0])
    expect(f).toMatch(/209715/)
    expect(f).toMatch(/higher thresholdRatio/)
    expect(f).not.toMatch(/smaller headroomTokens/)
  })
  it('never mentions headroom for dsh 0.1, which refuses that setting', () => {
    const l = log({ id: 'session-a', v4: false }).route('gpu', 'm', 32768, 100000).turn().step().reply(1).endStep()
    for (let i = 0; i < 4; i += 1) l.compact(60, NOT_SMALLER).step().reply(1).endStep()
    const f = advice(findProblems([analyze(l.end().events)], settings({ headroom: 16384 }))[0])
    expect(f).toMatch(/80000/)
    expect(f).toMatch(/dsh 0\.1/)
    expect(f).not.toMatch(/headroom/)
  })
  it('blames Node only for its own limit', () => {
    const at = (seconds, message, code = 'TIMEOUT') => advice(findProblems([analyze(log().route('gpu', 'm').turn().step().wait(seconds).end({ kind: 'error', error: { code, message } }).events)], settings({ timeoutMs: 60000 }))[0])
    expect(at(10, 'Request timed out.')).toMatch(/connect/)
    expect(at(60, 'Request timed out.')).toMatch(/timeoutMs.*60 s today/)
    for (const s of [at(10, 'Request timed out.'), at(60, 'Request timed out.')]) expect(s).not.toMatch(/Node|dsh-fetch-timeouts/)
    expect(at(301, 'Request timed out.')).toMatch(/Node.*dsh-fetch-timeouts/)
    expect(at(1200, 'terminated', 'TRANSPORT')).toMatch(/log of your model server.*Node/)
    expect(at(20, 'terminated', 'TRANSPORT')).not.toMatch(/Node/)
  })
  const idleAt = (ms) => analyze(log().route('gpu', 'm').turn().step().wait(ms / 1000).end({ kind: 'error', error: { code: 'TIMEOUT', message: `pi-ai stream idle timeout after ${ms}ms` } }).events)
  it('never suggests an idle limit that is not higher', () => {
    for (const ms of [1800000, 3600000]) {
      const f = advice(findProblems([idleAt(ms)], settings({ idleMs: ms }))[0])
      expect(f).not.toMatch(/Try/)
      expect(f).toMatch(/log of your model server/)
    }
    expect(advice(findProblems([idleAt(900000)], settings({ idleMs: 900000 }))[0])).toMatch(/streamIdleTimeoutMs: 1800000/)
  })
  it('does not call a dsh 0.1 session solved, because newer versions compact earlier', () => {
    const l = log({ v4: false }).route('gpu', 'm', 32768, 65536).turn().step().reply(1).endStep()
    for (let i = 0; i < 4; i += 1) l.compact(9, NOT_SMALLER).step().reply(1).endStep()
    expect(advice(findProblems([analyze(l.end().events)], settings({ window: 131072 }))[0])).not.toMatch(/solved/)
  })
  it('does not shorten summaries for someone who allows more today', () => {
    const l = log({ v4: false }).route('gpu', 'm').turn().step().reply(1).endStep()
    for (let i = 0; i < 4; i += 1) l.compact(9, CUT).step().reply(1).endStep()
    const s = analyze(l.end().events)
    expect(advice(findProblems([s], settings({ summaryMax: 65536 }))[0])).not.toMatch(/32768/)
    expect(advice(findProblems([s], settings())[0])).toMatch(/On dsh 0\.1, try/)
  })
  it("takes the route's own limit into account before blaming Node or the connection", () => {
    const at = (s, message, timeoutMs) => advice(findProblems([analyze(log().route('gpu', 'm').turn().step().wait(s).end({ kind: 'error', error: { code: 'TIMEOUT', message } }).events)], settings({ timeoutMs }))[0])
    expect(at(300, 'Request timed out.', 300000)).toMatch(/higher timeoutMs/)
    expect(at(300, 'Request timed out.', 300000)).not.toMatch(/Node/)
    expect(at(10, 'Request timed out.', 10000)).toMatch(/higher timeoutMs/)
    const raised = at(700, 'Request timed out. Node.js fetch timed out waiting for response headers; configure', undefined)
    // The log does not say when the request left dsh: a raised limit and a wait in a queue look the same.
    expect(raised).toMatch(/about 700 s.*already raised.*or the request first waited in a queue/)
    expect(raised).toMatch(/Plugin: dsh-fetch-timeouts/)
  })
  it('names the file that holds the route', () => {
    const s = analyze(log().route('gpu', 'm').turn().step().wait(300).end({ kind: 'error', error: IDLE }).events)
    const at = (values) => advice(findProblems([s], settings(values))[0])
    expect(at({})).toMatch(/profiles\/<profile>\/cordis\.patch\.yml/)
    expect(at({ inHomePatch: true })).toMatch(/on this route in ~\/\.dsh\/cordis\.patch\.yml, the patch file for all profiles\./)
    expect(at({ inHomePatch: true })).not.toMatch(/profiles\//)
    // A route of another plugin, such as dsh's own DeepSeek route, never had an llm-pi-ai row: claim nothing about the files.
    expect(at({ missing: true })).toMatch(/on this route in its settings, for which this tool found no "llm-pi-ai" row under ~\/\.dsh\./)
    expect(at({ missing: true })).not.toMatch(/profiles|removed/)
    // a provider row wins over the llm-pi-ai row, so the value has to go there
    expect(at({ inProviderRow: true })).toMatch(/on this route in the provider row of this route in ~\/\.dsh\/profiles\/<profile>\/cordis\.patch\.yml\./)
  })
  it('still says that the model used all of maxTokens when the server reports no prompt size', () => {
    const f = advice(findProblems([cut(32768, { inputTokens: 0 })], settings())[0])
    expect(f).toMatch(/used all of maxTokens/)
  })
  it('does not blame dsh for a reply whose token counts the server never reported', () => {
    const f = advice(findProblems([cut(0, { inputTokens: 0 })], settings())[0])
    expect(f).toMatch(/does not say enough/)
    expect(f).not.toMatch(/dsh lowers|dsh-output-room/)
  })
  it('knows that dsh 0.1 keeps a smaller margin', () => {
    const at = (v4) => advice(findProblems([analyze(log({ v4 }).route('gpu', 'm', 131072, 262144).turn().step().reply(5, { inputTokens: 150000, outputTokens: 89644 }).end({ kind: 'max-tokens' }).events)], settings())[0])
    expect(at(false)).toMatch(/dsh-output-room/)
    expect(at(true)).toMatch(/safety margin/)
  })
  it('says when timeoutMs is already high enough, and which file holds it', () => {
    const s = analyze(log().route('gpu', 'm').turn().step().wait(600).end({ kind: 'error', error: { code: 'TIMEOUT', message: 'Request timed out.' } }).events)
    expect(advice(findProblems([s], settings({ timeoutMs: 7200000 }))[0])).toMatch(/allow 7200 s.*may already be solved/)
    expect(advice(findProblems([s], settings())[0])).toMatch(/profiles.*default is 10 minutes/)
    expect(advice(findProblems([s], settings({ inSettingsYaml: true }))[0])).toMatch(/settings\.yaml/)
  })
  it('describes the summary limit of dsh 0.1 as such', () => {
    const l = log({ v4: false }).route('gpu', 'm').turn().step().reply(1).endStep()
    for (let i = 0; i < 4; i += 1) l.compact(9, CUT).step().reply(1).endStep()
    expect(advice(findProblems([analyze(l.end().events)], settings({ headroom: 16384, summaryMax: 16384 }))[0])).toMatch(/dsh 0\.1.*8192 tokens.*maxTokens: 32768/)
  })
  it('warns that Node has a limit after the idle limit', () => {
    expect(advice(findProblems([timedOut()], settings())[0])).toMatch(/sends nothing at all.*dsh-fetch-timeouts/)
  })
  it('says how to raise the idle limit, unless it is already higher now', () => {
    expect(advice(findProblems([timedOut()], settings())[0])).toMatch(/streamIdleTimeoutMs: 1800000/)
    const now = advice(findProblems([timedOut()], settings({ idleMs: 1800000 }))[0])
    expect(now).toMatch(/already/)
    expect(now).not.toMatch(/Set streamIdleTimeoutMs/)
  })
  it('tells a limit dsh shrank from a limit really reached', () => {
    expect(advice(findProblems([cut(865)], settings())[0])).toMatch(/dsh-output-room/)
    const reached = advice(findProblems([cut(32768)], settings())[0])
    expect(reached).toMatch(/maxTokens/)
    expect(reached).not.toMatch(/dsh-output-room/)
  })
  it('quotes the reply it is about', () => {
    const l = log().route('gpu', 'm', 32768, 262144).turn().step().reply(5, { inputTokens: 250000, outputTokens: 8000 }).end({ kind: 'max-tokens' })
      .turn().step().reply(5, { inputTokens: 50000, outputTokens: 900 }).end({ kind: 'max-tokens' })
    const f = advice(findProblems([analyze(l.events)], settings())[0])
    expect(f).toMatch(/stopped at 900 tokens/)
    expect(f).not.toMatch(/8000/)
  })
  it('knows the safety margin dsh keeps', () => {
    const s = analyze(log().route('gpu', 'm', 131072, 262144).turn().step().reply(5, { inputTokens: 150000, outputTokens: 89644 }).end({ kind: 'max-tokens' }).events)
    expect(advice(findProblems([s], settings())[0])).not.toMatch(/dsh-output-room/)
  })
  it('does not blame dsh for a short reply when the window was full', () => {
    expect(advice(findProblems([cut(400, { inputTokens: 261000 })], settings())[0])).not.toMatch(/dsh-output-room/)
  })
  it('names the author of the plugins it suggests', () => {
    for (const s of [cut(865), looping('session-a', NOT_SMALLER)]) expect(advice(findProblems([s], settings())[0])).toMatch(/same author/)
  })
})

describe('printing', () => {
  const sessions = [looping('session-aaaaaaaa', NOT_SMALLER), timedOut(), cut(865), analyze(log({ id: 'session-eeeeeeee' }).route('gpu', 'm').turn().step().tool(5).end({ kind: 'error', error: { code: 'AUTH', message: SECRET } }).events)]
  const view = { sessions, problems: findProblems(sessions, settings()), days: 30, damaged: 1, older: 2 }
  it('prints the overview', () => {
    const out = printOverview(view)
    expect(out).toMatch(/^Last 30 days: 4 sessions/)
    expect(out).toMatch(/1\. Requests timed out: 5 min/)
    expect(out).toMatch(/aaaaaaaa/)
    expect(out).toMatch(/AUTH/)
    expect(out).toMatch(/1 session log could not be read/)
  })
  it('says so when nothing was found, and points to older sessions', () => {
    const out = printOverview({ sessions: [], problems: [], days: 30, damaged: 0, older: 2 })
    expect(out).toMatch(/No sessions in the last 30 days/)
    expect(out).toMatch(/2 older sessions.*--days/)
    expect(printOverview({ sessions: [looping('session-a', undefined, 1)], problems: [], days: 30, damaged: 0, older: 0 })).toMatch(/No repeated compaction, timeouts or cut-off replies/)
  })
  it('never prints text from a session, a path or a raw error', () => {
    const all = printOverview(view) + sessions.map((s) => printSession(s, findProblems([s], settings()))).join('') + JSON.stringify(view)
    expect(all).not.toContain(SECRET)
    expect(all).not.toMatch(/\/home\//)
  })
  it('cleans control characters out of model names', () => {
    const s = looping('session-a', NOT_SMALLER, 4, 60, ['gpu', 'm\u001b[31m\n', 1, 2])
    expect(printOverview({ ...view, sessions: [s], problems: findProblems([s], settings()) })).not.toMatch(/\u001b/)
  })
})
