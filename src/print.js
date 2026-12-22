const TITLES = {
  compaction: 'Compaction kept running',
  timeout: 'Requests timed out',
  cut: 'Replies cut off by the output limit',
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

function otherErrors(sessions) {
  const codes = {}
  for (const s of sessions) for (const [code, n] of Object.entries(s.otherErrors)) codes[code] = (codes[code] ?? 0) + n
  const list = Object.entries(codes).sort((a, b) => b[1] - a[1]).map(([code, n]) => `${code} ${n}`)
  return list.length === 0 ? undefined : `Other failed turns: ${list.join(', ')}`
}
function times(sessions) {
  const parts = [['modelMs', 'waiting for the model'], ['toolMs', 'in tools'], ['compactMs', 'compacting'], ['approvalMs', 'waiting for your approval']]
  return parts.filter(([field], i) => i < 3 || total(sessions, field) >= 1000).map(([field, what]) => `${time(total(sessions, field))} ${what}`).join(', ')
}
const NOTHING = 'No repeated compaction, timeouts or cut-off replies found.'

export function printOverview({ sessions, problems, days, damaged, older }) {
  const period = `the last ${plural(days, 'day').replace(/^1 day$/, 'day')}`
  const out = []
  if (sessions.length === 0) out.push(`No sessions in ${period}.`)
  else {
    out.push(`${period[4].toUpperCase()}${period.slice(5)}: ${plural(sessions.length, 'session')}, ${times(sessions)}`)
    out.push(problems.length === 0 ? NOTHING : problems.map((p, i) => problem(p, i + 1)).join('\n\n'))
    const other = otherErrors(sessions)
    if (other) out.push(other)
    if (problems.length > 0) out.push('One session in detail: npx dsh-local-doctor <session id>')
  }
  if (older > 0) out.push(`${plural(older, 'older session')} not shown. Use --days to look further back.`)
  if (damaged > 0) out.push(`${plural(damaged, 'session log')} could not be read.`)
  return `${out.join('\n\n')}\n`
}

export function printSession(s, problems) {
  const routes = Object.entries(s.routes).map(([route, n]) => `${route} (${plural(n, 'reply').replace('replys', 'replies')})`)
  const out = [[`Session ${s.id} (${day(s.start)}): ${plural(s.turns, 'turn')}, ${plural(s.steps, 'step')}`, `${times([s])}`, ...(routes.length > 0 ? [`Models: ${routes.join(', ')}`] : [])].join('\n')]
  out.push(problems.length === 0 ? NOTHING : problems.map((p, i) => problem(p, i + 1, true)).join('\n\n'))
  const other = otherErrors([s])
  if (other) out.push(other)
  return `${out.join('\n\n')}\n`
}
