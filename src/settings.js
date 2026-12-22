import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { routeName } from './names.js'

const COMPACTION = '@deepseek-ai/dsh-compaction-basic'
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
  const files = [
    oldFile,
    ...children(join(home, 'profiles')).map((p) => join(home, 'profiles', p, 'cordis.patch.yml')),
    // dsh 0.2 and later leave this folder in place but do not read it.
    ...(existsSync(oldFile) ? children(join(home, '.agent-presets')).map((p) => join(home, '.agent-presets', p, 'agent.cordis.yml')) : []),
  ]
  const providers = []    // one per place that defines routes: { file, routes: { name: settings } }
  const compaction = []   // one compaction-basic config per place that sets it
  const seen = new Set()  // YAML can refer to itself

  const visit = (node, file) => {
    if (typeof node !== 'object' || node === null || seen.has(node)) return
    seen.add(node)
    if ((node.name === COMPACTION || node.id === 'compaction-basic') && node.config) compaction.push(node.config)
    if (node.id === 'llm-pi-ai' && node.config?.providers) providers.push({ file, routes: node.config.providers })
    if (node['llm-pi-ai']?.providers) providers.push({ file, routes: node['llm-pi-ai'].providers })
    for (const child of Object.values(node)) visit(child, file)
  }
  for (const file of files) try { visit(load(file), file) } catch { /* nested too deep to be a settings file */ }

  return {
    route(key) {
      const found = providers.flatMap(({ file, routes: all }) => Object.entries(all)
        .filter(([name, r]) => r && key.startsWith(routeName(name, 'x').slice(0, -1)))
        .map(([name, r]) => ({ file, name, r })))
      const longest = Math.max(...found.map(({ name }) => name.length))   // "a/b" also matches a provider "a"
      const routes = found.filter(({ name }) => name.length === longest)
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
