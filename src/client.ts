/**
 * Qoder Cloud Agents Managed API (`https://api.qoder.com/api/v1/cloud`) through
 * the official Qoder Cloud Agents TypeScript SDK's `ManagedClient`: environments,
 * agents, sessions, session events and the session event stream. This module
 * narrows the SDK to the calls the plugin makes and keeps one error shape for
 * the rest of it.
 *
 * @module dsh-qoder-cloud-agents/client
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  APIError,
  ManagedClient,
  type AgentCreateParams,
  type ManagedAgentsEventParamsUnion,
  type SessionCreateParams,
  type SessionNewParamsResourceUnion,
} from 'qoder-cloud-agents-sdk/managed'

/** Default public gateway. */
export const DEFAULT_BASE_URL = 'https://api.qoder.com/api/v1/cloud'

/** Built-in sandbox toolset (Bash, Read, Write, Edit, Glob, Grep, WebFetch, …). */
export const AGENT_TOOLSET = 'agent_toolset_20260401'

/** `{type, message}` from the platform error envelope, with the HTTP status and request id. */
export class QoderCloudError extends Error {
  constructor(
    readonly status: number,
    readonly errorType: string,
    message: string,
    readonly requestId?: string,
    options?: ErrorOptions,
  ) {
    super(`Qoder Cloud ${status} ${errorType}: ${message}${requestId === undefined ? '' : ` (request_id ${requestId})`}`, options)
    this.name = 'QoderCloudError'
  }
}

export interface CursorPage<T> {
  readonly data: T[]
  readonly has_more?: boolean
}

export interface EnvironmentView {
  readonly id: string
  readonly name: string
  readonly archived_at?: string | null
  /** `{type: 'cloud' | 'self_hosted', networking?, packages?, setup_script?}`. */
  readonly config?: { readonly type?: string } | null
}

export interface AgentView {
  readonly id: string
  readonly name: string
  /** A model id string or `{id, effort?, speed?}`. */
  readonly model?: unknown
  readonly version?: number
  readonly archived_at?: string | null
}

export interface ModelView {
  readonly id: string
  readonly display_name?: string | null
  readonly is_enabled?: boolean | null
  readonly is_default?: boolean | null
}

export interface SessionView {
  readonly id: string
  readonly status: 'idle' | 'running' | 'rescheduling' | 'terminated' | string
  readonly title?: string | null
}

/** One public session event; only the fields this plugin reads are typed. */
export interface SessionEvent {
  readonly id: string
  readonly type: string
  readonly content?: unknown
  readonly stop_reason?: { readonly type?: string; readonly event_ids?: readonly string[] } | null
  readonly error?: { readonly type?: string; readonly message?: string; readonly retry_status?: { readonly type?: string } } | null
  readonly name?: string
  readonly file_id?: string
  readonly original_filename?: string
  readonly size?: number
  readonly [key: string]: unknown
}

/** `github_repository` carries the token as `authorization_token`; `git_repository` puts the account in the URL and the token in `password`. */
export type SessionResource = SessionNewParamsResourceUnion
export type CreateSessionRequest = SessionCreateParams
export type CreateAgentRequest = AgentCreateParams

export interface QoderCloudClientOptions {
  baseURL: string
  token: string
  headers?: Record<string, string>
  /** Injected for tests. */
  fetch?: typeof fetch
  /** Retries for 408 / 429 / 5xx and connection errors on GETs and idempotency-keyed POSTs. */
  maxRetries?: number
  /** Watchdog interval (ms) for REST event reconciliation when SSE is silent (default 2500 ms). */
  streamReconcileIntervalMs?: number
}

export interface FollowSessionEventsOptions {
  readonly reconcileIntervalMs?: number
  readonly maxFailures?: number
}

const DEFAULT_RECONCILE_INTERVAL_MS = 2_500
const DEFAULT_MAX_STREAM_FAILURES = 6

export class QoderCloudClient {
  readonly baseURL: string
  readonly authFingerprint: string
  private readonly sdk: ManagedClient
  private readonly streamReconcileIntervalMs: number

  constructor(options: QoderCloudClientOptions) {
    const normalizedBaseURL = options.baseURL.replace(/\/+$/, '')
    this.baseURL = normalizedBaseURL
    this.authFingerprint = createHash('sha256')
      .update(`${normalizedBaseURL}\0${options.token}`)
      .digest('hex')
      .slice(0, 16)
    this.streamReconcileIntervalMs = options.streamReconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS
    this.sdk = new ManagedClient({
      pat: options.token,
      baseURL: normalizedBaseURL,
      maxRetries: options.maxRetries ?? 3,
      ...options.headers === undefined ? {} : { defaultHeaders: options.headers },
      ...options.fetch === undefined ? {} : { fetch: options.fetch },
    })
  }

  listEnvironments(signal?: AbortSignal): Promise<CursorPage<EnvironmentView>> {
    return this.call(signal, async () => ({ data: await collect(this.sdk.environments.list({ limit: 100 }, { signal: signal ?? null })) }))
  }

  createEnvironment(name: string, signal?: AbortSignal): Promise<EnvironmentView> {
    return this.call(signal, () => this.sdk.environments.create({
      name,
      config: { type: 'cloud', networking: { type: 'unrestricted' } },
      metadata: { source: 'dsh' },
    }, post(signal)))
  }

  listAgents(signal?: AbortSignal): Promise<CursorPage<AgentView>> {
    return this.call(signal, async () => ({ data: await collect(this.sdk.agents.list({ limit: 100 }, { signal: signal ?? null })) }))
  }

  listModels(signal?: AbortSignal): Promise<CursorPage<ModelView>> {
    return this.call(signal, async () => ({ data: await collect(this.sdk.models.list({ limit: 100 }, { signal: signal ?? null })) }))
  }

  createAgent(body: CreateAgentRequest, signal?: AbortSignal): Promise<AgentView> {
    return this.call(signal, () => this.sdk.agents.create({
      ...body,
      metadata: { ...body.metadata, source: 'dsh' },
    }, post(signal)))
  }

  createSession(body: CreateSessionRequest, signal?: AbortSignal): Promise<SessionView> {
    return this.call(signal, () => this.sdk.sessions.create({
      ...body,
      metadata: { ...body.metadata, source: 'dsh' },
    }, post(signal)))
  }

  getSession(id: string, signal?: AbortSignal): Promise<SessionView> {
    return this.call(signal, () => this.sdk.sessions.retrieve(id, {}, { signal: signal ?? null }))
  }

  listSessionEvents(sessionId: string, signal?: AbortSignal, afterId?: string): Promise<CursorPage<SessionEvent>> {
    return this.call(signal, async () => ({
      data: await collect(this.sdk.sessions.events.list(
        sessionId,
        { limit: 100, ...(afterId ? { after_id: afterId } : {}) },
        { signal: signal ?? null },
      )) as unknown as SessionEvent[],
    }))
  }

  sendEvents(id: string, events: readonly Record<string, unknown>[], signal?: AbortSignal): Promise<{ data: SessionEvent[] }> {
    return this.call(signal, async () => {
      const sent = await this.sdk.sessions.events.send(id, { events: events as unknown as ManagedAgentsEventParamsUnion[] }, post(signal))
      return { data: (sent.data ?? []) as unknown as SessionEvent[] }
    })
  }

  cancelSession(id: string, signal?: AbortSignal): Promise<unknown> {
    return this.call(signal, () => this.sdk.sessions.cancel(id, {}, post(signal)))
  }

  archiveSession(id: string, signal?: AbortSignal): Promise<unknown> {
    return this.call(signal, () => this.sdk.sessions.archive(id, {}, post(signal)))
  }

  /**
   * Open the session event stream once. Without `lastEventId` the server
   * replays the whole history first; with it, delivery resumes strictly after
   * that event. The stream never ends on idle: the caller stops reading.
   * Reconnecting stays with the caller, which also re-checks the session.
   * @param id - session id.
   * @param lastEventId - resume point (`Last-Event-ID`).
   * @param signal - aborts the underlying request.
   */
  async *streamEvents(id: string, lastEventId: string | undefined, signal: AbortSignal): AsyncGenerator<SessionEvent> {
    const stream = await this.call(signal, () => this.sdk.sessions.events.streamEvents(
      id,
      lastEventId === undefined ? {} : { last_event_id: lastEventId },
      {
        signal,
        maxRetries: 0,
        headers: {
          'Cache-Control': 'no-cache, no-transform',
          'Accept-Encoding': 'identity',
        },
      },
    ))
    try {
      for await (const event of stream) {
        const view = event as unknown as SessionEvent
        yield { ...view, id: view.id ?? stream.lastEventID }
      }
    } catch (error: unknown) {
      throw failure(error, signal)
    } finally {
      await stream.close()
    }
  }

  /**
   * Dual-channel session event follower: streams real-time SSE events via
   * {@link streamEvents} while reconciling committed events via REST
   * {@link listSessionEvents} whenever SSE stays silent (e.g. fast turns whose
   * `session.status_idle` frame was buffered or missed across proxy layers) or
   * disconnects early. Events are deduplicated by `event.id`.
   */
  async *followSessionEvents(
    id: string,
    initialLastEventId: string | undefined,
    signal: AbortSignal,
    options?: FollowSessionEventsOptions,
  ): AsyncGenerator<SessionEvent> {
    signal.throwIfAborted()
    const reconcileIntervalMs = Math.max(25, options?.reconcileIntervalMs ?? this.streamReconcileIntervalMs)
    const maxFailures = Math.max(1, options?.maxFailures ?? DEFAULT_MAX_STREAM_FAILURES)

    const inner = new AbortController()
    let closed = false
    let finished = false
    let finishedError: unknown
    let consumerWaiting = false
    let lastProgressAt = Date.now()

    const queue: SessionEvent[] = []
    let wake: (() => void) | undefined
    const notify = (): void => {
      const fn = wake
      wake = undefined
      fn?.()
    }

    const onCallerAbort = (): void => {
      if (!inner.signal.aborted) inner.abort(signal.reason)
      notify()
    }
    signal.addEventListener('abort', onCallerAbort, { once: true })

    const seen = new Set<string>()
    if (typeof initialLastEventId === 'string' && initialLastEventId.length > 0) {
      seen.add(initialLastEventId)
    }
    let sseCursor = initialLastEventId
    let restCursor = initialLastEventId

    const pushEvent = (event: SessionEvent, advanceRestCursor: boolean): boolean => {
      if (closed) return false
      const evId = typeof event.id === 'string' && event.id.length > 0 ? event.id : undefined
      if (evId !== undefined) {
        if (seen.has(evId)) {
          if (advanceRestCursor) restCursor = evId
          return false
        }
        seen.add(evId)
        sseCursor = evId
        if (advanceRestCursor) restCursor = evId
      }
      lastProgressAt = Date.now()
      queue.push(event)
      notify()
      return true
    }

    let reconcileInFlight: Promise<number> | undefined
    let emptyPolls = 0
    const reconcileFromRest = (): Promise<number> => {
      if (closed || inner.signal.aborted) return Promise.resolve(0)
      if (reconcileInFlight !== undefined) return reconcileInFlight
      const task = (async (): Promise<number> => {
        const page = await this.listSessionEvents(id, inner.signal, restCursor)
        let items = page.data
        if (restCursor !== undefined) {
          const idx = items.findIndex(e => e.id === restCursor)
          if (idx >= 0) items = items.slice(idx + 1)
        }
        let added = 0
        for (const item of items) {
          if (pushEvent(item, true)) added++
        }
        if (added > 0) {
          emptyPolls = 0
        } else if (++emptyPolls >= 2) {
          const sess = await this.getSession(id, inner.signal).catch(() => undefined)
          if (sess?.status === 'terminated') {
            if (pushEvent({ id: `reconciled_terminated_${id}`, type: 'session.status_terminated' }, false)) {
              added++
            }
          }
        }
        return added
      })().finally(() => {
        reconcileInFlight = undefined
      })
      reconcileInFlight = task
      return task
    }

    const sseTask = (async (): Promise<void> => {
      let failures = 0
      let emptyEofs = 0
      while (!closed && !inner.signal.aborted) {
        let emitted = 0
        try {
          for await (const event of this.streamEvents(id, sseCursor, inner.signal)) {
            failures = 0
            emptyEofs = 0
            if (pushEvent(event, false)) emitted++
          }
          if (closed || inner.signal.aborted) return
          const added = await reconcileFromRest().catch(() => 0)
          if (emitted > 0 || added > 0) {
            emptyEofs = 0
          } else {
            emptyEofs++
          }
          await delay(Math.min(1_000 * 2 ** Math.min(emptyEofs, 4), 10_000), inner.signal)
        } catch (error: unknown) {
          if (closed || inner.signal.aborted) return
          const added = await reconcileFromRest().catch(() => 0)
          if (added > 0) {
            failures = 0
            emptyEofs = 0
          } else if (++failures >= maxFailures) {
            finishedError = failure(error, signal)
            finished = true
            notify()
            return
          }
          await delay(Math.min(1_000 * 2 ** failures, 15_000), inner.signal).catch(() => {})
        }
      }
    })()

    const watchdogTask = (async (): Promise<void> => {
      const tickMs = Math.max(20, Math.min(reconcileIntervalMs, 250))
      while (!closed && !inner.signal.aborted && !finished) {
        try {
          await delay(tickMs, inner.signal)
        } catch {
          return
        }
        if (closed || inner.signal.aborted || finished) return
        if (!consumerWaiting) continue
        if (Date.now() - lastProgressAt < reconcileIntervalMs) continue
        lastProgressAt = Date.now()
        await reconcileFromRest().catch(() => {})
      }
    })()

    try {
      for (;;) {
        while (queue.length > 0) {
          consumerWaiting = false
          const next = queue.shift()!
          yield next
        }
        if (signal.aborted) throw failure(signal.reason ?? new Error('Aborted'), signal)
        if (finished) {
          if (finishedError !== undefined) throw finishedError
          return
        }
        consumerWaiting = true
        lastProgressAt = Date.now()
        await new Promise<void>((resolve) => {
          wake = resolve
          if (queue.length > 0 || finished || signal.aborted) {
            wake = undefined
            resolve()
          }
        })
        consumerWaiting = false
      }
    } finally {
      closed = true
      consumerWaiting = false
      signal.removeEventListener('abort', onCallerAbort)
      if (!inner.signal.aborted) inner.abort()
      notify()
      await Promise.allSettled([sseTask, watchdogTask])
    }
  }

  /** Run one SDK call; caller aborts surface as the signal's reason, API errors as {@link QoderCloudError}. */
  private async call<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted()
    try {
      return await run()
    } catch (error: unknown) {
      throw failure(error, signal)
    }
  }
}

/** One idempotency key per logical POST, reused across the SDK's retries, so a retried POST that did land is not applied twice. */
function post(signal: AbortSignal | undefined): { signal: AbortSignal | null; idempotencyKey: string } {
  return { signal: signal ?? null, idempotencyKey: randomUUID() }
}

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = []
  for await (const item of items) all.push(item)
  return all
}

function failure(error: unknown, signal: AbortSignal | undefined): unknown {
  if (signal?.aborted) return signal.reason
  if (!(error instanceof APIError) || error.status === undefined) return error
  return new QoderCloudError(error.status, error.type ?? 'api_error', error.message, error.request_id ?? undefined, { cause: error })
}

/** Abortable sleep. */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
