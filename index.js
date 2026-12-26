import { createHash } from 'node:crypto'
import { providerModels, publicCatalog } from './detect.js'
import { resolve, same } from './resolve.js'

export const inject = ['settings', 'llm', 'credentials', 'piAiProviders', 'commands', 'storage']
const namespace = 'llm-pi-ai'
const sources = { api: '供应商', 'models.dev': 'models.dev', knowledge: '知识库', protocol: '协议推断', manual: '手动配置', native: '内置目录' }
const priority = ['api', 'models.dev', 'knowledge', 'protocol']
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const sectionOf = ctx => ctx.settings.describe().find(s => s.ns === namespace)
const display = value => value === false ? '关闭' : Object.entries(value ?? {}).map(([k, v]) => v && k !== v ? `${k}→${v}` : k).join(' / ')

async function targets(llm, provider, profile) {
  if (profile.models?.length) return profile.models.map((model, index) => ({
    id: model.id, name: model.name, current: model.reasoningEfforts, path: ['models', String(index)]
  }))
  return (await llm.listModels(provider)).map(({ id, name }) => ({
    id, name, current: profile.modelOverrides?.[id]?.reasoningEfforts, path: ['modelOverrides', id]
  }))
}

export async function scan(ctx, signal, getCatalog, previous = {}) {
  const section = sectionOf(ctx)
  if (!section?.value?.providers) throw new Error('Missing pi-ai settings')
  const ops = [], report = [], records = {}
  const counts = { api: 0, 'models.dev': 0, knowledge: 0 }
  let skipped = 0
  for (const route of ctx.llm.listConfigurableProviders()) {
    const provider = route.provider
    if (route.settingsNs !== namespace || !Object.hasOwn(section.value.providers, provider)) continue
    const profile = section.value.providers[provider]
    const { api } = profile
    const baseURL = profile.baseURL || route.baseURLEnv?.map(k => process.env[k]).find(Boolean) || route.defaultBaseURL
    const endpoint = digest([baseURL, api])
    let models
    try {
      if (route.error) throw new Error('Invalid route')
      models = await targets(ctx.llm, provider, profile)
    } catch {
      for (const [key, rec] of Object.entries(previous)) if (rec.provider === provider) records[key] = rec
      report.push({ label: provider, note: '无法枚举模型' })
      continue
    }
    let rows
    for (const { id, name, path, current } of models) {
      signal.throwIfAborted()
      const key = digest([provider, id, path[0]])
      const label = `${provider}/${id}`
      const old = previous[key]
      const owned = old && same(current, old.value)
      if (current !== undefined && !owned) {
        report.push({ label, value: current, source: 'manual' })
        continue
      }
      if (owned) records[key] = old
      if (!rows) {
        rows = new Map()
        if (baseURL) {
          try { rows = await providerModels({ ...profile, baseURL }, ctx.credentials, signal) }
          catch { if (!signal.aborted) ctx.logger.warn(`思考强度探测：${provider} 模型列表不可用，将查询 models.dev`) }
        }
      }
      signal.throwIfAborted()
      const result = await resolve({ provider, id, name, api, baseURL, row: rows.get(id), getCatalog })
      const { source, value } = result
      const target = [...route.settingsPath, ...path, 'reasoningEfforts']
      const item = { label, ...result }
      report.push(item)
      // A temporary outage must not downgrade a previously observed explicit ladder.
      if (owned && old.endpoint === endpoint && priority.indexOf(old.source) < priority.indexOf(source)) {
        Object.assign(item, { source: old.source, protocol: undefined, value: current, note: '保留上次高优先级结果' })
        continue
      }
      if (value === undefined || (profile.reasoning && (!value || !Object.hasOwn(value, profile.reasoning)))) {
        item.note = value === undefined ? '无可用建议' : '与供应商默认档位冲突，未写入'
        skipped++
        continue
      }
      if (path[0] === 'modelOverrides' && !owned && (source === 'knowledge' || source === 'protocol')) {
        const native = await ctx.llm.resolveModelInfo(provider, id, signal).catch(() => null)
        if (!native || native.reasoning?.efforts?.length) {
          Object.assign(item, { source: 'native', value: undefined, note: '保留内置目录配置' })
          continue
        }
      }
      if (source === 'protocol') {
        if (owned && old.source === 'protocol' && old.endpoint === endpoint && same(current, value)) {
          item.note = '之前已确认'
        } else {
          item.proposal = { key, provider, endpoint, target, current, id }
          if (owned) item.note = `尚未应用，当前仍为 ${display(current)}`
        }
        continue
      }
      if (value === false && !owned) {
        item.value = undefined
        item.note = '来源声明不支持可选档位，未写入，保留当前配置'
        skipped++
        continue
      }
      records[key] = { provider, endpoint, source, value }
      if (same(current, value)) continue
      ops.push({ op: 'set', path: target, value })
      counts[source]++
    }
  }
  signal.throwIfAborted()
  if (ops.length) await ctx.settings.mutate(section.ns, ops, section.revision)
  if (ops.length || skipped) ctx.logger.info(`思考强度探测：供应商 ${counts.api}，models.dev ${counts['models.dev']}，跳过 ${skipped}，知识库 ${counts.knowledge}`)
  return { records, report, revision: section.revision, changed: !!ops.length }
}

const descriptor = { name: 'reasoning_effort_autodetect', version: 1, tables: [], hasGlobal: true }
async function withStore(ctx, fn) {
  const unit = await ctx.storage.backend.get('json').kv.open(descriptor)
  try {
    const previous = (await unit.loadAll()).global ?? {}
    const next = await fn(previous)
    if (JSON.stringify(previous) !== JSON.stringify(next)) await unit.setGlobal(next)
  } finally { await unit.close() }
}

function present(report, page) {
  const sorted = [...report].sort((a, b) => Number(!!b.token) - Number(!!a.token))
  const pages = Math.max(1, Math.ceil(report.length / 10))
  if (!Number.isInteger(page) || page < 1 || page > pages) return { kind: 'error', text: `请输入 1 到 ${pages} 的页码` }
  const pending = sorted.filter(item => item.token).length
  const lines = [`共 ${report.length} 项，${pending} 项待确认。第 ${page}/${pages} 页。`]
  for (const item of sorted.slice((page - 1) * 10, page * 10)) {
    const title = item.label.replace(/[\r\n\t]/g, ' ')
    lines.push([title, sources[item.source], item.protocol, display(item.value), item.note].filter(Boolean).join(' · '))
    if (item.token) lines.push(`仅为猜测，确认写入请发送 /efforts accept ${item.token}`)
  }
  if (page < pages) lines.push(`下一页 /efforts ${page + 1}`)
  lines.push('重新探测 /efforts refresh')
  return { kind: 'success', text: lines.join('\n') }
}

export function apply(ctx) {
  const controller = new AbortController()
  const { signal } = controller
  let catalog, expires = 0, timer, latest, queue = Promise.resolve()
  function getCatalog() {
    if (Date.now() >= expires) {
      expires = Date.now() + 3600000
      catalog = publicCatalog(signal).catch(() => {
        expires = Date.now() + 60000
        if (!signal.aborted) ctx.logger.warn('无法读取 models.dev，继续查询本地知识库')
      })
    }
    return catalog
  }
  function enqueue(action) {
    const result = queue.then(() => { signal.throwIfAborted(); return action() })
    queue = result.catch(() => { if (!signal.aborted) ctx.logger.warn('思考强度探测未完成，请检查设置修订和本地存储') })
    return result
  }
  async function refresh(stop) {
    latest = undefined
    let next
    await withStore(ctx, async previous => {
      next = await scan(ctx, stop, getCatalog, previous)
      return next.records
    })
    stop.throwIfAborted()
    const section = sectionOf(ctx)
    if (!section || (!next.changed && section.revision !== next.revision)) throw new Error('Settings changed')
    for (const item of next.report) {
      if (item.proposal) item.token = digest([section.revision, item.proposal, item.value]).slice(0, 12)
    }
    latest = { report: next.report, revision: section.revision }
  }
  function schedule() {
    // DSH 0.3.0-rc.4 propagates its reload transaction through timers. Create
    // the deferred job outside that async scope so settings.mutate can queue
    // its own normal exclusive transaction after the reload completes.
    const scope = ctx.get?.('hmr')?.executing
    if (scope?.getStore?.() && typeof scope.exit === 'function') return scope.exit(startTimer)
    startTimer()
  }
  function startTimer() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      enqueue(() => {
        // Saving our own results also emits settings/document-updated.
        if (latest && latest.revision === sectionOf(ctx)?.revision) return
        return refresh(signal)
      })
    }, 800)
  }
  async function accept(token, stop) {
    const item = latest?.report.find(entry => entry.token === token)
    const section = sectionOf(ctx)
    const stale = { kind: 'error', text: '建议已失效，请重新发送 /efforts 查看。' }
    if (!item || section?.revision !== latest.revision) return stale
    const { key, target, endpoint, provider, current, id } = item.proposal
    const model = target.slice(0, -1).reduce((v, k) => v?.[k], section.value)
    if ((target[2] === 'models' && model?.id !== id) || !same(model?.reasoningEfforts, current)) return stale
    latest = undefined
    await withStore(ctx, async previous => {
      stop.throwIfAborted()
      await ctx.settings.mutate(section.ns, [{ op: 'set', path: target, value: item.value }], section.revision)
      return { ...previous, [key]: { provider, endpoint, source: 'protocol', value: item.value } }
    })
    schedule()
    return { kind: 'success', text: `已确认 ${item.label} 的推断档位。重新打开模型选择器查看。其余确认码已失效，请发送 /efforts 获取新码。` }
  }
  ctx.commands.register({
    name: 'efforts', description: '查看思考强度来源、重新探测或确认单个模型的协议推断',
    input: { hint: '页码 | refresh | accept 确认码' },
    handler: ({ rawInput, signal: request }) => enqueue(async () => {
      const stop = AbortSignal.any([signal, request])
      stop.throwIfAborted()
      const args = rawInput.trim()
      const confirm = /^accept\s+([a-f0-9]{12})$/.exec(args)
      if (confirm) return accept(confirm[1], stop)
      if (!/^(?:refresh|\d+)?$/.test(args)) return { kind: 'error', text: '用法 /efforts [页码 | refresh | accept 确认码]' }
      if (args === 'refresh') expires = 0
      if (!latest || args === 'refresh' || latest.revision !== sectionOf(ctx)?.revision) {
        clearTimeout(timer)
        await refresh(stop)
      }
      return present(latest.report, args && args !== 'refresh' ? Number(args) : 1)
    }).catch(() => ({ kind: 'error', text: '操作未完成，请检查设置和存储后使用 /efforts refresh 重试。' }))
  })
  ctx.on('settings/document-updated', ns => { if (ns === namespace) schedule() })
  ctx.effect(() => {
    schedule()
    return () => { clearTimeout(timer); controller.abort() }
  })
}
