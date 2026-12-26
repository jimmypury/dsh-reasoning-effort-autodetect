import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { AsyncLocalStorage } from 'node:async_hooks'
import { scan, apply } from '../index.js'
import { matchKnowledge, resolve } from '../resolve.js'
import { mkdtemp, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { efforts, catalogLookup, publicCatalog, providerModels } from '../detect.js'

const signal = new AbortController().signal
const model = { reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high'] }] }
const mapping = { off: 'none', low: 'low', high: 'high' }
const credentials = { resolve: async () => ({ value: 'test-key' }) }

test('only explicit and compatible choices become levels', () => {
  assert.deepEqual(efforts(model), mapping)
  assert.deepEqual(efforts({ supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'unknown' }] }), { medium: 'medium' })
  assert.deepEqual(efforts({ reasoningEfforts: { max: 'ultra', off: null } }), { max: 'ultra', off: null })
  assert.equal(efforts({ reasoning: true, reasoning_options: [{ type: 'toggle' }] }), undefined)
  assert.equal(efforts({ reasoning: false }), false)
  assert.equal(efforts({ reasoning_efforts: ['off', 'max'] }, 'google-generative-ai'), undefined)
})

test('catalog uses namespace, original vendor, and rejects conflicting aliases', () => {
  const lookup = catalogLookup({ openai: { models: { 'gpt-test': model, other: model } },
    proxy: { models: { other: { reasoning_efforts: ['low'] } } } })
  assert.deepEqual(lookup('auto', 'alias/gpt-test'), mapping)
  assert.deepEqual(lookup('auto', 'proxy/other'), { low: 'low' })
  assert.equal(lookup('auto', 'other'), undefined)
})

function fixture(models) {
  const profile = { api: 'openai-completions', baseURL: 'https://gateway.invalid/v1', apiKeyEnv: 'TEST_KEY', models }
  const section = { ns: 'llm-pi-ai', value: { providers: { auto: profile } }, revision: 4 }
  const writes = []
  const ctx = { credentials, logger: { info() {}, warn() {} },
    settings: { describe: () => [section], mutate: async (...args) => { writes.push(args) } },
    llm: { listConfigurableProviders: () => [{ provider: 'auto', settingsNs: section.ns, settingsPath: ['providers', 'auto'] }] } }
  return { ctx, writes, profile }
}

test('one listing, per-model fallback, no key sent to public catalog, revision protected', async t => {
  const { ctx, writes } = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c', reasoningEfforts: false },
    { id: 'd', reasoningEfforts: { high: 'h' } }, { id: 'e' }])
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([String(url), new Headers(options.headers).get('authorization'), options.redirect])
    return Response.json(calls.length === 1 ? { data: [{ id: 'a', reasoning_efforts: ['medium'] }, { id: 'e', reasoning: false }] }
      : { auto: { models: { a: model, b: model, e: model } } })
  })
  await scan(ctx, signal, () => publicCatalog(signal))
  assert.deepEqual(calls, [['https://gateway.invalid/v1/models', 'Bearer test-key', 'error'], ['https://models.dev/api.json', null, 'error']])
  assert.deepEqual(writes, [['llm-pi-ai', [
    { op: 'set', path: ['providers', 'auto', 'models', '0', 'reasoningEfforts'], value: { medium: 'medium' } },
    { op: 'set', path: ['providers', 'auto', 'models', '1', 'reasoningEfforts'], value: mapping }
  ], 4]])
})

test('provider outage and cancellation leave manual settings intact', async t => {
  const { ctx, writes } = fixture([{ id: 'a' }])
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }))
  await scan(ctx, signal, async () => () => mapping)
  assert.equal(writes.length, 1)
  const controller = new AbortController()
  await assert.rejects(scan(ctx, controller.signal, async () => { controller.abort(); return () => mapping }), { name: 'AbortError' })
  assert.equal(writes.length, 1)
})

test('conflicting route default is skipped and excluded from source totals', async t => {
  const { ctx, profile, writes } = fixture([{ id: 'a' }])
  profile.reasoning = 'max'
  let log
  ctx.logger.info = message => { log = message }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'a', ...model }] }))
  await scan(ctx, signal, () => assert.fail('unexpected fallback'))
  assert.equal(writes.length, 0)
  assert.match(log, /供应商 0，models.dev 0，跳过 1/)
})

test('inherited models use overrides without replacing native reasoning', async t => {
  const { ctx, writes } = fixture([])
  ctx.llm.listModels = async () => [{ id: 'a' }, { id: 'b' }]
  ctx.llm.resolveModelInfo = async (_, id) => id === 'a' ? {} : { reasoning: { efforts: [{ id: 'high' }] } }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'a', ...model }] }))
  await scan(ctx, signal, async () => () => undefined)
  assert.deepEqual(writes[0][1], [{ op: 'set', path: ['providers', 'auto', 'modelOverrides', 'a', 'reasoningEfforts'], value: mapping }])
})

test('activation scans once, ignores self-writes, and rescans on external edits', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { ctx, profile } = fixture([{ id: 'a' }])
  const section = ctx.settings.describe()[0]
  let notify, dispose, state
  ctx.on = (_, listener) => { notify = listener }
  ctx.effect = fn => { dispose = fn() }
  ctx.commands = { register() {} }
  const unit = { loadAll: async () => ({ global: state }), setGlobal: async data => { state = data }, close: async () => {} }
  ctx.storage = { backend: { get: () => ({ kv: { open: async () => unit } }) } }
  ctx.settings.mutate = async (ns, ops) => {
    profile.models[0].reasoningEfforts = ops[0].value
    notify(ns, ++section.revision)
  }
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'a', ...model }] }))
  const tick = async () => {
    t.mock.timers.tick(1000)
    await new Promise(done => setImmediate(done))
  }
  apply(ctx)
  await tick()
  assert.deepEqual(profile.models[0].reasoningEfforts, mapping)
  await tick()
  assert.equal(requests.mock.callCount(), 1)
  notify(section.ns, ++section.revision)
  await tick()
  assert.equal(requests.mock.callCount(), 2)
  notify(section.ns, ++section.revision)
  dispose()
  await tick()
  assert.equal(requests.mock.callCount(), 2)
})

test('hot install schedules settings writes outside the inherited HMR transaction', { timeout: 5000 }, async t => {
  const { ctx } = fixture([{ id: 'a' }])
  const executing = new AsyncLocalStorage()
  const saved = Promise.withResolvers()
  ctx.get = key => key === 'hmr' ? { executing } : undefined
  ctx.on = () => {}
  ctx.commands = { register() {} }
  ctx.effect = fn => t.after(fn())
  ctx.settings.mutate = async () => saved.resolve(executing.getStore())
  const unit = { loadAll: async () => ({}), setGlobal: async () => {}, close: async () => {} }
  ctx.storage = { backend: { get: () => ({ kv: { open: async () => unit } }) } }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'a', ...model }] }))
  executing.run(true, () => apply(ctx))
  assert.equal(await saved.promise, undefined)
})

test('provider > public > knowledge > protocol, negatives terminate lookup', async () => {
  const opts = { provider: 'gateway', id: 'gpt-5.2-codex', api: 'openai-responses', getCatalog: async () => () => ({ max: 'max' }) }
  assert.deepEqual(await resolve({ ...opts, row: { reasoning_efforts: ['low'] } }), { source: 'api', value: { low: 'low' } })
  assert.equal((await resolve({ ...opts, row: { reasoning: true } })).source, 'models.dev')
  assert.equal((await resolve({ ...opts, row: { supportsReasoning: false } })).value, false)
  assert.equal((await resolve({ ...opts, getCatalog: async () => () => false })).value, false)
  opts.getCatalog = async () => undefined
  assert.equal((await resolve(opts)).rule, 'openai-gpt-5-2-codex')
  assert.equal((await resolve({ ...opts, id: 'gpt-4o' })).value, false)
  assert.equal((await resolve({ ...opts, id: 'private' })).source, 'protocol')
  assert.equal(matchKnowledge('ko1'), undefined)
  assert.equal(matchKnowledge('router/my-alias', 'GPT 5.4').id, 'openai-gpt-5-4')
})

test('manual settings skip all network calls and unknown models require consent', async t => {
  const { ctx, writes, profile } = fixture([{ id: 'a', reasoningEfforts: mapping }, { id: 'b', reasoningEfforts: false }])
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [] }))
  const run = () => scan(ctx, signal, async () => undefined)
  await run()
  assert.equal(fetch.mock.callCount(), 0)
  profile.models.push({ id: 'unknown' })
  assert.equal((await run()).report.at(-1).source, 'protocol')
  assert.equal(writes.length, 0)
})

test('knowledge upgrades to API, survives outage and relinquishes manual edits', async t => {
  const { ctx, profile, writes } = fixture([{ id: 'deepseek-r1' }])
  let data = []
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data }))
  const run = previous => scan(ctx, signal, async () => undefined, previous)
  const first = await run()
  assert.equal(first.report[0].source, 'knowledge')
  profile.models[0].reasoningEfforts = writes[0][1][0].value
  data = [{ id: 'deepseek-r1', reasoning_efforts: ['high', 'max'] }]
  const second = await run(first.records)
  assert.equal(second.report[0].source, 'api')
  profile.models[0].reasoningEfforts = { max: 'max', high: 'high' }
  data = []
  assert.equal((await run(second.records)).report[0].source, 'api')
  profile.models[0].reasoningEfforts = { low: 'custom' }
  assert.deepEqual((await run(second.records)).records, {})
  assert.equal(writes.length, 2)
})

test('DSH commands and storage: reject stale proposals, persist approval, upgrade later', { skip: !process.env.DSH_INSTALL_DIR }, async t => {
  const require = createRequire(process.env.DSH_INSTALL_DIR + '/package.json')
  const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
  const { CommandRuntime, parseCommand } = await import(require.resolve('@deepseek-ai/dsh-commands'))
  const { JsonStorageBackend } = await import(require.resolve('@deepseek-ai/dsh-storage-json'))
  const root = await mkdtemp(join(await realpath(tmpdir()), 'efforts-test-'))
  const backend = new JsonStorageBackend(root)
  let dispose
  t.after(async () => {
    dispose?.()
    await backend.close()
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true })
  })
  const { ctx, profile } = fixture([{ id: 'private' }, { id: 'other' }])
  const section = ctx.settings.describe()[0]
  ctx.settings.mutate = async (_, ops, rev) => {
    assert.equal(rev, section.revision++)
    for (const op of ops) profile.models[op.path[3]].reasoningEfforts = op.value
  }
  let data = []
  t.mock.method(globalThis, 'fetch', async url => Response.json(String(url).includes('models.dev') ? {} : { data }))
  function mount() {
    const host = new Context()
    new CommandRuntime(host)
    apply({ ...ctx, commands: host.commands, storage: { backend: { get: () => backend } }, on() {}, effect(fn) { dispose = fn() } })
    return line => host.commands.find({ ctx: host }, 'efforts').handler({ signal, rawInput: parseCommand(line).rawInput })
  }
  let send = mount()
  const getApproval = async () => {
    const result = await send('/efforts')
    assert.equal(result.kind, 'success', result.text)
    return result.text.match(/\/efforts accept \w+/)[0]
  }
  const stale = await getApproval()
  section.revision++
  assert.equal((await send(stale)).kind, 'error')
  assert.equal(profile.models[0].reasoningEfforts, undefined)
  assert.equal((await send(await getApproval())).kind, 'success')
  assert.equal(profile.models[0].reasoningEfforts.high, 'high')
  assert.equal(profile.models[1].reasoningEfforts, undefined)
  dispose()
  send = mount()
  assert.match((await send('/efforts')).text, /之前已确认/)
  profile.baseURL = 'https://another.invalid/v1'
  section.revision++
  const changed = await send('/efforts')
  assert.match(changed.text, /2 项待确认/)
  assert.match(changed.text, /尚未应用/)
  data = [{ id: 'private', reasoning_efforts: ['max'] }]
  assert.equal((await send('/efforts refresh')).kind, 'success')
  assert.deepEqual(profile.models[0].reasoningEfforts, { max: 'max' })
})

test('native list paths and protocol auth headers', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    calls.push([url.pathname, headers.get('x-api-key'), headers.get('x-goog-api-key')])
    return Response.json({ models: [{ name: 'models/m' }] })
  })
  for (const api of ['anthropic-messages', 'google-generative-ai']) {
    const rows = await providerModels({ api, baseURL: 'https://example.invalid/v1/', apiKeyEnv: 'TEST' }, credentials, signal)
    if (api === 'google-generative-ai') assert.ok(rows.has('m'))
  }
  assert.deepEqual(calls, [['/v1/models', 'test-key', null], ['/v1/models', null, 'test-key']])
})

test('installed DSH pi-ai exposes detected levels and sends the selected wire effort', { skip: !process.env.DSH_INSTALL_DIR, timeout: 10000 }, async t => {
  const require = createRequire(process.env.DSH_INSTALL_DIR + '/package.json')
  const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
  const pi = await import(require.resolve('@deepseek-ai/dsh-llm-pi-ai'))
  let body, adapter
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'example', ...model }] }))
    let text = ''
    for await (const chunk of req) text += chunk
    body = JSON.parse(text)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const { ctx, profile, writes } = fixture([{ id: 'example' }])
  profile.baseURL = `http://127.0.0.1:${server.address().port}/v1`
  await scan(ctx, signal, () => assert.fail('unexpected fallback'))
  profile.models[0].reasoningEfforts = writes[0][1][0].value
  const host = new Context()
  host.provide('credentials', credentials)
  host.provide('llm', { registerConfigurableProviders() {}, registerModelDiscovery() {}, registerAdapter(_, a) { adapter = a } })
  pi.apply(host, pi.Config({ providers: { auto: profile } }))
  const call = await adapter.prepareCall('auto', 'example')
  assert.deepEqual(call.model.reasoning.efforts.map(e => e.id), ['off', 'low', 'high'])
  const chunks = await Array.fromAsync(call.stream({ provider: 'auto', model: 'example', reasoningEffort: 'high',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'test' }] }] }))
  assert.equal(chunks.at(-1).reason.kind, 'stop', JSON.stringify(chunks.at(-1)))
  assert.equal(body.reasoning_effort, 'high')
})
