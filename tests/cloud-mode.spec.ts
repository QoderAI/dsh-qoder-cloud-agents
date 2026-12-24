import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { LlmError, type GenerateOptions, type RequestMessage, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { QoderCloudClient } from '../src/client.ts'
import { CLOUD_MODEL, CLOUD_PRESET_ID, CLOUD_PROVIDER, QoderCloudAdapter, splitHistory, type CloudModeOptions } from '../src/cloud-mode.ts'
import * as route from '../src/cloud-route.ts'
import * as plugin from '../src/index.ts'
import { TargetResolver } from '../src/target.ts'
import { startMockQoder, type StreamContext } from './mock-server.ts'

const user = (id: string, text: string, kind = 'user'): RequestMessage =>
  ({ id, role: 'user', content: [{ type: 'text', text }], source: { kind } }) as unknown as RequestMessage
const reply = (id: string, text: string, remoteSessionId?: string): RequestMessage => ({
  id,
  role: 'assistant',
  content: [{ type: 'text', text }],
  source: {
    kind: 'model',
    provider: 'qoder-cloud-agents',
    model: 'agent',
    ...remoteSessionId === undefined ? {} : { replayState: { response: { remoteSessionId } } },
  },
}) as unknown as RequestMessage
const system: RequestMessage = { id: 's', role: 'system', content: [{ type: 'text', text: 'sys' }], source: { kind: 'system-prompt' } } as unknown as RequestMessage

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}
const texts = (chunks: StreamChunk[], kind: 'text' | 'reasoning') => chunks
  .filter((c): c is Extract<StreamChunk, { type: 'block-end' }> => c.type === 'block-end' && c.block.type === kind)
  .map(c => (c.block as { text: string }).text)

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
  vi.restoreAllMocks()
})

let repo: string
beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'qoder-cloudmode-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't')
  writeFileSync(join(repo, 'a.txt'), 'a'); git('add', '.'); git('commit', '-q', '-m', 'one')
  git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
})
afterAll(() => rmSync(repo, { recursive: true, force: true }))

function adapterFor(baseURL: string, overrides: Partial<CloudModeOptions> = {}) {
  const resolver = new TargetResolver({
    configured: () => ({ environmentId: 'env_1', agentId: 'agent_1' }),
    agentName: 'dsh-qoder-cloud-delegate',
    model: 'ultimate',
    system: '',
    entryId: 'qoder-cloud-agents',
    persist: async () => true,
  })
  return new QoderCloudAdapter({
    client: async () => new QoderCloudClient({ baseURL, token: 'pt-test' }),
    resolver,
    turnContext: () => ({ cwd: repo, asker: undefined }),
    repository: 'auto',
    gitToken: async () => 'ghp_test',
    gitTokenEnv: 'QODER_GIT_TOKEN',
    gitUsername: undefined,
    branchPrefix: 'qoder-cloud-agents/',
    toolConfirmation: 'allow',
    environmentVariables: {},
    ...overrides,
  })
}

function stubGitHub() {
  const realFetch = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.startsWith('https://api.github.com/')) return new Response(JSON.stringify({ permissions: { push: true } }), { status: 200 })
    return realFetch(input, init)
  })
}

const options = (messages: RequestMessage[], extra: Partial<GenerateOptions> = {}): GenerateOptions => ({
  provider: 'qoder-cloud-agents',
  model: 'agent',
  messages,
  sessionId: 'session-1' as GenerateOptions['sessionId'],
  ...extra,
})

describe('splitHistory', () => {
  it('sends only what the user typed since the last reply and finds the remote session', () => {
    expect(splitHistory([system, user('u1', 'hello')])).toEqual({ replay: undefined, input: 'hello' })
    const followUp = splitHistory([
      system,
      user('u1', 'hello'),
      reply('a1', 'hi', 'sess_9'),
      user('n1', 'local notice', 'subagent-settled'),
      user('u2', 'and then?'),
    ])
    expect(followUp).toEqual({ replay: { remoteSessionId: 'sess_9' }, input: 'and then?' })
  })
})

describe('qoder-cloud-agents adapter', () => {
  it('creates a session on the first turn and streams messages, activity and the replay state', async () => {
    stubGitHub()
    const mock = await startMockQoder({
      stream: async (s: StreamContext) => {
        s.emit({ type: 'session.status_running' })
        const tool = s.emit({ type: 'agent.tool_use', name: 'Bash', input: { command: 'npm test' } })
        s.emit({ type: 'session.status_idle', stop_reason: { type: 'requires_action', event_ids: [tool] } })
        await s.waitFor('user.tool_confirmation')
        s.emit({ type: 'agent.tool_result', tool_use_id: tool, is_error: true, content: [{ type: 'text', text: '1 failing' }] })
        s.emit({ type: 'agent.message', content: [{ type: 'text', text: 'Fixed it and pushed.' }] })
        s.emit({ type: 'session.status_idle', stop_reason: { type: 'end_turn' } })
      },
    })
    cleanups.push(mock.close)
    const chunks = await collect(adapterFor(mock.baseURL).stream(options([system, user('u1', 'fix the tests')])))

    const created = mock.requests.find(r => r.path === '/sessions')!.body
    expect(created).toMatchObject({
      agent: 'agent_1',
      environment_id: 'env_1',
      metadata: { source: 'dsh', mode: 'cloud' },
      resources: [{ type: 'github_repository', url: 'https://github.com/acme/widgets.git', mount_path: '/data/workspace/widgets', authorization_token: 'ghp_test' }],
    })
    const message = mock.posted.find(e => e.type === 'user.message')!.content[0].text as string
    expect(message).toMatch(/^You are working in a Qoder Cloud sandbox[\s\S]*mounted at `\/data\/workspace\/widgets`[\s\S]*---\n\nfix the tests$/)

    expect(texts(chunks, 'reasoning')).toEqual([
      expect.stringMatching(/^Qoder Cloud session sess_1 · repository https:\/\/github.com\/acme\/widgets.git → branch qoder-cloud-agents\/[0-9a-f]{8}$/),
      '› Bash: npm test',
      '  ✗ 1 failing',
    ])
    expect(texts(chunks, 'text')).toEqual(['Fixed it and pushed.'])
    expect(chunks.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } })
    expect(chunks.at(-1)).toEqual({
      type: 'finish',
      reason: { kind: 'stop' },
      replayState: {
        response: {
          remoteSessionId: 'sess_1',
          baseURL: mock.baseURL,
          authFingerprint: expect.stringMatching(/^[0-9a-f]{16}$/),
        },
      },
    })
    // Block indexes are unique and each block is closed before the next opens.
    const starts = chunks.filter(c => c.type === 'block-start').map(c => (c as { index: number }).index)
    expect(new Set(starts).size).toBe(starts.length)
  })

  it('continues the same remote session on a follow-up without the preamble', async () => {
    const mock = await startMockQoder({
      stream: async (s) => {
        s.emit({ type: 'agent.message', content: [{ type: 'text', text: 'Sure.' }] })
        s.emit({ type: 'session.status_idle', stop_reason: { type: 'end_turn' } })
      },
    })
    cleanups.push(mock.close)
    const chunks = await collect(adapterFor(mock.baseURL).stream(options([
      system, user('u1', 'fix the tests'), reply('a1', 'done', 'sess_1'), user('u2', 'also update the README'),
    ])))
    expect(mock.requests.map(r => r.path)).not.toContain('/sessions')
    expect(mock.posted.find(e => e.type === 'user.message')!.content[0].text).toBe('also update the README')
    expect(texts(chunks, 'text')).toEqual(['Sure.'])
  })

  it('titles a session from the framed first human message', async () => {
    const mock = await startMockQoder({ stream: async () => {} })
    cleanups.push(mock.close)
    const framed = user('t', 'Generate the session title from this JSON array of human messages:\n'
      + JSON.stringify([{ seq: 3, text: '帮我看看这个仓库的状态' }]), 'dsh-session-title-llm')
    const chunks = await collect(adapterFor(mock.baseURL).stream(options([framed], { purpose: 'session-title' })))
    expect(texts(chunks, 'text')).toEqual(['帮我看看这个仓库的状态'])
    expect(mock.requests).toEqual([])
  })

  it('answers session titles locally', async () => {
    const mock = await startMockQoder({ stream: async () => {} })
    cleanups.push(mock.close)
    const chunks = await collect(adapterFor(mock.baseURL).stream(options([user('u1', 'Refactor the payment module\nand more')], { purpose: 'session-title' })))
    expect(texts(chunks, 'text')).toEqual(['Refactor the payment module'])
    expect(mock.requests).toEqual([])
  })

  it('turns a failed remote turn into an LlmError carrying the platform message', async () => {
    const mock = await startMockQoder({
      stream: async (s) => {
        s.emit({ type: 'session.error', error: { type: 'model_error', message: 'upstream overloaded', retry_status: { type: 'exhausted' } } })
        s.emit({ type: 'session.status_idle', stop_reason: { type: 'retries_exhausted' } })
      },
    })
    cleanups.push(mock.close)
    const failure = collect(adapterFor(mock.baseURL, { repository: 'none' }).stream(options([user('u1', 'x')])))
    await expect(failure).rejects.toBeInstanceOf(LlmError)
    await expect(failure).rejects.toThrow('upstream overloaded')
  })

  it('never retries a turn and advertises one model', async () => {
    const adapter = adapterFor('https://qoder.invalid')
    expect(adapter.providerRetryPolicy('qoder-cloud-agents')).toMatchObject({ mode: 'normal', maxRetries: 0 })
    expect(await adapter.listModels('qoder-cloud-agents')).toEqual([expect.objectContaining({
      provider: 'qoder-cloud-agents', id: 'agent', name: '云端模式（Qoder Cloud Agents）',
    })])
    expect(adapter.providerInfo('qoder-cloud-agents')).toEqual({ id: 'qoder-cloud-agents', name: 'Qoder Cloud Agents' })
  })

  it('reconciles missed SSE session.status_idle events via REST listSessionEvents', async () => {
    const mock = await startMockQoder({
      stream: async (s) => {
        s.emit({ type: 'session.status_running' })
        // Simulate proxy buffering / silent SSE where events land in durable session history only.
        s.persistOnly({ type: 'agent.message', content: [{ type: 'text', text: 'Reconciled from REST.' }] })
        s.persistOnly({ type: 'session.status_idle', stop_reason: { type: 'end_turn' } })
        await new Promise(() => {})
      },
    })
    cleanups.push(mock.close)
    const adapter = adapterFor(mock.baseURL, {
      repository: 'none',
      client: async () => new QoderCloudClient({ baseURL: mock.baseURL, token: 'pt-test', streamReconcileIntervalMs: 50 }),
    })
    const chunks = await collect(adapter.stream(options([system, user('u1', 'ping')])))
    expect(texts(chunks, 'text')).toEqual(['Reconciled from REST.'])
    expect(chunks.at(-1)).toEqual({
      type: 'finish',
      reason: { kind: 'stop' },
      replayState: {
        response: {
          remoteSessionId: 'sess_1',
          baseURL: mock.baseURL,
          authFingerprint: expect.stringMatching(/^[0-9a-f]{16}$/),
        },
      },
    })
  })

  it('retains the repository preamble when retrying after a failed first sendEvents', async () => {
    stubGitHub()
    let failSend = true
    const realFetch = globalThis.fetch
    const mock = await startMockQoder({
      stream: async (s) => {
        s.emit({ type: 'agent.message', content: [{ type: 'text', text: 'Recovered on retry.' }] })
        s.emit({ type: 'session.status_idle', stop_reason: { type: 'end_turn' } })
      },
    })
    cleanups.push(mock.close)
    const adapter = adapterFor(mock.baseURL, {
      client: async () => new QoderCloudClient({
        baseURL: mock.baseURL,
        token: 'pt-test',
        maxRetries: 0,
        fetch: async (input: any, init?: any) => {
          const url = typeof input === 'string' ? input : input.url
          if (failSend && url.endsWith('/sessions/sess_1/events') && (init?.method ?? 'GET') === 'POST') {
            failSend = false
            return new Response(
              JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'temporary gateway error' } }),
              { status: 502, headers: { 'content-type': 'application/json' } },
            )
          }
          return realFetch(input, init)
        },
      }),
    })

    await expect(collect(adapter.stream(options([system, user('u1', 'fix the tests')])))).rejects.toThrow('temporary gateway error')
    const chunks = await collect(adapter.stream(options([
      system,
      user('u1', 'fix the tests'),
      { id: 'r1', role: 'user', content: [], source: { kind: 'retry' } } as unknown as RequestMessage,
    ])))
    expect(texts(chunks, 'text')).toEqual(['Recovered on retry.'])
    expect(mock.requests.filter(r => r.method === 'POST' && r.path === '/sessions')).toHaveLength(1)
    expect(mock.posted).toHaveLength(1)
    expect(mock.posted[0].content[0].text).toMatch(/^You are working in a Qoder Cloud sandbox[\s\S]*mounted at `\/data\/workspace\/widgets`[\s\S]*---\n\nfix the tests$/)
  })
})

describe('cloud-route preset plugin', () => {
  it('pins the request route to qoder-cloud-agents and drops local-model controls', async () => {
    const ctx = new Context()
    await ctx.plugin(route)
    // A later, inner listener (e.g. a manual model pick) cannot win over the prepended route.
    ctx.on('agent/request' as never, (async (_payload: unknown, next: () => Promise<unknown>) => ({ ...await next() as object, provider: 'deepseek-official', model: 'deepseek-flash' })) as never)
    const resolved = await (ctx as any).waterfall('agent/request', { agent: {}, turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ provider: 'deepseek-official', model: 'deepseek-pro', reasoningEffort: 'high', maxTokens: 8000, temperature: 0.2 }))
    expect(resolved).toEqual({ provider: 'qoder-cloud-agents', model: 'agent', temperature: 0.2 })
    await ctx.fiber.dispose()
  })

  it('pins the {{provider}} / {{model}} prompt variables so the persona line stays stable across turns', async () => {
    const ctx = new Context()
    await ctx.plugin(route)
    const assembly = { sections: [], contexts: [], tools: [], variables: { provider: 'deepseek', model: 'deepseek-flash', cwd: '/w' } }
    const resolved = await (ctx as any).waterfall('system-prompt/assemble', assembly, {}, async () => assembly)
    expect(resolved.variables).toEqual({ provider: 'qoder-cloud-agents', model: 'agent', cwd: '/w' })
    await ctx.fiber.dispose()
  })

  it('pins agent.model before step preparation for dsh 0.2.2+ / 0.3+ agent-loop compatibility', async () => {
    const ctx = new Context()
    await ctx.plugin(route)

    let currentSelection: { provider: string; model: string; reasoningEffort?: string } | undefined = {
      provider: 'deepseek-official',
      model: 'deepseek-reasoner',
      reasoningEffort: 'high',
    }
    const selections: { provider: string; model: string; reasoningEffort?: string }[] = []
    const fakeAgent = {
      model: {
        current: () => currentSelection,
        select: (next: { provider: string; model: string; reasoningEffort?: string }) => {
          currentSelection = { ...next }
          selections.push(currentSelection)
        },
      },
    }

    // Recomposed blank session wakes into `running` before preStep reads `agent.model.current()`.
    ;(ctx as any).emit('agent/status', { agent: fakeAgent, status: 'running' })
    expect(currentSelection).toEqual({ provider: CLOUD_PROVIDER, model: CLOUD_MODEL })
    expect(selections).toEqual([{ provider: CLOUD_PROVIDER, model: CLOUD_MODEL }])

    // Step preparation now fixes `selection = fakeAgent.model.current()`, and `agent/request` must agree with it.
    const fixed = fakeAgent.model.current()!
    const resolved = await (ctx as any).waterfall(
      'agent/request',
      { agent: fakeAgent, turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ ...fixed, maxTokens: 8192, temperature: 0.1 }),
    )
    expect(resolved).toEqual({ provider: CLOUD_PROVIDER, model: CLOUD_MODEL, temperature: 0.1 })
    expect(resolved.provider).toBe(fixed.provider)
    expect(resolved.model).toBe(fixed.model)
    expect(resolved.reasoningEffort).toBe(fixed.reasoningEffort)

    // Even if a user picks a local model between turns, inbox insertion / running status re-pins to cloud.
    fakeAgent.model.select({ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'medium' })
    ;(ctx as any).emit('agent/inbox/inserted', { agent: fakeAgent, message: {} })
    expect(fakeAgent.model.current()).toEqual({ provider: CLOUD_PROVIDER, model: CLOUD_MODEL })

    await ctx.fiber.dispose()
  })
})

describe('dsh 0.3 host integration (agents.get & agent-preset/selected)', () => {
  it('resolves live root agents without agents.roots() and syncs model selection on preset toggle', async () => {
    stubGitHub()
    const mock = await startMockQoder({
      environments: [
        { id: 'env_1', name: 'Cloud A', config: { type: 'cloud' } },
        { id: 'env_2', name: 'Cloud B', config: { type: 'cloud' } },
      ],
      agents: [{ id: 'agent_1', name: 'dsh-qoder-cloud-delegate' }],
      stream: async (s) => {
        s.emit({ type: 'agent.message', content: [{ type: 'text', text: 'Cloud task done.' }] })
        s.emit({ type: 'session.status_idle', stop_reason: { type: 'end_turn' } })
      },
    })
    cleanups.push(mock.close)

    let selectedModel: { provider: string; model: string; reasoningEffort?: unknown } = {
      provider: 'deepseek-official',
      model: 'deepseek-chat',
      reasoningEffort: 'high',
    }
    const liveAgent = {
      id: 'session-dsh03',
      session: { id: 'session-dsh03', header: { id: 'session-dsh03', cwd: repo } },
      model: {
        current: () => selectedModel,
        select: (next: { provider: string; model: string; reasoningEffort?: unknown }) => {
          selectedModel = { ...next }
        },
      },
    }
    const subagent = {
      id: 'session-sub',
      session: { id: 'session-sub', header: { id: 'session-sub', cwd: repo, origin: 'subagent' } },
    }

    class Dsh03Agents extends Service {
      constructor(ctx: Context) { super(ctx, 'agents') }
      get(id: string) {
        if (id === liveAgent.id) return liveAgent
        if (id === subagent.id) return subagent
        return undefined
      }
      list() { return [liveAgent, subagent] }
    }
    class StubDefaultModel extends Service {
      constructor(ctx: Context) { super(ctx, 'agentDefaultModel') }
      currentSelection() {
        return { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' }
      }
    }
    class StubLlm extends Service {
      adapter: QoderCloudAdapter | undefined
      constructor(ctx: Context) { super(ctx, 'llm') }
      registerAdapter(_providers: string[], adapter: QoderCloudAdapter) {
        this.adapter = adapter
        return () => {}
      }
    }
    const askedAgents: unknown[] = []
    class StubQuestions extends Service {
      constructor(ctx: Context) { super(ctx, 'userQuestions') }
      async ask(req: { agent: unknown; questions: any[] }) {
        askedAgents.push(req.agent)
        return { answers: req.questions.map(q => ({ id: q.id, selected: ['Cloud B · env_2'] })) }
      }
    }

    class FixtureWorkingDirectory extends Service {
      constructor(ctx: Context) { super(ctx, 'workingDirectory') }
      get(session?: { header?: { cwd?: string } }) { return session?.header?.cwd ?? repo }
    }

    const ctx = new Context()
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(FixtureWorkingDirectory)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(Dsh03Agents)
    await ctx.plugin(StubDefaultModel)
    await ctx.plugin(StubLlm)
    await ctx.plugin(StubQuestions)
    const fiber = await ctx.plugin(plugin, { token: 'pt-test', baseURL: mock.baseURL, gitTokenEnv: 'QODER_GIT_TOKEN_UNSET' })
    cleanups.push(() => fiber.dispose())

    // Toggling Cloud Mode ON pins the blank session's model; toggling OFF restores the default model.
    ;(ctx as any).emit('agent-preset/selected', liveAgent.id, CLOUD_PRESET_ID)
    expect(selectedModel).toEqual({ provider: CLOUD_PROVIDER, model: CLOUD_MODEL })
    ;(ctx as any).emit('agent-preset/selected', liveAgent.id, 'standard')
    expect(selectedModel).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' })
    ;(ctx as any).emit('agent-preset/selected', liveAgent.id, CLOUD_PRESET_ID)
    expect(selectedModel).toEqual({ provider: CLOUD_PROVIDER, model: CLOUD_MODEL })

    // Running a cloud turn resolves both `cwd` (repo mount) and `asker` (interactive env question) via `agents.get()`.
    const adapter = (ctx.get('llm') as unknown as StubLlm).adapter!
    const chunks = await collect(adapter.stream(options([system, user('u1', 'run in cloud')], {
      sessionId: liveAgent.id as GenerateOptions['sessionId'],
    })))
    expect(texts(chunks, 'text')).toEqual(['Cloud task done.'])
    expect(askedAgents).toEqual([liveAgent])
    const created = mock.requests.find(r => r.method === 'POST' && r.path === '/sessions')!.body
    expect(created).toMatchObject({
      environment_id: 'env_2',
      agent: 'agent_1',
      resources: [{ type: 'github_repository', url: 'https://github.com/acme/widgets.git' }],
    })

    // Reentrant Session.append guard (dsh 0.3 emits `agent-preset/selected` inside `Session.append` observer pass):
    // model selection defers cleanly by one microtask instead of failing.
    let appending = true
    const reentrantAgent = {
      id: 'session-reentrant',
      session: { id: 'session-reentrant', header: { id: 'session-reentrant', cwd: repo } },
      model: {
        current: () => selectedModel,
        select: (next: { provider: string; model: string; reasoningEffort?: unknown }) => {
          if (appending) throw new Error('session append cannot reenter while another append is being published')
          selectedModel = { ...next }
        },
      },
    }
    const origGet = (ctx.get('agents') as any).get
    ;(ctx.get('agents') as any).get = (id: string) => (id === 'session-reentrant' ? reentrantAgent : origGet(id))
    selectedModel = { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' }
    ;(ctx as any).emit('agent-preset/selected', 'session-reentrant', CLOUD_PRESET_ID)
    appending = false
    await Promise.resolve()
    expect(selectedModel).toEqual({ provider: CLOUD_PROVIDER, model: CLOUD_MODEL })
  })

  it('prompts for QODER_PAT via userQuestions on first Cloud Mode turn when unconfigured, saves it, and finishes the turn', async () => {
    stubGitHub()
    const mock = await startMockQoder({
      token: 'pt-cloud_mode_pat_987654',
      environments: [{ id: 'env_cm1', name: 'Cloud Default', config: { type: 'cloud' } }],
      agents: [{ id: 'agent_cm1', name: 'dsh-qoder-cloud-delegate' }],
      stream: async (s) => {
        s.emit({ type: 'agent.message', content: [{ type: 'text', text: 'Authenticated in-turn and completed!' }] })
        s.emit({ type: 'session.status_idle', stop_reason: { type: 'end_turn' } })
      },
    })
    cleanups.push(mock.close)

    const liveAgent = {
      id: 'session-unauth',
      session: { id: 'session-unauth', header: { id: 'session-unauth', cwd: repo } },
    }
    class Dsh03Agents extends Service {
      constructor(ctx: Context) { super(ctx, 'agents') }
      get(id: string) { return id === liveAgent.id ? liveAgent : undefined }
    }
    class StubLlm extends Service {
      adapter: QoderCloudAdapter | undefined
      constructor(ctx: Context) { super(ctx, 'llm') }
      registerAdapter(_providers: string[], adapter: QoderCloudAdapter) {
        this.adapter = adapter
        return () => {}
      }
    }
    class StubCredentials extends Service {
      readonly store = new Map<string, string>()
      constructor(ctx: Context) { super(ctx, 'credentials') }
      async resolve(ref: string) {
        const val = this.store.get(String(ref))
        return val === undefined ? undefined : { value: val, source: 'file' }
      }
      async set(ref: string, value: string) { this.store.set(String(ref), value) }
      async unset(ref: string) { this.store.delete(String(ref)) }
    }
    const askedQuestionIds: string[] = []
    class StubQuestions extends Service {
      constructor(ctx: Context) { super(ctx, 'userQuestions') }
      async ask(req: { agent: unknown; questions: any[] }) {
        for (const q of req.questions) askedQuestionIds.push(q.id)
        return {
          answers: req.questions.map((q) => q.id === 'qoder-cloud-agents-pat'
            ? { id: q.id, selected: [], custom: 'pt-cloud_mode_pat_987654' }
            : { id: q.id, selected: [] }),
        }
      }
    }
    class FixtureWorkingDirectory extends Service {
      constructor(ctx: Context) { super(ctx, 'workingDirectory') }
      get() { return repo }
    }

    const ctx = new Context()
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(FixtureWorkingDirectory)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(Dsh03Agents)
    await ctx.plugin(StubLlm)
    await ctx.plugin(StubCredentials)
    await ctx.plugin(StubQuestions)
    const fiber = await ctx.plugin(plugin, {
      tokenEnv: 'QODER_PAT_CLOUDMODE_EMPTY',
      gitTokenEnv: 'QODER_GIT_TOKEN_UNSET',
      baseURL: mock.baseURL,
    })
    cleanups.push(() => fiber.dispose())

    const adapter = (ctx.get('llm') as unknown as StubLlm).adapter!
    const chunks = await collect(adapter.stream(options([system, user('u1', 'say hi from cloud')], {
      sessionId: liveAgent.id as GenerateOptions['sessionId'],
    })))
    expect(texts(chunks, 'text')).toEqual(['Authenticated in-turn and completed!'])
    expect(askedQuestionIds).toEqual(['qoder-cloud-agents-pat'])
    expect((ctx.get('credentials') as unknown as StubCredentials).store.get('QODER_PAT_CLOUDMODE_EMPTY')).toBe('pt-cloud_mode_pat_987654')

    // Rotating to a different PAT / account invalidates the previous account's replayed session instead of sending its remoteSessionId under the new token.
    const finishChunk = chunks.at(-1) as Extract<StreamChunk, { type: 'finish' }>
    const savedReplay = (finishChunk.replayState as { response: { remoteSessionId: string; baseURL: string; authFingerprint: string } }).response
    await (ctx.get('credentials') as unknown as StubCredentials).set('QODER_PAT_CLOUDMODE_EMPTY', 'pt-different_account_pat_111111')
    const replayedAssistant: RequestMessage = {
      id: 'a1',
      role: 'assistant',
      content: [{ type: 'text', text: 'Authenticated in-turn and completed!' }],
      source: {
        kind: 'model',
        provider: 'qoder-cloud-agents',
        model: 'agent',
        replayState: { response: savedReplay },
      },
    } as unknown as RequestMessage
    await expect(
      collect(adapter.stream(options([system, user('u1', 'say hi'), replayedAssistant, user('u2', 'follow up')], {
        sessionId: liveAgent.id as GenerateOptions['sessionId'],
      }))),
    ).rejects.toThrow('credentials or gateway changed since this conversation started')
  })

  it('provisions the managed agent with an available catalog model in Cloud Mode when ultimate is unavailable', async () => {
    stubGitHub()
    const mock = await startMockQoder({
      environments: [{ id: 'env_cn', name: 'Default', config: { type: 'cloud' } }],
      models: [
        { id: 'mode-8c1e23a59a97435baf5fb5acd977e18e', display_name: '基础（Standard）', is_enabled: true },
        { id: 'mode-d98246c0ef8840b399161f798f5831b1', display_name: '旗舰（Ultra）', is_enabled: true },
      ],
      stream: async (s) => {
        s.emit({ type: 'agent.message', content: [{ type: 'text', text: 'Cloud mode ready.' }] })
        s.emit({ type: 'session.status_idle', stop_reason: { type: 'end_turn' } })
      },
    })
    cleanups.push(mock.close)

    const resolver = new TargetResolver({
      configured: () => ({}),
      agentName: 'dsh-qoder-cloud-delegate',
      system: '',
      entryId: 'qoder-cloud-agents',
      persist: async () => true,
    })
    const adapter = new QoderCloudAdapter({
      client: async () => new QoderCloudClient({ baseURL: mock.baseURL, token: 'pt-test' }),
      resolver,
      turnContext: () => ({ cwd: repo, asker: undefined }),
      repository: 'none',
      gitToken: async () => undefined,
      gitTokenEnv: 'QODER_GIT_TOKEN',
      gitUsername: undefined,
      branchPrefix: 'qoder-cloud-agents/',
      toolConfirmation: 'allow',
      environmentVariables: {},
    })

    const chunks = await collect(adapter.stream(options([system, user('u1', 'check workspace')])))
    expect(texts(chunks, 'text')).toEqual(['Cloud mode ready.'])
    const createdAgent = mock.requests.find(r => r.method === 'POST' && r.path === '/agents')!.body
    expect(createdAgent).toMatchObject({
      name: 'dsh-qoder-cloud-delegate',
      model: 'mode-d98246c0ef8840b399161f798f5831b1',
    })
  })
})
