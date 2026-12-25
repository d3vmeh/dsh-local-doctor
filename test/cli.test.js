import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { NOT_SMALLER, SECRET, log } from './log.js'

const cli = fileURLToPath(new URL('../bin/cli.js', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'doctor-cli-'))
const save = (id, daysAgo) => {
  const l = log({ id, start: Date.now() - daysAgo * 864e5 }).route('gpu', 'm').turn().step().reply(1).endStep()
  for (let i = 0; i < 4; i += 1) l.compact(60, NOT_SMALLER).step().reply(1).endStep()
  mkdirSync(join(home, 'sessions/w', id), { recursive: true })
  writeFileSync(join(home, 'sessions/w', id, 'session.v4.jsonl'), l.end().events.map((e) => JSON.stringify(e)).join('\n'))
}
save('session-abc11111-x', 2); save('session-abc22222-x', 60)
const run = (args, env = { DSH_HOME: home }) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })

describe('command', () => {
  it('shows 30 days by default and more on request', () => {
    expect(run([]).stdout).toMatch(/abc11111/)
    expect(run([]).stdout).toMatch(/1 older session not shown/)
    expect(run([]).stdout).not.toMatch(/abc22222/)
    expect(run(['--days', '90']).stdout).toMatch(/abc22222/)
  })
  it('shows one session by the start of its id', () => {
    expect(run(['abc2']).stdout).toMatch(/^Session abc22222/)
    expect(run(['session-abc22222-x']).stdout).toMatch(/^Session abc22222/)
    expect(run(['abc'])).toMatchObject({ status: 1, stderr: expect.stringMatching(/abc11111, abc22222|abc22222, abc11111/) })
    expect(run(['zzz']).status).toBe(1)
  })
  it('prints JSON without session text', () => {
    const out = run(['--json', '--days', '90']).stdout
    expect(JSON.parse(out).problems[0]).toMatchObject({ kind: 'compaction', route: 'gpu/m', count: 8 })
    expect(out).not.toContain(SECRET)
  })
  it('explains wrong input and a missing dsh folder', () => {
    for (const a of [['--days', 'x'], ['--days', '1e999'], ['--nope'], ['a', 'b']]) expect(run(a).status).toBe(1)
    expect(run([], { DSH_HOME: join(home, 'none') }).stderr).toMatch(/DSH_HOME/)
    expect(run(['--help']).stdout).toMatch(/npx dsh-local-doctor/)
  })
  it('runs on nothing but Node and yaml, without network or child processes', () => {
    const sources = execFileSync('grep', ['-rhoE', "from '[^.'][^']*'", join(cli, '../../src'), cli], { encoding: 'utf8' })
    expect([...new Set(sources.trim().split('\n'))].sort()).toEqual(["from 'node:fs'", "from 'node:os'", "from 'node:path'", "from 'node:util'", "from 'node:worker_threads'", "from 'node:zlib'", "from 'yaml'"])
    expect(readFileSync(join(cli, '../../src/sessions.js'), 'utf8')).not.toMatch(/writeFile|unlink|rmSync/)
    expect(spawnSync('grep', ['-rnE', 'fetch\\(|WebSocket|node:(net|http|child_process)', join(cli, '../../src'), cli], { encoding: 'utf8' }).stdout).toBe('')
  })
})
