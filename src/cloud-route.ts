/**
 * Child plugin of the 「云端模式」 agent preset: pins every model request of
 * the preset's agent to the `qoder-cloud-agents` route. Registered with `prepend` so
 * it stays the outermost `agent/request` listener and a manual model pick
 * cannot route a cloud-mode session back to a local model.
 *
 * It also pins the `{{provider}}` / `{{model}}` prompt variables of the
 * agent's system prompt to the route. They otherwise follow the session's
 * selected model, which is still the pre-toggle model on the first turn and the
 * cloud route afterwards, so the persona line ("powered by the {{model}} model")
 * changed between turns and the trace logged a spurious 「系统提示词已更新」.
 *
 * @module dsh-qoder-cloud-agents/cloud-route
 */

import type { Context } from '@deepseek-ai/cordis'
import type { LlmCallConfig } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent'
import type { PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import { CLOUD_MODEL, CLOUD_PROVIDER } from './cloud-constants.ts'

export const name = 'qoder-cloud-agents-route'

interface MutableAgentModel {
  current?(): {
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: LlmCallConfig['reasoningEffort']
  } | undefined
  select?(selection: {
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: LlmCallConfig['reasoningEffort']
  }): void
}

/**
 * Pin an agent's durable model selection to the Qoder Cloud route (omitting any
 * local reasoning effort) before `dsh-agent-loop` 0.2.2+ / 0.3+ freezes step
 * selection in `preStep()`. No-ops on older dsh versions without `agent.model`.
 */
export function pinCloudModel(agent: unknown): void {
  const model = (agent as { readonly model?: MutableAgentModel } | undefined)?.model
  if (typeof model?.select !== 'function') return
  const select = () => model.select!({ provider: CLOUD_PROVIDER, model: CLOUD_MODEL })
  try {
    select()
  } catch (error: unknown) {
    if (error instanceof Error && /reenter/i.test(error.message)) {
      queueMicrotask(() => {
        try { select() } catch { /* session disposed before microtask */ }
      })
      return
    }
    throw error
  }
}

/**
 * Route the preset's agent to Qoder Cloud.
 * @param ctx - the preset's agent-scoped context.
 */
export function apply(ctx: Context): void {
  const scoped = ctx as unknown as {
    on(event: string, listener: (payload: { agent?: unknown; status?: string }) => void): void
  }
  scoped.on('agent/created', ({ agent }) => { pinCloudModel(agent) })
  scoped.on('agent/inbox/inserted', ({ agent }) => { pinCloudModel(agent) })
  scoped.on('agent/status', ({ agent, status }) => {
    if (status === 'running') pinCloudModel(agent)
  })
  scoped.on('agent/turn-stopping', ({ agent }) => { pinCloudModel(agent) })

  ctx.on('agent/request', async (payload, next): Promise<LlmCallConfig> => {
    // The cloud route has no reasoning levels or output cap of its own.
    const { reasoningEffort: _effort, maxTokens: _maxTokens, ...rest } = await next()
    // dsh 0.2.2+ / 0.3+ fixes provider/model/reasoningEffort during pre-step from
    // `agent.model.current()` (pinned above) and throws if `agent/request` alters it.
    const fixed = (payload as { readonly agent?: { readonly model?: MutableAgentModel } } | undefined)
      ?.agent?.model?.current?.()
    if (
      fixed !== undefined
      && (fixed.provider !== CLOUD_PROVIDER || fixed.model !== CLOUD_MODEL || fixed.reasoningEffort !== undefined)
    ) {
      return {
        ...rest,
        provider: fixed.provider,
        model: fixed.model,
        ...(fixed.reasoningEffort === undefined ? {} : { reasoningEffort: fixed.reasoningEffort }),
      }
    }
    return { ...rest, provider: CLOUD_PROVIDER, model: CLOUD_MODEL }
  }, { prepend: true })

  // The assembly waterfall's result is what gets rendered, so overriding the
  // variables here wins over every registered provider on every turn.
  ctx.on('system-prompt/assemble', async (_assembly, _context, next): Promise<PromptAssembly> => {
    const assembly = await next()
    return { ...assembly, variables: { ...assembly.variables, provider: CLOUD_PROVIDER, model: CLOUD_MODEL } }
  }, { prepend: true })
}
