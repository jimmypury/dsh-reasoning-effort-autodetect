import knowledge from './knowledge.json' with { type: 'json' }
import { efforts } from './detect.js'

// Effort data only, extracted from dsh-better-reasoning-effort 0.5.5 (MIT).
const normalize = text => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const patterns = knowledge.flatMap(entry => entry.patterns.map(pattern => ({
  pattern: ` ${normalize(pattern)} `, entry
}))).sort((a, b) => b.pattern.length - a.pattern.length)

export function matchKnowledge(id, name) {
  for (const text of [id, name]) {
    if (typeof text !== 'string') continue
    const target = ` ${normalize(text)} `
    const hit = patterns.find(item => target.includes(item.pattern))
    if (hit) return hit.entry
  }
}

function infer(api, baseURL) {
  let host
  try { host = new URL(baseURL).hostname } catch { /* use configured protocol */ }
  const common = { low: 'low', medium: 'medium', high: 'high' }
  if (!api && /(^|\.)deepseek\.com$/.test(host)) {
    return { protocol: 'deepseek', value: { off: 'none', low: 'low', high: 'high', max: 'max' } }
  }
  if (!api && /(^|\.)anthropic\.com$/.test(host)) api = 'anthropic-messages'
  if (!api && host) api = 'openai-completions'
  if (api === 'google-generative-ai') return { protocol: api, value: { minimal: 'minimal', ...common } }
  if (['openai-completions', 'openai-responses', 'anthropic-messages'].includes(api)) {
    return { protocol: api, value: { off: api === 'openai-responses' ? 'none' : null, ...common } }
  }
}

// An explicit negative terminates lookup. A boolean true alone supplies no levels.
export async function resolve({ provider, id, name, api, baseURL, row, getCatalog }) {
  const direct = efforts(row, api)
  if (direct !== undefined) return { source: 'api', value: direct }
  const catalog = await getCatalog()
  const publicValue = catalog?.(provider, id, api)
  if (publicValue !== undefined) return { source: 'models.dev', value: publicValue }
  const entry = matchKnowledge(id, name)
  if (entry) return { source: 'knowledge', rule: entry.id, value: efforts({ reasoningEfforts: entry.efforts }, api) }
  return { source: 'protocol', ...infer(api, baseURL) }
}

export function same(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b, k) && a[k] === b[k])
}
