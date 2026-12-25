import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { routeName } from './names.js'

const COMPACTION = '@deepseek-ai/dsh-compaction-basic'
const PROVIDER_ROW = '@deepseek-ai/dsh-llm-pi-ai/provider'   // dsh 0.3: one route in a row of its own
// dsh settings can contain JavaScript. It is never run, only skipped.
const customTags = [{ tag: 'tag:yaml.org,2002:js', resolve: () => undefined }]

function load(path) {
  try { return parse(readFileSync(path, 'utf8'), { customTags, logLevel: 'silent' }) } catch { return undefined }
}
function children(dir) {
  try { return readdirSync(dir) } catch { return [] }
}

/** The one number set for something, undefined when nothing sets it, null when two places disagree. */
function agreed(values) {
  const set = new Set(values.filter(Number.isFinite))
  return set.size > 1 ? null : [...set][0]
}

/** What today's settings say about a route. */
export function readSettings(home) {
  const oldFile = join(home, 'settings.yaml')   // dsh 0.1
  const homePatch = join(home, 'cordis.patch.yml')   // applies to every profile and wins over each of them
  const files = [
    oldFile,
    homePatch,
    ...children(join(home, 'profiles')).map((p) => join(home, 'profiles', p, 'cordis.patch.yml')),
    // dsh 0.2 and later leave this folder in place but do not read it.
    ...(existsSync(oldFile) ? children(join(home, '.agent-presets')).map((p) => join(home, '.agent-presets', p, 'agent.cordis.yml')) : []),
  ]
  const providers = []    // one per place that defines routes: { file, routes: { name: settings }, row }
  const compaction = []   // one compaction-basic config per place that sets it
  const seen = new Set()  // YAML can refer to itself

  const visit = (node, file) => {
    if (typeof node !== 'object' || node === null || seen.has(node)) return
    seen.add(node)
    if ((node.name === COMPACTION || node.id === 'compaction-basic') && node.config) compaction.push(node.config)
    // dsh replaces the config of a row as a whole, so a row with an empty config also counts: it has no routes.
    if (node.id === 'llm-pi-ai' && 'config' in node) providers.push({ file, routes: node.config?.providers ?? {} })
    if (node['llm-pi-ai']?.providers) providers.push({ file, routes: node['llm-pi-ai'].providers })
    if (node.name === PROVIDER_ROW && typeof node.config?.provider === 'string') providers.push({ file, row: true, routes: { [node.config.provider]: node.config } })
    for (const child of Object.values(node)) visit(child, file)
  }
  for (const file of files) try { visit(load(file), file) } catch { /* nested too deep to be a settings file */ }
  // The home patch comes last, so its llm-pi-ai row is the one in effect and a profile's is not.
  const fromHome = ({ file }) => file === homePatch
  const homeHasRoutes = providers.some((p) => fromHome(p) && !p.row)
  const sources = providers.filter((p) => p.row || !homeHasRoutes || fromHome(p) || p.file === oldFile)

  return {
    route(key) {
      const found = sources.flatMap(({ file, routes: all, row = false }) => Object.entries(all)
        .filter(([name, r]) => r && key.startsWith(routeName(name, 'x').slice(0, -1)))
        .map(([name, r]) => ({ file, name, r, row })))
      const longest = Math.max(...found.map(({ name }) => name.length))   // "a/b" also matches a provider "a"
      const named = found.filter(({ name }) => name.length === longest)
      // A provider row wins over the llm-pi-ai row. Within each kind, the home patch wins over a profile.
      const rows = named.filter(({ row }) => row)
      const kind = rows.length > 0 ? rows : named
      const inHome = kind.filter(fromHome)
      const routes = inHome.length > 0 ? inHome : kind
      const models = routes.map(({ name, r }) => (Array.isArray(r.models) ? r.models.find((m) => m && routeName(name, m.id) === key) : undefined))
      const policies = compaction.map((c) => {
        const own = Array.isArray(c.modelPolicies) ? c.modelPolicies.find((p) => p && routeName(p.provider, p.model) === key) : undefined
        return {
          headroom: own?.headroomTokens ?? c.headroomTokens,
          ratio: own?.thresholdRatio ?? c.thresholdRatio,
          // Without maxTokens, dsh lets a summary be as long as the headroom.
          summaryMax: own?.maxTokens ?? c.maxTokens ?? own?.headroomTokens ?? c.headroomTokens,
        }
      })
      return {
        ...(routes.length > 0 && routes.every(({ file }) => file === oldFile) && { inSettingsYaml: true }),
        ...(inHome.length > 0 && { inHomePatch: true }),
        ...(inHome.length === 0 && rows.length > 0 && { inProviderRow: true }),
        ...(routes.length === 0 && { missing: true }),
        idleMs: agreed(routes.map(({ r }) => r.streamIdleTimeoutMs)),
        timeoutMs: agreed(routes.map(({ r }) => r.timeoutMs)),
        headroom: agreed(policies.map((p) => p.headroom)),
        summaryMax: agreed(policies.map((p) => p.summaryMax)),
        ratio: agreed(policies.map((p) => p.ratio)),
        window: agreed(models.map((m) => m?.contextWindow)),
        maxTokens: agreed(models.map((m) => m?.maxTokens)),
      }
    },
  }
}
