const TITLES = {
  compaction: 'Compaction kept running',
  timeout: 'Requests timed out',
  cut: 'Replies cut off by the output limit',
}
const RUNNING = {
  model: 'Still waiting for the model',
  tool: 'A tool is still running',
  compaction: 'Still compacting',
  approval: 'Waiting for your approval',
}
const SHOWN = 5
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const time = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`)
const day = (ms) => (Number.isFinite(ms) ? new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'unknown date')
const total = (sessions, field) => sessions.reduce((n, s) => n + s[field], 0)

function wrap(text, indent, width = 92) {
  const lines = ['']
  for (const word of text.split(' ')) {
    if (lines.at(-1) !== '' && lines.at(-1).length + word.length + 1 > width - indent.length) lines.push('')
    lines[lines.length - 1] += (lines.at(-1) === '' ? '' : ' ') + word
  }
  return lines.map((l) => indent + l)
}

function detail(p) {
  if (p.kind === 'compaction') return `${plural(p.count, 'attempt')}, ${p.failed} failed, up to ${p.longestRun} steps in a row${p.skipped > 0 ? `, ${p.skipped} more skipped by dsh-context-budget` : ''}`
  return p.kind === 'timeout' ? plural(p.count, 'timeout') : plural(p.count, 'reply').replace('replys', 'replies')
}

function problem(p, n, one) {
  const lines = [`${n}. ${TITLES[p.kind]}: ${time(p.ms)}`, `   ${p.route}: ${detail(p)}`]
  if (!one) {
    const listed = p.sessions.slice(0, SHOWN).map((s) => `${s.id} (${day(s.end)}, ${time(s.ms)})`)
    if (p.sessions.length > SHOWN) listed.push(`${p.sessions.length - SHOWN} more`)
    lines.push(...wrap(`Sessions: ${listed.join(', ')}`, '   '))
  }
  for (const line of p.advice) lines.push(...wrap(line, '   '))
  return lines.join('\n')
}

function errorCodes(sessions) {
  const codes = {}
  for (const s of sessions) for (const [code, n] of Object.entries(s.otherErrors)) codes[code] = (codes[code] ?? 0) + n
  return Object.entries(codes).sort((a, b) => b[1] - a[1]).map(([code, n]) => `${code} ${n}`).join(', ')
}
function otherErrors(sessions) {
  const codes = errorCodes(sessions)
  return codes === '' ? undefined : `Other failed turns: ${codes}`
}
function times(sessions) {
  const parts = [['modelMs', 'waiting for the model'], ['toolMs', 'in tools'], ['compactMs', 'compacting'], ['approvalMs', 'waiting for your approval']]
  return parts.filter(([field], i) => i < 3 || total(sessions, field) >= 1000).map(([field, what]) => `${time(total(sessions, field))} ${what}`).join(', ')
}
const NOTHING = 'No repeated compaction, timeouts or cut-off replies found.'

/** dsh shows only the first line of a command's output until it is clicked, so that line has to say it. */
function headline(problems, sessions) {
  const failed = sessions.flatMap((s) => Object.values(s.otherErrors)).reduce((a, b) => a + b, 0)
  const byKind = new Map()
  for (const p of problems) byKind.set(p.kind, (byKind.get(p.kind) ?? 0) + p.ms)
  const list = [...byKind].map(([kind, ms]) => `${TITLES[kind][0].toLowerCase()}${TITLES[kind].slice(1)} (${time(ms)})`)
  const found = problems.length > 0
    ? `${plural(problems.length, 'problem')} found: ${list.join(', ')}${failed > 0 ? `, and ${plural(failed, 'other failed turn')}` : ''}`
    : failed > 0 ? `${plural(failed, 'failed turn')} (${errorCodes(sessions)})` : undefined
  const running = sessions.length === 1 ? sessions[0].running : undefined
  if (running !== undefined) return `${RUNNING[running.kind]}: ${time(running.ms)} so far. ${found ?? 'Nothing else found so far.'}`
  return found ?? NOTHING
}

/** `chat`: inside dsh, where the follow-up is a chat command. */
export function printOverview({ sessions, problems, days, damaged, older, sqlite }, { chat = false } = {}) {
  const period = `the last ${plural(days, 'day').replace(/^1 day$/, 'day')}`
  const out = chat && sessions.length > 0 ? [headline(problems, sessions)] : []
  if (sessions.length === 0) out.push(`No sessions in ${period}.`)
  else {
    out.push(`${period[4].toUpperCase()}${period.slice(5)}: ${plural(sessions.length, 'session')}, ${times(sessions)}`)
    if (problems.length > 0) out.push(problems.map((p, i) => problem(p, i + 1)).join('\n\n'))
    else if (!chat) out.push(NOTHING)
    const other = otherErrors(sessions)
    if (other) out.push(other)
    if (problems.length > 0) out.push(chat ? 'For one session, open it and type /local-doctor.' : 'One session in detail: npx dsh-local-doctor <session id>')
  }
  if (older > 0) out.push(`${plural(older, 'older session')} not shown. Use ${chat ? `/local-doctor all ${Math.max(90, days * 3)}` : '--days'} to look further back.`)
  if (sqlite) out.push('Sessions stored in SQLite are not included.')
  if (damaged > 0) out.push(`${plural(damaged, 'session log')} could not be read.`)
  return `${out.join('\n\n')}\n`
}

export function printSession(s, problems, { chat = false } = {}) {
  const routes = Object.entries(s.routes).map(([route, n]) => `${route} (${plural(n, 'reply').replace('replys', 'replies')})`)
  const out = [[`Session ${s.id} (${day(s.start)}): ${plural(s.turns, 'turn')}, ${plural(s.steps, 'step')}`, `${times([s])}`, ...(routes.length > 0 ? [`Models: ${routes.join(', ')}`] : [])].join('\n')]
  if (chat) out.unshift(headline(problems, [s]))
  if (problems.length > 0) out.push(problems.map((p, i) => problem(p, i + 1, true)).join('\n\n'))
  else if (!chat) out.push(NOTHING)
  const other = otherErrors([s])
  if (other) out.push(other)
  return `${out.join('\n\n')}\n`
}
