#!/usr/bin/env node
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
// node:zlib reads zstd from 22.15 on, and in the 23 line from 23.8.
if (major < 22 || (major === 22 && minor < 15) || (major === 23 && minor < 8)) fail(`dsh-local-doctor needs Node 22.15 or newer (24 is fine, 23 only from 23.8). This is ${process.version}.`)

let args
try {
  args = parseArgs({ allowPositionals: true, options: { days: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } })
} catch (error) { fail(`${error.message}\n\n${HELP}`) }
const { values, positionals } = args
if (values.help) { process.stdout.write(HELP); process.exit(0) }
const days = values.days === undefined ? 30 : Number(values.days)
if (!(days > 0) || !Number.isFinite(days) || positionals.length > 1) fail(HELP)

const { dshHome, findProblems, overview, printOverview, printSession, readSessions, readSettings, shortId } = await import('../src/core.js')
const home = dshHome()
const json = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
const NONE = 'No dsh session logs found. If dsh keeps its files somewhere else, set DSH_HOME. Sessions stored in SQLite can only be checked in dsh, with /local-doctor.'

if (positionals.length === 1) {
  const { sessions, found } = readSessions(home)
  if (!found) fail(NONE)
  const wanted = shortId(positionals[0])
  const matches = sessions.filter((s) => wanted !== '' && s.id?.startsWith(wanted))
  if (matches.length === 0) fail(`No session starts with "${wanted}".`)
  if (matches.length > 1) fail(`Several sessions start with "${wanted}": ${matches.map((s) => s.id).join(', ')}`)
  const problems = findProblems(matches, readSettings(home))
  if (values.json) json({ session: matches[0], problems })
  else process.stdout.write(printSession(matches[0], problems))
} else {
  const view = overview(home, days)
  if (view === undefined) fail(NONE)
  if (values.json) json(view)
  else process.stdout.write(printOverview(view))
}
