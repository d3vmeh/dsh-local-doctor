import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { findProblems } from './findings.js'
import { readSessions } from './sessions.js'
import { readSettings } from './settings.js'

const DAY = 24 * 60 * 60 * 1000

/** Everything the overview needs, or undefined when there are no session logs. */
export function overview(home, days) {
  const { sessions, damaged, found } = readSessions(home)
  if (!found) return undefined
  const used = sessions.filter((s) => s.turns > 0)
  const recent = used.filter((s) => s.end >= Date.now() - days * DAY)
  return { days, sessions: recent, problems: findProblems(recent, readSettings(home)), damaged, older: used.length - recent.length, sqlite: existsSync(join(home, 'sessions', '.segments', 'sessions.sqlite')) }
}
