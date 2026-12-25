import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { overview } from '../src/overview.js'
import { printOverview } from '../src/print.js'
import { readSessions } from '../src/sessions.js'
import { readSettings } from '../src/settings.js'
import { log } from './log.js'

const home = () => mkdtempSync(join(tmpdir(), 'doctor-'))
const text = (l) => l.events.map((e) => JSON.stringify(e)).join('\n') + '\n'
function put(root, path, content) { const f = join(root, path); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, content) }

describe('readSessions', () => {
  it('reads old, new and plain logs, and frames appended one by one', () => {
    const h = home(); const [a, b, c] = ['a', 'b', 'c'].map((x) => log({ id: `session-${x.repeat(8)}` }).turn())
    put(h, 'sessions/w/session-a/session.jsonl.zstd', Buffer.concat(a.events.map((e) => zstdCompressSync(JSON.stringify(e) + '\n'))))
    put(h, 'sessions/w/session-b/session.v4.jsonl.zstd', zstdCompressSync(text(b)))
    put(h, 'sessions/w/session-c/session.v4.jsonl', text(c))
    const { sessions, damaged } = readSessions(h)
    expect(sessions.map((s) => [s.id, s.turns]).sort()).toEqual([['aaaaaaaa', 1], ['bbbbbbbb', 1], ['cccccccc', 1]])
    expect(damaged).toBe(0)
  })
  it('reads only the newest version when dsh kept the old file next to it', () => {
    const h = home()
    put(h, 'sessions/w/s/session.jsonl.zstd', zstdCompressSync(text(log().turn())))
    put(h, 'sessions/w/s/session.v4.jsonl.zstd', zstdCompressSync(text(log().turn().turn())))
    put(h, 'sessions/w/s/session.v10.jsonl.zstd', zstdCompressSync(text(log().turn().turn().turn())))
    expect(readSessions(h).sessions.map((s) => s.turns)).toEqual([3])
  })
  it('keeps what it can read when the last write was cut short', () => {
    const h = home(); const l = log().turn().turn()
    const packed = Buffer.concat(l.events.map((e) => zstdCompressSync(JSON.stringify(e) + '\n')))
    put(h, 'sessions/w/s/session.v4.jsonl.zstd', packed.subarray(0, packed.length - 6))
    expect(readSessions(h).sessions.map((s) => s.turns)).toEqual([1])
  })
  it('treats damage in the middle of a log the same on every Node version', () => {
    const h = home(); const frames = log().turn().turn().events.map((e) => zstdCompressSync(JSON.stringify(e) + '\n'))
    put(h, 'sessions/w/s/session.v4.jsonl.zstd', Buffer.concat([frames[0], frames[1], Buffer.from('broken frame'), frames[2]]))
    expect(readSessions(h)).toMatchObject({ sessions: [], damaged: 1 })
  })
  it('says when there are also sessions in SQLite', () => {
    const h = home(); put(h, 'sessions/w/s/session.v4.jsonl', text(log({ start: Date.now() }).turn()))
    expect(printOverview(overview(h, 30))).not.toMatch(/SQLite/)
    put(h, 'sessions/.segments/sessions.sqlite', 'x')
    expect(printOverview(overview(h, 30))).toMatch(/Sessions stored in SQLite are not included/)
  })
  it('reads text with several bytes per character across writes', () => {
    const h = home(); const l = log().turn(); l.events.push({ type: 'x', time: 1, data: '你好'.repeat(50) }); l.turn()
    const raw = Buffer.from(text(l)); const cut = raw.indexOf(Buffer.from('好')) + 1
    put(h, 'sessions/w/s/session.v4.jsonl.zstd', Buffer.concat([zstdCompressSync(raw.subarray(0, cut)), zstdCompressSync(raw.subarray(cut))]))
    expect(readSessions(h).sessions[0].turns).toBe(2)
  })
  it('counts a damaged log, skips broken lines and says when there are no logs', () => {
    const h = home()
    put(h, 'sessions/w/x/session.v4.jsonl.zstd', 'not zstd')
    put(h, 'sessions/w/y/session.v4.jsonl', text(log().turn()) + '{"type":"turn/sta')
    const r = readSessions(h)
    expect([r.damaged, r.sessions.length, r.sessions[0].turns]).toEqual([1, 1, 1])
    expect(readSessions(home())).toEqual({ sessions: [], damaged: 0, found: false })
  })
})

describe('readSettings', () => {
  const patch = `
- id: llm-pi-ai
  config:
    providers:
      gpu: { baseURL: http://127.0.0.1:1/v1, streamIdleTimeoutMs: 900000, models: [ { id: m, contextWindow: 65536, maxTokens: 9000 } ] }
      plain: { models: [ { id: m } ] }
- insert:
    - id: preset-local
      disabled: !!js process.platform === 'win32'
      config:
        config:
          - name: '@deepseek-ai/dsh-compaction-basic'
            config: { headroomTokens: 20000, modelPolicies: [ { provider: gpu, model: m, headroomTokens: 8192, thresholdRatio: 0.5 } ] }
`
  it('finds route limits and compaction policies, through !!js tags', () => {
    const h = home(); put(h, 'profiles/web/cordis.patch.yml', patch)
    const s = readSettings(h)
    expect(s.route('gpu/m')).toEqual({ idleMs: 900000, timeoutMs: undefined, headroom: 8192, summaryMax: 8192, ratio: 0.5, window: 65536, maxTokens: 9000 })
    expect(s.route('plain/m')).toEqual({ idleMs: undefined, timeoutMs: undefined, headroom: 20000, summaryMax: 20000, ratio: undefined, window: undefined, maxTokens: undefined })
    expect(s.route('gone/m')).toMatchObject({ idleMs: undefined })
  })
  it('reads dsh 0.1 settings, ignores a broken file and works with none', () => {
    const h = home()
    put(h, 'settings.yaml', 'llm-pi-ai: { providers: { old: { streamIdleTimeoutMs: 5 } } }')
    put(h, 'profiles/web/cordis.patch.yml', '- a: [')
    expect(readSettings(h).route('old/x')).toEqual({ inSettingsYaml: true, idleMs: 5, timeoutMs: undefined, headroom: undefined, summaryMax: undefined, ratio: undefined, window: undefined, maxTokens: undefined })
    expect(readSettings(home()).route('old/x')).toEqual({ missing: true, idleMs: undefined, timeoutMs: undefined, headroom: undefined, summaryMax: undefined, ratio: undefined, window: undefined, maxTokens: undefined })
  })
  it('reads old preset files only where dsh 0.1 is in use', () => {
    const h = home(); put(h, '.agent-presets/local/agent.cordis.yml', "- name: '@deepseek-ai/dsh-compaction-basic'\n  config: { thresholdRatio: 0.3 }")
    expect(readSettings(h).route('a/b').ratio).toBeUndefined()
    put(h, 'settings.yaml', 'a: 1')
    expect(readSettings(h).route('a/b').ratio).toBe(0.3)
  })
  it('knows which limit a summary has', () => {
    const at = (config) => { const h = home(); put(h, 'profiles/web/cordis.patch.yml', `- name: '@deepseek-ai/dsh-compaction-basic'\n  config: ${config}`); return readSettings(h).route('a/b').summaryMax }
    expect(at('{ headroomTokens: 9, maxTokens: 7 }')).toBe(7)
    expect(at('{ maxTokens: 7, modelPolicies: [ { provider: a, model: b, headroomTokens: 5 } ] }')).toBe(7)
    expect(at('{ headroomTokens: 9, modelPolicies: [ { provider: a, model: b, maxTokens: 3 } ] }')).toBe(3)
  })
  it('survives a file that refers to itself', () => {
    const h = home(); put(h, 'profiles/web/cordis.patch.yml', 'a: &a { b: *a }')
    expect(readSettings(h).route('a/b').idleMs).toBeUndefined()
  })
  it('finds a model whose id is a file path', () => {
    const h = home(); put(h, 'profiles/web/cordis.patch.yml', '- id: llm-pi-ai\n  config: { providers: { p: { models: [ { id: /home/me/x.gguf, contextWindow: 5 } ] } } }')
    expect(readSettings(h).route('p/x.gguf').window).toBe(5)
  })
  it('keeps providers apart when one name starts with the other', () => {
    const h = home(); put(h, 'profiles/web/cordis.patch.yml', '- id: llm-pi-ai\n  config: { providers: { a: { timeoutMs: 1 }, a/b: { timeoutMs: 2 } } }')
    expect([readSettings(h).route('a/b/m').timeoutMs, readSettings(h).route('a/c').timeoutMs]).toEqual([2, 1])
  })
  it('ignores a file that does not set a value', () => {
    const h = home(); put(h, 'profiles/a/cordis.patch.yml', patch); put(h, 'profiles/b/cordis.patch.yml', "- name: '@deepseek-ai/dsh-compaction-basic'\n  config: { auto: true }")
    expect(readSettings(h).route('gpu/m').headroom).toBe(8192)
  })
  it('lets the home patch win over a profile for the same route', () => {
    const h = home(); put(h, 'profiles/web/cordis.patch.yml', patch)
    put(h, 'cordis.patch.yml', '- id: llm-pi-ai\n  config: { providers: { gpu: { streamIdleTimeoutMs: 1800000, models: [ { id: m, contextWindow: 131072 } ] } } }')
    const s = readSettings(h)
    expect(s.route('gpu/m')).toMatchObject({ inHomePatch: true, idleMs: 1800000, window: 131072, maxTokens: undefined })
    expect(s.route('plain/m').inHomePatch).toBeUndefined()
  })
  it('knows that an llm-pi-ai row in the home patch replaces the one of a profile as a whole', () => {
    const h = home(); put(h, 'profiles/web/cordis.patch.yml', patch)
    put(h, 'cordis.patch.yml', '- id: llm-pi-ai\n  config: { providers: { other: { timeoutMs: 5 } } }')
    expect(readSettings(h).route('gpu/m')).toMatchObject({ missing: true, idleMs: undefined, window: undefined })
    expect(readSettings(h).route('other/x')).toMatchObject({ inHomePatch: true, timeoutMs: 5 })
  })
  it('keeps compaction settings from every file, because a short row in the home patch does nothing in web and desktop', () => {
    const h = home(); put(h, 'profiles/web/cordis.patch.yml', patch)
    put(h, 'cordis.patch.yml', "- id: compaction-basic\n  config: { headroomTokens: 4096 }")
    expect(readSettings(h).route('gpu/m').headroom).toBeNull()   // two places disagree: no number is better than a wrong one
  })
  it('knows that a provider row wins over the llm-pi-ai row, whichever file each is in', () => {
    const h = home()
    const row = (ms) => `- insert:\n    - id: llm-pi-ai-gpu\n      name: '@deepseek-ai/dsh-llm-pi-ai/provider'\n      config: { provider: gpu, timeoutMs: ${ms} }\n`
    put(h, 'cordis.patch.yml', '- id: llm-pi-ai\n  config: { providers: { gpu: { timeoutMs: 900000 }, plain: { timeoutMs: 5 } } }')
    put(h, 'profiles/web/cordis.patch.yml', row(777000))
    expect(readSettings(h).route('gpu/m')).toMatchObject({ timeoutMs: 777000, inProviderRow: true })
    expect(readSettings(h).route('gpu/m').inHomePatch).toBeUndefined()
    expect(readSettings(h).route('plain/m')).toMatchObject({ timeoutMs: 5, inHomePatch: true })
    // and of two provider rows the one in the home patch
    const both = home(); put(both, 'cordis.patch.yml', row(1)); put(both, 'profiles/web/cordis.patch.yml', row(2) + '- id: llm-pi-ai\n  config: { providers: { other: { timeoutMs: 3 } } }')
    expect(readSettings(both).route('gpu/m')).toMatchObject({ timeoutMs: 1, inHomePatch: true })
    expect(readSettings(both).route('other/m')).toMatchObject({ timeoutMs: 3 })   // a home provider row hides no profile route
  })
  it('knows that an llm-pi-ai row in the home patch with an empty config also replaces the one of a profile', () => {
    for (const row of ['- id: llm-pi-ai\n  config: {}', '- id: llm-pi-ai\n  config: { providers: }']) {
      const h = home(); put(h, 'profiles/web/cordis.patch.yml', patch); put(h, 'cordis.patch.yml', row)
      expect(readSettings(h).route('gpu/m')).toMatchObject({ missing: true })
    }
  })
  it('still reads the settings.yaml of dsh 0.1 next to a home patch', () => {
    const h = home()
    put(h, 'settings.yaml', 'llm-pi-ai: { providers: { old: { streamIdleTimeoutMs: 5 } } }')
    put(h, 'cordis.patch.yml', '- id: llm-pi-ai\n  config: { providers: { other: { timeoutMs: 5 } } }')
    expect(readSettings(h).route('old/x')).toMatchObject({ idleMs: 5 })
  })
  it('reads a provider row, which dsh 0.3 allows in the home patch', () => {
    const h = home(); put(h, 'cordis.patch.yml', "- insert:\n    - id: llm-pi-ai-team\n      name: '@deepseek-ai/dsh-llm-pi-ai/provider'\n      config: { provider: team, timeoutMs: 7, models: [ { id: m, contextWindow: 9 } ] }")
    expect(readSettings(h).route('team/m')).toMatchObject({ inHomePatch: true, timeoutMs: 7, window: 9 })
  })
  it('says when no file under the home sets up a route', () => {
    const h = home(); put(h, 'profiles/web/cordis.patch.yml', patch)
    expect(readSettings(h).route('gone/m').missing).toBe(true)
    expect(readSettings(h).route('gpu/m').missing).toBeUndefined()
  })
  it('gives no value when two profiles disagree', () => {
    const h = home(); put(h, 'profiles/a/cordis.patch.yml', patch); put(h, 'profiles/b/cordis.patch.yml', patch.replace('8192', '4096'))
    expect(readSettings(h).route('gpu/m')).toEqual({ idleMs: 900000, timeoutMs: undefined, headroom: null, summaryMax: null, ratio: 0.5, window: 65536, maxTokens: 9000 })
  })
})
