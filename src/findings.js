// Groups what the sessions show into problems, biggest time loss first, each with the setting to change.

const STEPS_IN_A_ROW = 3
const DEFAULTS = { headroom: 65536, ratio: 0.8, summaryMax: 65536 }
const DEFAULTS_01 = { ratio: 0.8 }
const LONG_SUMMARY = 32768
const IDLE_SUGGESTION = 1800000
const NODE_LIMIT_MS = 295000   // Node ends a request after 300 s without data
const routeRow = (today) => {
  if (today.inSettingsYaml) return 'the "llm-pi-ai" part of ~/.dsh/settings.yaml'
  if (today.inHomePatch) return '~/.dsh/cordis.patch.yml, the patch file for all profiles'
  // Another plugin serves the route, it was deleted since, or whatever starts dsh keeps it in a file of its own.
  if (today.missing) return 'its settings, for which this tool found no "llm-pi-ai" row under ~/.dsh'
  if (today.inProviderRow) return 'the provider row of this route in ~/.dsh/profiles/<profile>/cordis.patch.yml'
  return 'the "llm-pi-ai" row of ~/.dsh/profiles/<profile>/cordis.patch.yml'
}
const COMPACTION_ROW = "dsh's compaction settings"
// Where they are depends on the dsh version, and a wrong patch can empty a preset.
const HOW_TO = 'How to change compaction settings: https://github.com/d3vmeh/dsh-context-budget#changing-dshs-compaction-settings'
// dsh 0.2 to 0.4 write the same log format, but dsh 0.4 (from 0.4.0-alpha.2) compacts at min(window * ratio,
// window - headroom) and refuses settings where a summary of minSummaryTokens does not fit above that. This tool
// cannot tell which rules a session ran under, and dsh-context-budget asks the running dsh.
const ON_04 = 'The log does not say which dsh wrote these sessions, and the numbers and settings above follow dsh 0.2 and 0.3. dsh 0.4 does not count maxTokens, keeps 32768 tokens free by default, and turns compaction off when a summary does not fit in the headroom. On dsh 0.4, type /context-budget in a session (plugin dsh-context-budget) for the lines to change.'
const plugin = (name, does) => `Plugin: ${name} (by the same author as this tool) ${does}.`

const sum = (items, value) => items.reduce((n, x) => n + value(x), 0)
const seconds = (ms) => `${Math.round(ms / 1000)} s`
const most = (values) => {
  const count = new Map()
  for (const v of values) if (v !== undefined) count.set(v, (count.get(v) ?? 0) + 1)
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0]
}

/** Tokens at which dsh compacts, and whether the ratio decides that. */
function triggerOf({ window, reply, headroom, ratio, legacy }) {
  const byRatio = Math.floor(window * ratio)
  if (legacy) return { at: byRatio, ratioDecides: true }
  const byRoom = window - reply - headroom
  return { at: Math.min(byRatio, byRoom), ratioDecides: byRatio <= byRoom }
}

function summaryAdvice(today, legacy) {
  if (legacy) {
    return [
      'The summaries were cut off or came back empty. dsh 0.1 allows a summary 8192 tokens unless maxTokens is set for compaction, and reasoning counts towards that.',
      today.summaryMax >= LONG_SUMMARY
        ? `Your settings allow ${today.summaryMax} tokens today. If it still happens, try a lower reasoning effort.`
        : `On dsh 0.1, try: maxTokens: ${LONG_SUMMARY} for this model in ${COMPACTION_ROW}, or a lower reasoning effort. Newer versions allow longer summaries by default.`,
    ]
  }
  const limit = today.summaryMax === undefined ? DEFAULTS.summaryMax : today.summaryMax
  const lines = [limit === null
    ? 'The summaries were cut off or came back empty. Reasoning counts towards the length of a summary.'
    : `The summaries were cut off or came back empty. A summary may use at most ${limit} tokens with your settings today, and reasoning counts towards that.`]
  if (limit !== null && limit < LONG_SUMMARY) lines.push(`Try: maxTokens: ${LONG_SUMMARY} for this model in ${COMPACTION_ROW}, or a lower reasoning effort.`)
  else lines.push('Try: a lower reasoning effort, or let a model that does not reason write the summaries (summarizationProvider and summarizationModel in ' + COMPACTION_ROW + ').')
  return lines
}

function compactionAdvice(items, today) {
  const reasons = {}
  for (const c of items) for (const [r, n] of Object.entries(c.reasons)) reasons[r] = (reasons[r] ?? 0) + n
  const total = sum(Object.values(reasons), (n) => n)
  const legacy = most(items.map((c) => c.legacy)) === true
  const pause = items.some((c) => c.skipped > 0) ? undefined : plugin('dsh-context-budget', 'stops the repeats when compaction keeps not helping')
  const old = legacy ? 'These sessions ran on dsh 0.1. Newer versions decide differently when to compact.' : ON_04
  if ((reasons.other ?? 0) * 2 > total) return ['Most attempts failed for another reason, for example a server error. Check the timeouts and failed turns in this report and the log of your model server.']
  if (((reasons['cut off'] ?? 0) + (reasons.empty ?? 0)) * 2 >= total && total > 0) return [...summaryAdvice(today, legacy), old, pause]

  const window = most(items.map((c) => c.window))
  const reply = most(items.map((c) => c.maxTokens))
  const defaults = legacy ? DEFAULTS_01 : DEFAULTS
  const headroom = today.headroom === undefined ? defaults.headroom : today.headroom
  const ratio = today.ratio === undefined ? defaults.ratio : today.ratio
  const known = window !== undefined && ratio !== null && (legacy || (reply !== undefined && headroom !== null))
  const lines = []
  let ratioDecides = legacy
  if (known) {
    const then = triggerOf({ window, reply, headroom, ratio, legacy })
    ratioDecides = then.ratioDecides
    if (then.at > 0) {
      const from = legacy ? `window ${window}, thresholdRatio ${ratio}` : `window ${window}, maxTokens ${reply}, headroom ${headroom}${today.headroom === undefined ? ', the default' : ' today'}`
      lines.push(`dsh compacted this model at about ${then.at} tokens (${from}). The system prompt, tools and recent messages may already fill most of that.`)
      const changes = legacy ? '' : [
        today.window > 0 && today.window !== window && `the window is ${today.window} today`,
        today.maxTokens > 0 && today.maxTokens !== reply && `maxTokens is ${today.maxTokens} today`,
      ].filter(Boolean).join(' and ')
      const now = triggerOf({ window: today.window || window, reply: today.maxTokens || reply, headroom, ratio, legacy }).at
      if (changes !== '' && now >= then.at * 1.5) return [...lines, `${changes[0].toUpperCase()}${changes.slice(1)}, so dsh now compacts at about ${now} tokens. This may already be solved.`, old, pause]
    }
  }
  if (ratioDecides) lines.push(`Try: fewer tools, a higher thresholdRatio in ${COMPACTION_ROW}, or a larger contextWindow if your server has it.`)
  else {
    lines.push(`Try: fewer tools, a smaller maxTokens${reply === undefined ? '' : ` (${reply} in these sessions)`} in ${routeRow(today)}, or a smaller headroomTokens in ${COMPACTION_ROW}. Set headroomTokens together with maxTokens there, because it is also the longest a summary can be.`)
  }
  return [...lines, old, pause]
}

function timeoutAdvice(items, today) {
  const lines = []
  // A request that ended right at the timeoutMs of the route was ended by that, whatever else it looks like.
  const kindOf = (t) => (['headers', 'connect'].includes(t.kind) && Math.abs(today.timeoutMs - t.ms) < 5000 ? 'request' : t.kind)
  const of = (kind) => items.filter((t) => kindOf(t) === kind)
  const row = routeRow(today)
  const nodePlugin = plugin('dsh-fetch-timeouts', 'raises that limit')
  let node = false
  const idle = of('idle')
  if (idle.length > 0) {
    const limit = most(idle.map((t) => t.limitMs))
    lines.push(`dsh gave up after ${seconds(limit)} without output, often while the server was still reading a long prompt.`)
    if (today.idleMs > limit) lines.push(`Your settings allow ${seconds(today.idleMs)} for this route today, so this may already be solved.`)
    else if (IDLE_SUGGESTION <= Math.max(limit, today.idleMs ?? 0)) lines.push('That is already a long time. Check the log of your model server to see what it was doing.')
    else {
      lines.push(`Try: streamIdleTimeoutMs: ${IDLE_SUGGESTION} on this route in ${row}.`, 'If your server sends nothing at all while it reads the prompt, Node has its own limit of 5 minutes after that one.')
      node = true
    }
  }
  const headers = of('headers')
  const raised = headers.filter((t) => !t.legacy && t.ms > NODE_LIMIT_MS + 35000)
  if (headers.length > raised.length) {
    lines.push('The server did not start to answer in time. Node ends such a request after 5 minutes, and dsh has no setting for that.')
    node = true
  }
  if (raised.length > 0) {
    // The log has no time for when a request left dsh, so a raised limit and a wait in a queue look the same.
    lines.push(`The server did not start to answer in time: dsh waited about ${seconds(Math.max(...raised.map((t) => t.ms)))}, longer than Node's usual 5 minutes. Either that limit was already raised (then raise it further where you set it), or the request first waited in a queue such as dsh-llm-gate and Node's 5 minutes ended it after that.`)
    node = true
  }
  const cut = of('cut')
  if (cut.some((t) => t.ms >= NODE_LIMIT_MS)) {
    lines.push('The connection ended in the middle of a reply. Check the log of your model server first. If the server was still working, Node ended the request after 5 minutes without data.')
    node = true
  } else if (cut.length > 0) lines.push('The connection ended in the middle of a reply, too early for a known time limit. Check the log of your model server.')
  if (node) lines.push(nodePlugin)
  if (of('connect').length > 0) lines.push('dsh could not connect to the server within seconds. Check that it is running and that the address of this route is right.')
  const slow = of('request')
  if (slow.length > 0) lines.push(today.timeoutMs > Math.max(...slow.map((t) => t.ms)) ? `Some requests took longer than this route allowed. Your settings allow ${seconds(today.timeoutMs)} today, so this may already be solved.` : `Some requests took longer than this route allows. Try: a higher timeoutMs on this route in ${row} (${today.timeoutMs > 0 ? `${seconds(today.timeoutMs)} today` : 'the default is 10 minutes'}).`)
  if (of('other').length > 0) lines.push('Some timeouts were of a kind this tool does not know.')
  return lines
}

/** The reply limit dsh sends when it knows the size of the prompt (pi-ai, clampMaxTokensToContext). */
function fairLimit({ window, prompt, maxTokens, legacy }) {
  let room = window - prompt - (legacy ? 4096 : Math.max(4096, Math.ceil(prompt * 0.15)))
  if (!legacy && room < 32768) room = Math.min(32768, window - prompt - 4096)
  return Math.min(maxTokens, Math.max(1, room))
}

function cutAdvice(items, today) {
  const kinds = new Map()   // cause -> the first reply it applies to
  for (const c of items) {
    let kind
    // That the model used all of maxTokens shows without the prompt size. dsh logs zeros when the server reports no usage.
    if (Number.isFinite(c.output) && c.output >= c.maxTokens * 0.9) kind = 'reached'
    else if (![c.output, c.maxTokens, c.prompt, c.window].every(Number.isFinite) || c.prompt === 0) kind = 'unknown'
    else kind = c.output < fairLimit(c) * 0.9 ? 'shrunk' : 'full'
    if (!kinds.has(kind)) kinds.set(kind, c)
  }
  const lines = []
  const shrunk = kinds.get('shrunk')
  if (shrunk) {
    lines.push(`A reply stopped at ${shrunk.output} tokens although maxTokens is ${shrunk.maxTokens} and the window had room. dsh lowers the limit when it overestimates the prompt. A limit in your server (num_predict or num_ctx in Ollama, for example) looks the same from here.`, plugin('dsh-output-room', "corrects dsh's limit on local routes"))
  }
  if (kinds.has('reached')) lines.push(`The model used all of maxTokens (${kinds.get('reached').maxTokens}). Try: a higher maxTokens in ${routeRow(today)}, or a lower reasoning effort.`)
  if (kinds.has('full')) lines.push('The prompt and the safety margin dsh keeps left too little of the context window for this reply. Try: /compact earlier, or a larger contextWindow if your server has it.')
  if (kinds.has('unknown')) lines.push('The log does not say enough about some of these replies to name a cause.')
  return lines
}

/** Say how, right after the advice that needs it. */
function withHowTo(lines) {
  const at = lines.findIndex((l) => l.includes(COMPACTION_ROW))
  return at < 0 ? lines : lines.toSpliced(at + 1, 0, HOW_TO)
}

export function findProblems(sessions, settings) {
  const groups = new Map()
  const add = (kind, item, session) => {
    const key = `${kind} ${item.route}`
    let g = groups.get(key)
    if (g === undefined) { g = { kind, route: item.route, items: [], bySession: new Map() }; groups.set(key, g) }
    g.items.push(item)
    g.bySession.set(session, (g.bySession.get(session) ?? 0) + item.ms)
  }
  for (const s of sessions) {
    for (const c of s.compaction) if (c.longestRun >= STEPS_IN_A_ROW || c.skipped > 0) add('compaction', c, s)
    for (const t of s.timeouts) add('timeout', t, s)
    for (const c of s.cuts) add('cut', c, s)
  }
  const advise = { compaction: compactionAdvice, timeout: timeoutAdvice, cut: cutAdvice }
  return [...groups.values()].map((g) => ({
    kind: g.kind,
    route: g.route,
    ms: sum(g.items, (x) => x.ms),
    count: g.kind === 'compaction' ? sum(g.items, (c) => c.attempts) : g.items.length,
    failed: g.kind === 'compaction' ? sum(g.items, (c) => c.attempts - (c.reasons.ok ?? 0)) : undefined,
    skipped: g.kind === 'compaction' ? sum(g.items, (c) => c.skipped) : undefined,
    longestRun: g.kind === 'compaction' ? Math.max(...g.items.map((c) => c.longestRun)) : undefined,
    sessions: [...g.bySession].map(([s, ms]) => ({ id: s.id, end: s.end, ms })).sort((a, b) => b.ms - a.ms),
    advice: withHowTo(advise[g.kind](g.items, settings.route(g.route)).filter(Boolean)),
  })).sort((a, b) => b.ms - a.ms)
}
