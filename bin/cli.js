#!/usr/bin/env node
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const HELP = `Shows where time went in your DeepSeek Harness sessions, and which setting to change.

  npx dsh-local-doctor                 the last 30 days, biggest time loss first
  npx dsh-local-doctor <session id>    one session (the first characters are enough)

  --days <n>   look back this many days
  --json       print the result as JSON
  --help       show this text

It only reads files in ~/.dsh (or $DSH_HOME). It changes nothing and sends nothing.
`
const fail = (text) => { console.error(text); process.exit(1) }

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 15)) fail(`dsh-local-doctor needs Node 22.15 or newer. This is ${process.version}.`)

let args
try {
  args = parseArgs({ allowPositionals: true, options: { days: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } })
} catch (error) { fail(`${error.message}\n\n${HELP}`) }
const { values, positionals } = args
if (values.help) { process.stdout.write(HELP); process.exit(0) }
const days = values.days === undefined ? 30 : Number(values.days)
if (!(days > 0) || positionals.length > 1) fail(HELP)

const { findProblems, printOverview, printSession, readSessions, readSettings, shortId } = await import('../src/index.js')
const home = process.env.DSH_HOME?.trim().replace(/^~(?=$|[\\/])/, homedir()) || join(homedir(), '.dsh')
const { sessions, damaged, found } = readSessions(home)
if (!found) fail('No dsh session logs found. If dsh keeps its files somewhere else, set DSH_HOME. Sessions stored in SQLite cannot be read yet.')
const settings = readSettings(home)
const json = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)

if (positionals.length === 1) {
  const wanted = shortId(positionals[0])
  const matches = sessions.filter((s) => wanted !== '' && s.id?.startsWith(wanted))
  if (matches.length === 0) fail(`No session starts with "${wanted}".`)
  if (matches.length > 1) fail(`Several sessions start with "${wanted}": ${matches.map((s) => s.id).join(', ')}`)
  const problems = findProblems(matches, settings)
  if (values.json) json({ session: matches[0], problems })
  else process.stdout.write(printSession(matches[0], problems))
} else {
  const since = Date.now() - days * 24 * 60 * 60 * 1000
  const used = sessions.filter((s) => s.turns > 0)
  const recent = used.filter((s) => s.end >= since)
  const problems = findProblems(recent, settings)
  if (values.json) json({ days, sessions: recent, problems, damaged, older: used.length - recent.length })
  else process.stdout.write(printOverview({ sessions: recent, problems, days, damaged, older: used.length - recent.length }))
}
