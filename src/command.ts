/**
 * `/qoder-cloud-agents` — inspect and change Qoder Cloud credentials,
 * environment, and agent from an interactive dsh UI without restarting dsh.
 *
 *   /qoder-cloud-agents                         show current gateway, auth, environment and agent
 *   /qoder-cloud-agents login [intl|cn]         open Qoder Integrations page to create a PAT
 *   /qoder-cloud-agents auth <pt-…> [gateway]   verify and save a Qoder PAT live (no restart)
 *   /qoder-cloud-agents logout                  clear the stored Qoder PAT
 *   /qoder-cloud-agents env [<id|name>]         list or select an environment
 *   /qoder-cloud-agents agent [<id|name|new>]   list or select an agent
 *   /qoder-cloud-agents reset                   forget saved environment and agent
 *
 * @module dsh-qoder-cloud-agents/command
 */

import { spawn } from 'node:child_process'
import type { CommandDefinition } from '@deepseek-ai/dsh-commands'
import {
  CN_BASE_URL,
  CN_PAT_URL,
  INTL_BASE_URL,
  INTL_PAT_URL,
  patConsoleUrl,
  type ClearAuthResult,
  type ConfigureAuthParams,
  type ConfigureAuthResult,
} from './auth.ts'
import type { QoderCloudClient } from './client.ts'
import {
  describeEnvironment,
  formatAgentModel,
  matchByIdOrName,
  type Selection,
  type TargetResolver,
} from './target.ts'

export const COMMAND_NAME = 'qoder-cloud-agents'

type CommandResult = Awaited<ReturnType<CommandDefinition['handler']>>

export interface CommandDeps {
  readonly configured: () => Selection
  readonly baseURL: string | (() => string)
  /** Authenticated client, or an error message when no PAT resolves. */
  readonly client: () => Promise<QoderCloudClient | string>
  readonly resolver: TargetResolver
  /** Save (or with `undefined` values, clear) fields; false when not saved. */
  readonly persist: (selection: Selection) => Promise<boolean>
  readonly managedAgentName: string
  readonly configureAuth?: (params: ConfigureAuthParams, signal?: AbortSignal) => Promise<ConfigureAuthResult>
  readonly clearAuth?: () => Promise<ClearAuthResult>
  /** Best-effort system browser launcher for `/qoder-cloud-agents login` (injectable for tests). */
  readonly openBrowser?: (url: string) => Promise<boolean>
}

const USAGE = [
  'Usage:',
  '  /qoder-cloud-agents                         show the current environment and agent',
  '  /qoder-cloud-agents login [intl|cn]         open Qoder page to generate a Personal Access Token',
  '  /qoder-cloud-agents auth <pt-…> [intl|cn]   verify and save a Qoder PAT (no restart needed)',
  '  /qoder-cloud-agents logout                  clear the stored Qoder PAT',
  '  /qoder-cloud-agents env                     list environments',
  '  /qoder-cloud-agents env <id|name>           use an environment',
  '  /qoder-cloud-agents agent                   list agents',
  '  /qoder-cloud-agents agent <id|name>         use an agent (`new`: the plugin-managed agent)',
  '  /qoder-cloud-agents reset                   forget both; the next delegation asks again',
].join('\n')

const saved = (ok: boolean): string => ok
  ? 'Saved to this profile.'
  : 'Applied for this process only: no settings service is available to save it; set it in the profile patch to keep it.'

function currentBaseURL(deps: CommandDeps): string {
  return typeof deps.baseURL === 'function' ? deps.baseURL() : deps.baseURL
}

/** Launch the system browser on the local host when available; never throws. */
export function defaultOpenBrowser(url: string): Promise<boolean> {
  if (process.env.VITEST !== undefined || process.env.CI === 'true') return Promise.resolve(false)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return Promise.resolve(false)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return Promise.resolve(false)
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return Promise.resolve(false)
  }

  return new Promise<boolean>((resolve) => {
    try {
      const child = process.platform === 'darwin'
        ? spawn('open', [url], { detached: true, stdio: 'ignore' })
        : process.platform === 'win32'
          ? spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true })
          : spawn('xdg-open', [url], { detached: true, stdio: 'ignore' })
      let settled = false
      child.once('error', () => {
        if (!settled) {
          settled = true
          resolve(false)
        }
      })
      child.once('spawn', () => {
        child.unref()
        if (!settled) {
          settled = true
          resolve(true)
        }
      })
    } catch {
      resolve(false)
    }
  })
}

/**
 * Build the command definition.
 * @param deps - configuration readers, client factory, resolver and persistence.
 */
export function qoderCloudCommand(deps: CommandDeps): CommandDefinition {
  return {
    name: COMMAND_NAME,
    description: 'Configure Qoder PAT or change the Qoder Cloud environment and agent',
    input: { hint: '[login|auth <pt-…>|logout|env|agent [<id|name>]|reset]' },
    handler: async ({ rawInput, signal }): Promise<CommandResult> => {
      const [sub = 'status', ...rest] = rawInput.trim().split(/\s+/).filter(Boolean)
      const argument = rest.join(' ')
      try {
        switch (sub) {
          case 'status':
            return await status(deps, signal)
          case 'login':
            return await login(deps, argument)
          case 'auth':
          case 'token':
            return await auth(deps, rest, signal)
          case 'logout':
            return await logout(deps)
          case 'env':
          case 'environment':
            return argument === '' ? await listEnvironments(deps, signal) : await useEnvironment(deps, argument, signal)
          case 'agent':
            return argument === '' ? await listAgents(deps, signal) : await useAgent(deps, argument, signal)
          case 'reset': {
            deps.resolver.forget()
            const ok = await deps.persist({ environmentId: undefined, agentId: undefined })
            return { kind: 'success', text: `Cleared the saved environment and agent; the next delegation will choose again.\n${saved(ok)}` }
          }
          case 'help':
            return { kind: 'success', text: USAGE }
          default:
            return { kind: 'error', text: `Unknown subcommand "${sub}".\n${USAGE}` }
        }
      } catch (error: unknown) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

async function login(deps: CommandDeps, regionArg: string): Promise<CommandResult> {
  const norm = regionArg.trim().toLowerCase()
  if (norm !== '' && norm !== 'intl' && norm !== 'cn') {
    return { kind: 'error', text: `Unknown region "${regionArg}". Use \`/qoder-cloud-agents login\` (or \`intl\` / \`cn\`).` }
  }
  const targetUrl = norm === 'cn'
    ? CN_PAT_URL
    : norm === 'intl'
      ? INTL_PAT_URL
      : patConsoleUrl(currentBaseURL(deps))
  const open = deps.openBrowser ?? defaultOpenBrowser
  const opened = await open(targetUrl)
  const lines = [
    opened
      ? `Opened Qoder Personal Access Token page in your browser: ${targetUrl}`
      : `Open Qoder Personal Access Token page in your browser: ${targetUrl}`,
    `  • International: ${INTL_PAT_URL}`,
    `  • China (中国站): ${CN_PAT_URL}`,
    '',
    'Next step (takes effect immediately with no restart):',
    '  • Click the 🔑 button next to the 「云端模式」 switch and paste your `pt-…` token, OR',
    '  • Run `/qoder-cloud-agents auth pt-<your-token>` right here.',
  ]
  return { kind: 'success', text: lines.join('\n') }
}

async function auth(deps: CommandDeps, args: readonly string[], signal: AbortSignal): Promise<CommandResult> {
  if (deps.configureAuth === undefined) {
    return { kind: 'error', text: 'Runtime credential configuration is unavailable in this environment.' }
  }
  if (args.length === 0) {
    return {
      kind: 'error',
      text: [
        'Missing Qoder Personal Access Token.',
        `1. Generate one at ${patConsoleUrl(currentBaseURL(deps))} (or run \`/qoder-cloud-agents login\`).`,
        '2. Save it with `/qoder-cloud-agents auth pt-<your-token>` (optional second argument: `intl`, `cn`, or a custom `https://…` gateway).',
      ].join('\n'),
    }
  }
  const [rawToken = '', regionOrUrl] = args
  let explicitBaseURL: string | undefined
  let autoDetectRegion = true
  if (regionOrUrl !== undefined && regionOrUrl.trim().length > 0) {
    const lower = regionOrUrl.trim().toLowerCase()
    if (lower === 'cn') {
      explicitBaseURL = CN_BASE_URL
      autoDetectRegion = false
    } else if (lower === 'intl') {
      explicitBaseURL = INTL_BASE_URL
      autoDetectRegion = false
    } else {
      explicitBaseURL = regionOrUrl.trim()
      autoDetectRegion = false
    }
  }

  const res = await deps.configureAuth({
    token: rawToken,
    baseURL: explicitBaseURL,
    autoDetectRegion,
  }, signal)
  const regionLabel = res.region === 'cn'
    ? 'China (qoder.com.cn)'
    : res.region === 'intl'
      ? 'International (qoder.com)'
      : res.baseURL
  const persistNote = res.persisted
    ? 'Saved to DeepSeek Harness credentials — active immediately, no restart required.'
    : 'Warning: active for this process only — credentials or gateway could not be durably saved across restarts.'
  return {
    kind: 'success',
    text: [
      `Connected to Qoder Cloud (${regionLabel}).`,
      `Gateway: ${res.baseURL}`,
      `Active environments: ${res.environmentCount}`,
      persistNote,
    ].join('\n'),
  }
}

async function logout(deps: CommandDeps): Promise<CommandResult> {
  if (deps.clearAuth === undefined) {
    return { kind: 'error', text: 'Runtime credential clearing is unavailable in this environment.' }
  }
  const res = await deps.clearAuth()
  return {
    kind: 'success',
    text: res.configured
      ? `Cleared stored credential, though ${res.tokenEnv} is still supplied by the launch environment (.env / process env).`
      : 'Cleared Qoder PAT from this session and DeepSeek Harness credentials.',
  }
}

async function clientOrError(deps: CommandDeps): Promise<QoderCloudClient> {
  const client = await deps.client()
  if (typeof client === 'string') throw new Error(client)
  return client
}

async function status(deps: CommandDeps, signal: AbortSignal): Promise<CommandResult> {
  const { environmentId, agentId } = deps.configured()
  const lines = [`Gateway: ${currentBaseURL(deps)}`]
  const client = await deps.client()
  if (typeof client === 'string') {
    lines.push(`Token: ${client}`)
  } else {
    lines.push('Token: configured')
    const [envs, agents] = await Promise.all([client.listEnvironments(signal), client.listAgents(signal)])
    const env = envs.data.find(item => item.id === environmentId)
    const agent = agents.data.find(item => item.id === agentId)
    lines.push(environmentId === undefined
      ? 'Environment: not chosen (the next delegation asks, or uses the only environment)'
      : `Environment: ${env === undefined ? `${environmentId} (not found on the platform)` : `${env.name} (${env.id}) — ${describeEnvironment(env)}`}`)
    lines.push(agentId === undefined
      ? `Agent: not chosen (the next delegation uses "${deps.managedAgentName}" or asks)`
      : `Agent: ${agent === undefined ? `${agentId} (not found on the platform)` : `${agent.name} (${agent.id})`}`)
  }
  lines.push('', USAGE)
  return { kind: 'success', text: lines.join('\n') }
}

async function listEnvironments(deps: CommandDeps, signal: AbortSignal): Promise<CommandResult> {
  const client = await clientOrError(deps)
  const current = deps.configured().environmentId
  const envs = (await client.listEnvironments(signal)).data.filter(env => !env.archived_at)
  if (envs.length === 0) return { kind: 'success', text: 'No environments yet; the next delegation creates "dsh-default".' }
  const rows = envs.map(env => `${env.id === current ? '*' : ' '} ${env.id}  ${env.name}  (${describeEnvironment(env)})`)
  return { kind: 'success', text: ['Environments (* = current):', ...rows, '', 'Use one with /qoder-cloud-agents env <id>'].join('\n') }
}

async function useEnvironment(deps: CommandDeps, text: string, signal: AbortSignal): Promise<CommandResult> {
  const client = await clientOrError(deps)
  const envs = (await client.listEnvironments(signal)).data.filter(env => !env.archived_at)
  const match = matchByIdOrName(envs, text, 'environment')
  if (typeof match === 'string') return { kind: 'error', text: match }
  deps.resolver.remember({ environmentId: match.id })
  const ok = await deps.persist({ environmentId: match.id })
  const warning = match.config?.type === 'self_hosted'
    ? '\nNote: this is a self-hosted environment; delegations wait until one of its workers is online.'
    : ''
  return { kind: 'success', text: `Environment set to ${match.name} (${match.id}).${warning}\n${saved(ok)}` }
}

async function listAgents(deps: CommandDeps, signal: AbortSignal): Promise<CommandResult> {
  const client = await clientOrError(deps)
  const current = deps.configured().agentId
  const agents = (await client.listAgents(signal)).data.filter(agent => !agent.archived_at)
  const rows = agents.map((agent) => {
    const modelText = formatAgentModel(agent.model)
    return `${agent.id === current ? '*' : ' '} ${agent.id}  ${agent.name}${modelText === undefined ? '' : `  (model ${modelText})`}`
  })
  return {
    kind: 'success',
    text: ['Agents (* = current):', ...rows, '', `Use one with /qoder-cloud-agents agent <id>, or /qoder-cloud-agents agent new for "${deps.managedAgentName}"`].join('\n'),
  }
}

async function useAgent(deps: CommandDeps, text: string, signal: AbortSignal): Promise<CommandResult> {
  const client = await clientOrError(deps)
  let agent
  if (text === 'new') {
    agent = await deps.resolver.createManagedAgent(client, signal)
  } else {
    const agents = (await client.listAgents(signal)).data.filter(item => !item.archived_at)
    const match = matchByIdOrName(agents, text, 'agent')
    if (typeof match === 'string') return { kind: 'error', text: match }
    agent = match
  }
  deps.resolver.remember({ agentId: agent.id })
  const ok = await deps.persist({ agentId: agent.id })
  return { kind: 'success', text: `Agent set to ${agent.name} (${agent.id}).\n${saved(ok)}` }
}
