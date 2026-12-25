import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as plugin from '../src/index.js'
import { NOT_SMALLER, SECRET, log } from './log.js'

const home = mkdtempSync(join(tmpdir(), 'doctor-plugin-'))
const looping = (id, daysAgo = 0, v4 = true) => {
  const l = log({ id, start: Date.now() - daysAgo * 864e5 - 600000, v4 }).route('gpu', 'm', 32768, 131072).turn().step().reply(1).endStep()
  for (let i = 0; i < 4; i += 1) l.compact(60, NOT_SMALLER).step().reply(1).endStep()
  return l.end()
}
const save = (l) => {
  const dir = join(home, 'sessions/w', l.events[0].id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl'), l.events.map((e) => JSON.stringify(e)).join('\n'))
}
save(looping('session-aaa11111-x', 3)); save(looping('session-bbb22222-x', 60))
const agentOf = (l, old = false) => {
  const [{ type, seq, time, data, ...header }, ...events] = l.events
  return { session: { header, ...(old ? { events } : { snapshotEvents: () => events }) } }
}
function start() {
  const commands = []
  const disposers = []
  plugin.apply({ commands: { register: (c) => { commands.push(c); return () => {} } }, effect: (f) => { disposers.push(f()) } })
  const run = (rawInput = '', agent = agentOf(looping('session-ccc33333-x')), signal = new AbortController().signal) => commands[0].handler({ agent, rawInput, signal })
  return { commands, run, dispose: () => disposers.forEach((d) => d()) }
}
vi.stubEnv('DSH_HOME', home)
afterEach(() => vi.stubEnv('DSH_HOME', home))

describe('plugin', () => {
  it('registers /local-doctor, not the /doctor of another plugin', () => {
    const { commands } = start()
    expect(plugin.name).toBe('local-doctor')
    expect(plugin.inject).toEqual(['commands'])
    expect(commands.map((c) => c.name)).toEqual(['local-doctor'])
    expect(commands[0].input.hint).toMatch(/all/)
  })
  it('reports on the session it is typed in, from memory', async () => {
    const { kind, text } = await start().run()
    expect(kind).toBe('success')
    // dsh shows only the first line until you click it.
    expect(text.split('\n')[0]).toBe('1 problem found: compaction kept running (4 min)')
    expect(text).toMatch(/\n\nSession ccc33333/)
    expect(text).toMatch(/Compaction kept running/)
    expect(text).not.toMatch(/aaa11111/)
    expect(text).not.toContain(SECRET)
  })
  it('reads through readEvents where dsh has it (0.3 and later mark snapshotEvents as deprecated)', async () => {
    const agent = agentOf(looping('session-eee55555-x'))
    const events = agent.session.snapshotEvents()
    agent.session.snapshotEvents = () => { throw new Error('removed') }
    agent.session.readEvents = async () => events
    expect((await start().run('', agent)).text).toMatch(/Session eee55555/)
  })
  it('works on dsh 0.1, with its own advice', async () => {
    const { text } = await start().run('', agentOf(looping('session-ddd44444-x', 0, false), true))
    expect(text).toMatch(/dsh 0\.1/)
    expect(text).not.toMatch(/headroom/)
  })
  it('starts with the good news when there is nothing to fix', async () => {
    const { text } = await start().run('', agentOf(log().route('gpu', 'm').turn().step().reply(3).endStep().end()))
    expect(text).toMatch(/^No repeated compaction, timeouts or cut-off replies found\.\n\nSession/)
    expect(text.match(/No repeated compaction/g)).toHaveLength(1)
  })
  it('names several problems, biggest first', async () => {
    const l = looping('session-eee55555-x').turn().step().wait(300).end({ kind: 'error', error: { code: 'TIMEOUT', message: 'pi-ai stream idle timeout after 300000ms' } })
    expect((await start().run('', agentOf(l))).text).toMatch(/^2 problems found: requests timed out \(5 min\), compaction kept running \(4 min\)\n/)
  })
  it.each([
    ['Still waiting for the model: 25 min so far', (l) => l],
    ['A tool is still running: 25 min so far', (l) => { l.reply(1); l.events.push({ type: 'tool/call', time: l.events.at(-1).time, data: { callId: 'x', name: SECRET } }); return l }],
    ['Still compacting: 25 min so far', (l) => { l.reply(1).endStep(); l.events.push({ type: 'compaction/start', time: l.events.at(-1).time, data: { compactionId: 'c', turn: 1 } }); return l }],
    ['Waiting for your approval: 25 min so far', (l) => { l.reply(1); const time = l.events.at(-1).time; l.events.push({ type: 'tool/call', time, data: { callId: 'x' } }, { type: 'approval/asked', time, data: { id: 'q', callId: 'x' } }); return l }],
  ])('says what is going on right now: %s', async (line, hang) => {
    const l = hang(log({ start: Date.now() - 25 * 60000 }).route('gpu', 'm').turn().step())
    const { text } = await start().run('', agentOf(l))
    expect(text.split('\n')[0]).toBe(`${line}. Nothing else found so far.`)
  })
  it('sees a compaction before the first step and a manual /compact', async () => {
    const at = Date.now() - 5 * 60000
    const compacting = (turn) => ({ type: 'compaction/start', time: at, data: { compactionId: 'c', turn } })
    const first = log({ start: at }).route('gpu', 'm').turn(); first.events.push(compacting(1))
    const manual = log({ start: at }).route('gpu', 'm').turn().step().reply(1).endStep().end(); manual.events.push(compacting(null))
    for (const l of [first, manual]) expect((await start().run('', agentOf(l))).text).toMatch(/^Still compacting: 5 min so far\./)
    manual.events.push({ type: 'compaction/end', time: at + 1000, data: { compactionId: 'c', turn: null } })
    const { text } = await start().run('', agentOf(manual))
    expect(text).not.toMatch(/so far/)
    expect(text).toMatch(/0 s compacting/)
  })
  it('works right after a cancelled scan', async () => {
    const { run } = start()
    for (const delay of [0, 0, 1, 3]) {
      const stop = new AbortController(); const first = run('all', undefined, stop.signal)
      stop.abort()
      expect((await first).kind).toBe('error')
      if (delay) await new Promise((r) => setTimeout(r, delay))
      expect((await run('all')).kind).toBe('success')
    }
  })
  it('puts what is going on before earlier problems', async () => {
    const l = looping('session-fff66666-x').turn().step()
    expect((await start().run('', agentOf(l))).text).toMatch(/^Still waiting for the model: \d+ min so far\. 1 problem found: compaction/)
  })
  it('does not call an old interrupted request running', async () => {
    const l = log().route('gpu', 'm').turn().step().tool(1).end({ kind: 'aborted' }).turn().step().reply(1).endStep().end()
    expect((await start().run('', agentOf(l))).text).not.toMatch(/so far/)
  })
  it('counts failed turns in the first line', async () => {
    const auth = { kind: 'error', error: { code: 'AUTH', message: 'x' } }
    const l = log().route('gpu', 'm').turn().step().reply(1).end(auth).turn().step().end(auth)
    expect((await start().run('', agentOf(l))).text).toMatch(/^2 failed turns \(AUTH 2\)\n/)
    const both = looping('session-x').turn().step().end(auth)
    expect((await start().run('', agentOf(both))).text).toMatch(/^1 problem found: compaction kept running \(4 min\), and 1 other failed turn\n/)
  })
  it('names a kind of problem once, for all models', async () => {
    const l = log({ id: 'session-x' })
    for (const m of ['a', 'b', 'c']) l.route('gpu', m).turn().step().wait(300).end({ kind: 'error', error: { code: 'TIMEOUT', message: 'pi-ai stream idle timeout after 300000ms' } })
    expect((await start().run('', agentOf(l))).text).toMatch(/^3 problems found: requests timed out \(15 min\)\n/)
  })
  it('says that a new fork has nothing of its own yet', async () => {
    const l = looping('session-x'); l.events.push({ type: 'session/end-seed', time: Date.now(), data: { inherited: true } })
    expect((await start().run('', agentOf(l))).text).toMatch(/since it was forked/)
  })
  it('blames the Node version only when that is the reason', async () => {
    const s = start(); const running = s.run('all'); s.dispose()
    expect((await running).text).not.toMatch(/Node/)
  })
  it('does not start a scan that is already cancelled', async () => {
    expect(await start().run('all', undefined, AbortSignal.abort())).toMatchObject({ kind: 'error', text: 'Cancelled.' })
  })
  it('keeps a shared scan going when one of two is cancelled', async () => {
    const { run } = start(); const stop = new AbortController()
    const [a, b] = [run('all', undefined, stop.signal), run('all')]
    stop.abort()
    expect(await a).toMatchObject({ kind: 'error' })
    expect(await b).toMatchObject({ kind: 'success' })
  })
  it('says so when nothing has happened yet', async () => {
    expect((await start().run('', agentOf(log()))).text).toMatch(/Nothing to report yet/)
  })
  it('shows the overview with chat instructions', async () => {
    const { run } = start()
    const { kind, text } = await run(' all')
    expect(kind).toBe('success')
    expect(text).toMatch(/^1 problem found: compaction kept running \(4 min\)\n\nLast 30 days: 1 session/)
    expect(text).toMatch(/aaa11111/)
    expect(text).toMatch(/1 older session not shown\. Use \/local-doctor all 90/)
    expect(text).not.toMatch(/--days/)
    expect((await run('all 90')).text).toMatch(/bbb22222/)
  })
  it('explains input it does not understand', async () => {
    for (const input of ['x', 'all x', 'all 0', 'all 5 6', '30']) expect(await start().run(input)).toMatchObject({ kind: 'error', text: expect.stringMatching(/Usage: \/local-doctor/) })
  })
  it('explains missing logs instead of failing', async () => {
    vi.stubEnv('DSH_HOME', join(home, 'none'))
    expect(await start().run('all')).toMatchObject({ kind: 'error', text: expect.stringMatching(/No dsh session logs/) })
  })
  it('stops the scan when the user cancels or the plugin goes away', async () => {
    const stop = new AbortController()
    const cancelled = start().run('all', undefined, stop.signal)
    stop.abort()
    expect(await cancelled).toMatchObject({ kind: 'error', text: expect.stringMatching(/cancelled/i) })
    const s = start(); const running = s.run('all'); s.dispose()
    expect(await running).toMatchObject({ kind: 'error' })
  })
  it('answers two requests at the same time', async () => {
    const { run } = start()
    const [a, b] = await Promise.all([run('all'), run('all')])
    expect(a.text).toBe(b.text)
  })
  it('never breaks the chat when a session looks unexpected', async () => {
    expect(await start().run('', { session: {} })).toMatchObject({ kind: expect.stringMatching(/success|error/) })
    expect(await start().run('', undefined)).toMatchObject({ kind: expect.any(String) })
  })
  it('does not load the log reader, which old Node versions cannot', () => {
    const seen = new Set(); const visit = (f) => {
      if (seen.has(f)) return
      seen.add(f)
      for (const [, i] of readFileSync(f, 'utf8').matchAll(/^(?:import|export)[^'\n]*from '(\.[^']+)'/gm)) visit(join(f, '..', i))
    }
    visit(join(import.meta.dirname, '../src/index.js'))
    expect([...seen].map((f) => f.split('/').at(-1))).not.toContain('sessions.js')
    expect(readFileSync(join(import.meta.dirname, '../src/index.js'), 'utf8')).not.toMatch(/writeFile|fetch\(/)
  })
})
