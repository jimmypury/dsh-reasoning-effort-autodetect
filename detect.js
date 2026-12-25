const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

// false means the endpoint explicitly rules out reasoning. Undefined allows fallback.
export function efforts(model, api) {
  if (!model || typeof model !== 'object') return
  if ([model.reasoning, model.reasoningEfforts, model.supports_reasoning, model.supportsReasoning,
    model.supports_reasoning_effort, model.can_reason, model.reasoning_efforts,
    model.capabilities?.reasoning, model.reasoning?.supported].includes(false)) return false
  const options = Array.isArray(model.reasoning_options) ? model.reasoning_options : []
  const candidates = [model.reasoningEfforts, model.reasoning_efforts, model.supported_reasoning_efforts,
    model.supported_reasoning_levels, model.reasoning_effort, model.reasoning?.efforts, model.reasoning?.effort,
    model.reasoning?.levels, model.capabilities?.reasoning_efforts, model.capabilities?.reasoning?.efforts,
    model.parameters?.reasoning_effort, ...options.filter(o => o?.type === 'effort')]
  for (const candidate of candidates) {
    const values = Array.isArray(candidate?.values) ? candidate.values : candidate?.enum ?? candidate
    if (!values || typeof values !== 'object') continue
    const pairs = Array.isArray(values) ? values.map(v => {
      const id = typeof v === 'string' ? v : v?.effort ?? v?.id ?? v?.value ?? v?.level
      return [id, v?.value ?? id]
    }) : Object.entries(values)
    const result = {}
    for (const [raw, wire] of pairs) {
      if (typeof raw !== 'string') continue
      const key = raw.toLowerCase() === 'none' ? 'off' : raw.toLowerCase()
      if (!levels.includes(key) || (api === 'google-generative-ai' && key === 'max')) continue
      if (key === 'off' && (wire === null || wire === 'off')) result.off = null
      else if (typeof wire === 'string' && /^[\w.-]{1,48}$/.test(wire)) result[key] = wire
    }
    if (Object.keys(result).some(k => k !== 'off')) return result
  }
}

export function catalogLookup(catalog) {
  const byId = new Map()
  for (const [provider, entry] of Object.entries(catalog)) {
    for (const [id, model] of Object.entries(entry?.models ?? {})) {
      if (!byId.has(id)) byId.set(id, new Map())
      byId.get(id).set(provider, model)
    }
  }
  return (provider, id, api) => {
    const parts = id.split('/')
    const bare = parts.at(-1)
    const native = /^(gpt-|o[134](?:-|$))/.test(bare) ? 'openai' : bare.startsWith('claude-') ? 'anthropic'
      : bare.startsWith('gemini-') ? 'google' : bare.startsWith('deepseek-') ? 'deepseek' : undefined
    const exact = byId.get(id)
    const simple = byId.get(bare)
    for (const entry of [exact?.get(provider), simple?.get(parts.at(-2)), simple?.get(native)]) {
      const found = efforts(entry, api)
      if (found !== undefined) return found
    }
    // For ambiguous gateway aliases accept only a consensus among explicit lists.
    for (const group of new Set([exact, simple])) {
      const answers = new Map()
      for (const model of group?.values() ?? []) {
        const found = efforts(model, api)
        if (found !== undefined) answers.set(JSON.stringify(found, levels), found)
      }
      if (answers.size) return answers.size === 1 ? answers.values().next().value : undefined
    }
  }
}

async function json(url, headers, signal, timeout) {
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('HTTP error')
  }
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 32 * 1024 * 1024) throw new Error('Catalog too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

export async function providerModels(profile, credentials, signal) {
  const url = new URL(profile.baseURL)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hostname === 'models.dev') throw new Error('Invalid endpoint')
  const anthropic = profile.api === 'anthropic-messages'
  const google = profile.api === 'google-generative-ai'
  const base = url.pathname.replace(/\/+$/, '')
  url.pathname = anthropic ? base.replace(/\/v1$/, '') + '/v1/models' : base + '/models'
  const headers = new Headers(profile.headers)
  if (anthropic) {
    headers.set('anthropic-version', '2023-06-01')
    url.searchParams.set('limit', '1000')
  }
  if (google) url.searchParams.set('pageSize', '1000')
  if (profile.apiKeyEnv) {
    const key = (await credentials.resolve(profile.apiKeyEnv))?.value?.trim()
    if (!key) throw new Error('Missing key')
    if (anthropic) headers.set('x-api-key', key)
    else if (google) headers.set('x-goog-api-key', key)
    else headers.set('authorization', `Bearer ${key}`)
  }
  const data = await json(url, headers, signal, 8000)
  const rows = Array.isArray(data) ? data : data.data ?? data.models
  const result = new Map()
  if (!Array.isArray(rows) && rows && typeof rows === 'object') {
    for (const [id, row] of Object.entries(rows)) result.set(id, row)
    return result
  }
  for (const row of rows) {
    const id = row?.id ?? row?.slug ?? row?.name
    if (typeof id === 'string') result.set(google ? id.replace(/^models\//, '') : id, row)
  }
  return result
}

export function publicCatalog(signal) {
  // No provider URL, model identifier, key or custom headers leave the host here.
  return json('https://models.dev/api.json', {}, signal, 15000).then(catalogLookup)
}
