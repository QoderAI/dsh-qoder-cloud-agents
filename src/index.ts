/**
 * Profile-named Qoder Cloud Agents subagent provider. Every accepted run
 * creates a Qoder Cloud session — mounting the delegating workspace's git
 * repository when there is one — sends the task, and returns the cloud
 * agent's final message to the parent when the turn settles.
 *
 * The environment and agent come from explicit config; otherwise the first
 * interactive delegation asks the user and saves the answer to the profile
 * (see ./target.ts), and `/qoder-cloud-agents` changes it later.
 *
 * @module dsh-qoder-cloud-agents
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  NO_START_CAPABILITIES,
  assertPositiveFinite,
  assertUsableCwd,
  type ResolvedSubagentStartRequest,
  type SubagentCapabilities,
  type SubagentProvider,
} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-llm'
import { AUTH_API_PATH, createAuthController } from './auth.ts'
import { type QoderCloudClient } from './client.ts'
import { CLOUD_PRESET_ID, CLOUD_PROVIDER, QoderCloudAdapter, type CloudTurnContext } from './cloud-mode.ts'
import { pinCloudModel } from './cloud-route.ts'
import { qoderCloudCommand } from './command.ts'
import { DEFAULT_TIMEOUT_MS, startQoderCloudRun } from './run.ts'
import { TargetResolver, type Asker, type Selection } from './target.ts'

export {
  AUTH_API_PATH,
  CN_BASE_URL,
  CN_PAT_URL,
  INTL_BASE_URL,
  INTL_PAT_URL,
  extractPatToken,
  isPatToken,
  patConsoleUrl,
} from './auth.ts'
export { QoderCloudClient, QoderCloudError } from './client.ts'
export { detectRepository, httpsRemote } from './git.ts'
export { DEFAULT_AGENT_MODEL, SelectionRequiredError, selectAgentModels } from './target.ts'
export { CLOUD_MODEL, CLOUD_PRESET_ID, CLOUD_PROVIDER, QoderCloudAdapter } from './cloud-mode.ts'

export const name = 'qoder-cloud-agents'
export const inject = ['subagents']

const DEFAULT_PROVIDER_NAME = 'qoder-cloud-agents'
const DEFAULT_AGENT_NAME = 'dsh-qoder-cloud-delegate'
/** Row id this package's bundle patch inserts; fallback when no Loader entry is known. */
const DEFAULT_ENTRY_ID = 'qoder-cloud-agents'
const MAX_TIMER_DELAY_MS = 2_147_483_647

const DEFAULT_SYSTEM = [
  'You are a coding agent running in a Qoder Cloud sandbox on behalf of another agent (DeepSeek Harness).',
  'Work autonomously: nobody can answer questions mid-task.',
  'Your final message is returned verbatim to the delegating agent, so make it a self-contained report.',
].join(' ')

export interface Config {
  /** Provider name on `ctx.subagents` (default `qoder-cloud-agents`). */
  providerName?: string
  /** Gateway base URL (default `https://api.qoder.com/api/v1/cloud`). Live-editable. */
  baseURL?: Volatile<string | undefined> | string
  /** Credential / environment variable holding the Qoder PAT (default `QODER_PAT`). */
  tokenEnv?: string
  /** Literal PAT; prefer {@link tokenEnv} so no secret enters configuration files. Live-editable. */
  token?: Volatile<string | undefined> | string
  /** Cloud agent (`agent_…`); unset: the plugin-managed agent, or ask in an interactive UI. Live-editable. */
  agentId?: Volatile<string | undefined> | string
  /** Name of the plugin-managed cloud agent. */
  agentName?: string
  /** Model of the plugin-managed cloud agent (unset: pick an available model from `/models`, preferring `ultimate` then `auto`). */
  model?: string
  /** System prompt of the plugin-managed cloud agent. */
  system?: string
  /** Cloud environment (`env_…`); unset: ask in an interactive UI, fail when ambiguous headless. Live-editable. */
  environmentId?: Volatile<string | undefined> | string
  /** `auto` mounts the cwd's git `origin` in the sandbox; `none` sends the task only. */
  repository?: 'auto' | 'none'
  /**
   * Credential / environment variable holding a git token for clone and push (default `QODER_GIT_TOKEN`):
   * a GitHub PAT, or a personal access token of the repository's Git host.
   */
  gitTokenEnv?: string
  /** Account for authenticated non-GitHub repositories (your user name on that Git host); default: the origin URL's user. */
  gitUsername?: string
  /** Prefix of the branch the cloud agent pushes its changes to. */
  branchPrefix?: string
  /** Answer to tool calls paused by the cloud agent's `always_ask` policy. */
  toolConfirmation?: 'allow' | 'deny'
  /** Extra sandbox environment variables for every session. */
  environmentVariables?: Record<string, string>
  /** Archive the cloud session after the turn settles (default keeps it for inspection). */
  archiveOnFinish?: boolean
  /** Ceiling for one delegated turn in milliseconds (default 2 h). */
  timeoutMs?: number
  /** Extra gateway headers. */
  headers?: Record<string, string>
}

export const Config: z<Config> = z.object({
  providerName: z.string().min(1).default(DEFAULT_PROVIDER_NAME),
  baseURL: z.string().min(1).volatile(),
  tokenEnv: z.string().role('credential-ref').default('QODER_PAT'),
  token: z.string().role('secret').volatile(),
  agentId: z.string().min(1).volatile(),
  agentName: z.string().min(1).default(DEFAULT_AGENT_NAME),
  model: z.string().min(1),
  system: z.string().default(DEFAULT_SYSTEM),
  environmentId: z.string().min(1).volatile(),
  repository: z.union(['auto', 'none'] as const).default('auto'),
  gitTokenEnv: z.string().role('credential-ref').default('QODER_GIT_TOKEN'),
  gitUsername: z.string().min(1),
  branchPrefix: z.string().min(1).default('qoder-cloud-agents/'),
  toolConfirmation: z.union(['allow', 'deny'] as const).default('allow'),
  environmentVariables: z.dict(z.string()).default({}),
  archiveOnFinish: z.boolean().default(false),
  timeoutMs: z.number().default(DEFAULT_TIMEOUT_MS),
  headers: z.dict(z.string()).default({}),
}) as z<Config>

/** Config after Cordis applied the schema defaults. */
type ResolvedConfig = Required<Omit<Config, 'baseURL' | 'token' | 'agentId' | 'model' | 'environmentId' | 'gitUsername'>>
  & Pick<Config, 'baseURL' | 'token' | 'agentId' | 'model' | 'environmentId' | 'gitUsername'>

/** Read a volatile field whether Cordis wrapped it or a caller passed a plain value. */
function live(value: Volatile<string | undefined> | string | undefined): string | undefined {
  if (value === undefined || typeof value === 'string') return value
  return value.get()
}

/**
 * The delegating workspace. dsh 0.2.1+ resolves `request.cwd`; 0.2.0 has no
 * such field, so fall back to the parent session's working directory.
 */
function requestCwd(ctx: Context, request: ResolvedSubagentStartRequest): string {
  const explicit = (request as { cwd?: unknown }).cwd
  if (typeof explicit === 'string') return explicit
  const session = (request.parent as { session?: unknown } | undefined)?.session
  return (session === undefined ? undefined : sessionCwd(ctx, session)) ?? process.cwd()
}

/** A session's working directory: the workingDirectory service, else its header. */
function sessionCwd(ctx: Context, session: unknown): string | undefined {
  const service = (ctx as unknown as { get(name: string): unknown }).get('workingDirectory') as
    { get?(session: unknown): unknown } | undefined
  const fromService = service?.get?.(session)
  if (typeof fromService === 'string') return fromService
  const header = (session as { header?: { cwd?: unknown } }).header
  return typeof header?.cwd === 'string' ? header.cwd : undefined
}

/**
 * Live root agent of a dsh session, the one user questions must be addressed to.
 * Supports both dsh 0.2.0–0.2.1 (`agents.roots()`) and dsh 0.2.2+ / 0.3+ (`agents.get()` / `agents.list()`).
 */
function rootAgentOf(ctx: Context, sessionId: string | undefined): { session: unknown; model?: unknown } | undefined {
  const agents = (ctx as unknown as { get(name: string): unknown }).get('agents') as {
    get?(id: string): { session?: { id?: unknown; header?: { origin?: unknown } }; model?: unknown } | undefined
    roots?(): readonly { session: { id: unknown }; model?: unknown }[]
    list?(): readonly { session: { id: unknown; header?: { origin?: unknown } }; model?: unknown }[]
    currentInitiator?(): { session?: { id?: unknown; header?: { origin?: unknown } }; model?: unknown } | undefined
  } | undefined
  if (agents === undefined) return undefined
  if (sessionId !== undefined) {
    if (typeof agents.roots === 'function') {
      return agents.roots().find(agent => agent.session.id === sessionId)
    }
    const found = agents.get?.(sessionId) ?? agents.list?.().find(agent => agent.session.id === sessionId)
    if (found?.session === undefined) return undefined
    if (found.session.header?.origin === 'subagent') return undefined
    return found as { session: unknown; model?: unknown }
  }
  const initiator = agents.currentInitiator?.()
  if (initiator?.session === undefined || initiator.session.header?.origin === 'subagent') return undefined
  return initiator as { session: unknown; model?: unknown }
}

class QoderCloudProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = NO_START_CAPABILITIES
  readonly inheritsParentContext = false

  constructor(
    readonly name: string,
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
    private readonly resolver: TargetResolver,
    private readonly ensureClient: (asker: Asker | undefined, signal: AbortSignal) => Promise<QoderCloudClient | string>,
    private readonly gitToken: () => Promise<string | undefined>,
  ) {}

  async start(request: ResolvedSubagentStartRequest) {
    const cwd = assertUsableCwd('qoder-cloud-agents', 'child cwd', requestCwd(this.ctx, request))
    const questions = this.ctx.get('userQuestions')
    const asker: Asker | undefined = questions === undefined
      ? undefined
      : (items, signal) => questions.ask({ agent: request.parent, signal, questions: items })
    const client = await this.ensureClient(asker, request.signal)
    if (typeof client === 'string') throw new Error(`qoder-cloud-agents: ${client}`)
    const gitToken = this.config.repository === 'auto'
      ? await this.gitToken()
      : undefined
    return startQoderCloudRun({
      cwd,
      prompt: request.prompt,
      label: request.label,
      signal: request.signal,
    }, {
      client,
      resolveTarget: signal => this.resolver.resolve(client, asker, signal),
      repository: this.config.repository,
      gitToken,
      gitTokenEnv: this.config.gitTokenEnv,
      gitUsername: this.config.gitUsername,
      branchPrefix: this.config.branchPrefix,
      toolConfirmation: this.config.toolConfirmation,
      environmentVariables: this.config.environmentVariables,
      archiveOnFinish: this.config.archiveOnFinish,
      timeoutMs: this.config.timeoutMs,
      onError: (error, stopReason) => {
        this.ctx.logger.warn(`qoder-cloud-agents "${this.name}": run failed (${stopReason}): %o`, error)
      },
    })
  }
}

/**
 * Register one Profile-named Qoder Cloud provider and the `/qoder-cloud-agents` command.
 * @param ctx - context carrying the shared subagent service.
 * @param config - endpoint, credentials, agent / environment binding and run policy.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  assertPositiveFinite('qoder-cloud-agents', 'timeoutMs', resolved.timeoutMs)
  if (resolved.timeoutMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`qoder-cloud-agents: timeoutMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  const initialBaseURL = live(resolved.baseURL)
  if (initialBaseURL !== undefined) {
    try {
      new URL(initialBaseURL)
    } catch {
      throw new Error(`qoder-cloud-agents: baseURL is not a valid URL: ${initialBaseURL}`)
    }
  }

  const loaderEntryId = (ctx.fiber as { entry?: { options?: { id?: string } } }).entry?.options?.id
  const entryId = loaderEntryId ?? DEFAULT_ENTRY_ID

  // Track process-local selection overrides (when Settings is absent or fails)
  // while automatically honoring any later external live Settings edits.
  let seenLiveEnv = live(resolved.environmentId)
  let seenLiveAgent = live(resolved.agentId)
  let hasEnvOverride = false
  let envOverride: string | undefined
  let hasAgentOverride = false
  let agentOverride: string | undefined

  const syncExternalSelection = (): void => {
    const curEnv = live(resolved.environmentId)
    if (curEnv !== seenLiveEnv) {
      seenLiveEnv = curEnv
      hasEnvOverride = false
      envOverride = undefined
    }
    const curAgent = live(resolved.agentId)
    if (curAgent !== seenLiveAgent) {
      seenLiveAgent = curAgent
      hasAgentOverride = false
      agentOverride = undefined
    }
  }

  const configured = (): Selection => {
    syncExternalSelection()
    return {
      environmentId: hasEnvOverride ? envOverride : seenLiveEnv,
      agentId: hasAgentOverride ? agentOverride : seenLiveAgent,
    }
  }

  /** Save into this entry's profile layer through Settings (live: volatile fields). */
  const persist = async (selection: Selection): Promise<boolean> => {
    syncExternalSelection()
    if ('environmentId' in selection) {
      hasEnvOverride = true
      envOverride = selection.environmentId
    }
    if ('agentId' in selection) {
      hasAgentOverride = true
      agentOverride = selection.agentId
    }
    const settings = ctx.get('settings')
    if (settings === undefined) return false
    const ops = Object.entries(selection).map(([key, value]) => value === undefined
      ? { op: 'unset' as const, path: [key] }
      : { op: 'set' as const, path: [key], value })
    if (ops.length === 0) return true
    try {
      if (!settings.describe().some(form => form.ns === entryId)) return false
      await settings.mutate(entryId, ops)
      seenLiveEnv = live(resolved.environmentId)
      seenLiveAgent = live(resolved.agentId)
      return true
    } catch (error: unknown) {
      ctx.logger.warn('qoder-cloud-agents: could not save the selection to the profile: %o', error)
      return false
    }
  }

  const resolver = new TargetResolver({
    configured,
    agentName: resolved.agentName,
    model: resolved.model,
    system: resolved.system,
    entryId,
    persist,
  })

  const auth = createAuthController({
    ctx,
    entryId,
    configuredBaseURL: () => live(resolved.baseURL),
    tokenEnv: resolved.tokenEnv,
    configuredInlineToken: () => live(resolved.token),
    gitTokenEnv: resolved.gitTokenEnv,
    headers: resolved.headers,
    configured,
    resolver,
    persistSelection: persist,
  })

  ctx.subagents.registerProvider(
    new QoderCloudProvider(resolved.providerName, ctx, resolved, resolver, auth.ensureClient, auth.resolveGitToken),
  )

  // Cloud mode: the `qoder-cloud-agents` model route the 「云端模式」 preset pins.
  const turnContext = (sessionId: string | undefined): CloudTurnContext => {
    const agent = rootAgentOf(ctx, sessionId)
    const questions = ctx.get('userQuestions')
    return {
      cwd: agent === undefined ? undefined : sessionCwd(ctx, agent.session),
      asker: agent === undefined || questions === undefined
        ? undefined
        : (items, signal) => questions.ask({ agent: agent as never, signal, questions: items }),
    }
  }

  // Keep the blank session's model selection synchronized when the user toggles
  // the 「云端模式」 switch on or off before the first turn starts. Note: dsh 0.3
  // emits `agent-preset/selected` from inside `Session.append`'s observer pass
  // while `appending === true`, so reentrant appends defer one microtask.
  ;(ctx as unknown as {
    on(event: string, listener: (sessionId: unknown, agentPreset: unknown) => void): void
  }).on('agent-preset/selected', (sessionId, agentPreset) => {
    if (typeof sessionId !== 'string' || typeof agentPreset !== 'string') return
    const syncPresetModel = (): void => {
      const agent = rootAgentOf(ctx, sessionId)
      if (agent === undefined) return
      const effectivePreset = (ctx as unknown as {
        get(name: string): { presetForSession?(session: unknown): string | null } | undefined
      }).get('agentPresets')?.presetForSession?.(agent.session) ?? agentPreset
      if (effectivePreset === CLOUD_PRESET_ID) {
        pinCloudModel(agent)
        return
      }
      const model = agent.model as {
        current?(): { provider?: string; model?: string } | undefined
        select?(selection: { provider: string; model: string; reasoningEffort?: unknown }): void
      } | undefined
      if (typeof model?.select !== 'function' || model.current?.()?.provider !== CLOUD_PROVIDER) return
      const defaults = (ctx as unknown as {
        get(name: string): { currentSelection?(): { provider?: string; model?: string; reasoningEffort?: unknown } } | undefined
      }).get('agentDefaultModel')?.currentSelection?.()
      if (
        typeof defaults?.provider === 'string' && defaults.provider.length > 0 && defaults.provider !== CLOUD_PROVIDER
        && typeof defaults.model === 'string' && defaults.model.length > 0
      ) {
        model.select({
          provider: defaults.provider,
          model: defaults.model,
          ...(defaults.reasoningEffort === undefined ? {} : { reasoningEffort: defaults.reasoningEffort }),
        })
      }
    }
    try {
      syncPresetModel()
    } catch (error: unknown) {
      if (error instanceof Error && /reenter/i.test(error.message)) {
        queueMicrotask(() => {
          try { syncPresetModel() } catch { /* session disposed before microtask */ }
        })
        return
      }
      throw error
    }
  })
  ctx.inject(['llm'], (scope) => {
    const adapter = new QoderCloudAdapter({
      client: (asker, signal) => auth.ensureClient(asker, signal ?? new AbortController().signal),
      resolver,
      turnContext,
      repository: resolved.repository,
      gitToken: auth.resolveGitToken,
      gitTokenEnv: resolved.gitTokenEnv,
      gitUsername: resolved.gitUsername,
      branchPrefix: resolved.branchPrefix,
      toolConfirmation: resolved.toolConfirmation,
      environmentVariables: resolved.environmentVariables,
    })
    const offAuthChange = auth.onAuthChange(() => adapter.clearSessionCache())
    scope.effect(() => offAuthChange)
    scope.llm.registerAdapter([CLOUD_PROVIDER], adapter)
  })

  ctx.inject(['connection'], (scope) => {
    const conn = (scope as unknown as {
      connection: {
        fetch: {
          register(route: {
            path: string
            methods: readonly ('GET' | 'HEAD' | 'POST')[]
            requestBody: 'buffered' | 'streaming'
            fetch: (req: Request) => Promise<Response>
          }): () => Promise<void>
        }
      }
    }).connection
    conn.fetch.register({
      path: AUTH_API_PATH,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: auth.handleHttpRequest,
    })
  })

  ctx.inject(['commands'], (scope) => {
    scope.commands.register(qoderCloudCommand({
      configured,
      baseURL: auth.baseURL,
      client: auth.client,
      resolver,
      persist,
      managedAgentName: resolved.agentName,
      configureAuth: auth.configureAuth,
      clearAuth: auth.clearAuth,
    }))
  })
}
