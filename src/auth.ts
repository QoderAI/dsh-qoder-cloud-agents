/**
 * Zero-restart Qoder Personal Access Token (PAT) setup, online region
 * auto-detection (International `qoder.com` vs China `qoder.com.cn`), profile
 * credential persistence (`ctx.credentials`), interactive `userQuestions`
 * fallback, and Host HTTP endpoint (`/api/qoder-cloud-agents/auth`).
 *
 * @module dsh-qoder-cloud-agents/auth
 */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import { DEFAULT_BASE_URL, QoderCloudClient, QoderCloudError } from './client.ts'
import type { Asker, Selection, TargetResolver } from './target.ts'

export const INTL_BASE_URL = 'https://api.qoder.com/api/v1/cloud'
export const CN_BASE_URL = 'https://api.qoder.com.cn/api/v1/cloud'
export const INTL_PAT_URL = 'https://qoder.com/account/integrations'
export const CN_PAT_URL = 'https://qoder.com.cn/account/integrations'
export const AUTH_API_PATH = '/api/qoder-cloud-agents/auth'
export const PAT_QUESTION_ID = 'qoder-cloud-agents-pat'

const FALLBACK_TOKEN_ENVS = ['QODER_PERSONAL_ACCESS_TOKEN', 'QODER_ACCESS_TOKEN'] as const
const PAT_SHAPE_RE = /^pt-[A-Za-z0-9._~+/=-]{12,}$/
const UNANSWERABLE = new Set(['NO_PROVIDER', 'DELEGATED_CALLER', 'CALLER_NOT_LIVE'])
const CANCEL_PAT_OPTION = 'Cancel for now (I need to create a token first)'

export type QoderRegion = 'intl' | 'cn' | 'custom'

export interface AuthStatusView {
  readonly ok: true
  readonly configured: boolean
  readonly gitTokenConfigured: boolean
  readonly baseURL: string
  readonly region: QoderRegion
  readonly tokenEnv: string
  readonly gitTokenEnv: string
  readonly patConsoleURL: string
  readonly patUrls: {
    readonly intl: string
    readonly cn: string
  }
}

export interface ConfigureAuthParams {
  readonly token: string
  readonly gitToken?: string | undefined
  readonly baseURL?: string | undefined
  readonly autoDetectRegion?: boolean | undefined
}

export interface ConfigureAuthResult extends AuthStatusView {
  readonly configured: true
  readonly persisted: boolean
  readonly gitTokenPersisted: boolean
  readonly environmentCount: number
}

export interface ClearAuthResult extends AuthStatusView {
  readonly clearedCredentials: boolean
}

export interface AuthControllerDeps {
  readonly ctx: Context
  readonly entryId: string
  readonly configuredBaseURL: () => string | undefined
  readonly tokenEnv: string
  readonly configuredInlineToken: () => string | undefined
  readonly gitTokenEnv: string
  readonly headers: Record<string, string>
  readonly configured: () => Selection
  readonly resolver: TargetResolver
  readonly persistSelection: (selection: Selection) => Promise<boolean>
}

export interface AuthController {
  readonly baseURL: () => string
  readonly resolveToken: () => Promise<string | undefined>
  readonly resolveGitToken: () => Promise<string | undefined>
  readonly client: () => Promise<QoderCloudClient | string>
  readonly ensureClient: (asker: Asker | undefined, signal: AbortSignal) => Promise<QoderCloudClient | string>
  readonly status: () => Promise<AuthStatusView>
  readonly configureAuth: (params: ConfigureAuthParams, signal?: AbortSignal) => Promise<ConfigureAuthResult>
  readonly clearAuth: (options?: { clearGitToken?: boolean }) => Promise<ClearAuthResult>
  readonly onAuthChange: (listener: () => void) => () => void
  readonly handleHttpRequest: (req: Request) => Promise<Response>
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost'
    || hostname === '127.0.0.1'
    || hostname === '::1'
    || hostname === '[::1]'
    || hostname === '::'
    || hostname === '[::]'
    || hostname === '0.0.0.0'
}

export function regionOfBaseUrl(baseURL: string): QoderRegion {
  const normalized = baseURL.trim().replace(/\/+$/, '')
  if (normalized === CN_BASE_URL) return 'cn'
  if (normalized === INTL_BASE_URL) return 'intl'
  try {
    const host = new URL(normalized).hostname.toLowerCase()
    if (host === 'qoder.com.cn' || host.endsWith('.qoder.com.cn')) return 'cn'
    if (host === 'qoder.com' || host.endsWith('.qoder.com')) return 'intl'
  } catch {
    // Fall through to custom
  }
  return 'custom'
}

export function patConsoleUrl(baseURL?: string): string {
  if (baseURL !== undefined && regionOfBaseUrl(baseURL) === 'cn') return CN_PAT_URL
  return INTL_PAT_URL
}

/**
 * Validate and normalize a Qoder Cloud gateway URL.
 * Remote endpoints must use `https://` so Personal Access Tokens are never
 * transmitted in cleartext; `http://` is permitted only for loopback hosts.
 */
export function validateGatewayBaseUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim().replace(/\/+$/, '')
  let parsed: URL
  try {
    parsed = new URL(cleaned)
  } catch {
    throw new Error(`Invalid gateway URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
    throw new Error('Remote Qoder Cloud gateway must use https:// (http:// is allowed only on localhost)')
  }
  return cleaned
}

export function isPatToken(value: string): boolean {
  return PAT_SHAPE_RE.test(value.trim())
}

/**
 * Extract a Qoder PAT (`pt-...`) from raw user paste input, tolerating
 * surrounding `.env` assignments (`QODER_PAT=pt-...`), `export`, `Bearer`,
 * or quotes while preserving trailing `-` and base64 padding (`=`).
 */
export function extractPatToken(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return ''
  const ptMatch = trimmed.match(/(?:^|[\s'":=])(pt-[A-Za-z0-9._~+/=-]{8,})(?=$|[\s'"])/)
  if (ptMatch?.[1] !== undefined) return ptMatch[1]
  const assignMatch = trimmed.match(/^(?:export\s+)?[A-Z_][A-Z0-9_]*\s*=\s*(?!=)(['"]?)([^\s'"]+)\1$/)
  if (assignMatch?.[2] !== undefined) return assignMatch[2].trim()
  const bearerMatch = trimmed.match(/^Bearer\s+([^\s'"]+)$/i)
  if (bearerMatch?.[1] !== undefined) return bearerMatch[1].trim()
  return trimmed.replace(/^['"]+|['"]+$/g, '').trim()
}

/** Extract an optional git repository token from raw paste input. */
export function extractGitToken(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return ''
  const assignMatch = trimmed.match(/^(?:export\s+)?[A-Z_][A-Z0-9_]*\s*=\s*(?!=)(['"]?)([^\s'"]+)\1$/)
  if (assignMatch?.[2] !== undefined) return assignMatch[2].trim()
  const bearerMatch = trimmed.match(/^Bearer\s+([^\s'"]+)$/i)
  if (bearerMatch?.[1] !== undefined) return bearerMatch[1].trim()
  return trimmed.replace(/^['"]+|['"]+$/g, '').trim()
}

async function resolveStoredCredential(ctx: Context, name: string): Promise<string | undefined> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return undefined
  const hit = (await credentials.resolve(credentialRef(name)))?.value
  return hit !== undefined && hit.length > 0 ? hit : undefined
}

function resolveAmbientSecret(ctx: Context, name: string): string | undefined {
  const hit = launchEnvironmentOf(ctx).get(credentialRef(name))?.value
  return hit !== undefined && hit.length > 0 ? hit : undefined
}

/**
 * Resolve a secret by credential name: the credential seam when mounted, else
 * the launch environment. Resolved per run so rotation applies immediately.
 */
export async function resolveSecret(ctx: Context, name: string): Promise<string | undefined> {
  const stored = await resolveStoredCredential(ctx, name)
  if (stored !== undefined) return stored
  return resolveAmbientSecret(ctx, name)
}

function isAuthFailure(error: unknown): boolean {
  if (error instanceof QoderCloudError && (error.status === 401 || error.status === 403)) return true
  const msg = error instanceof Error ? error.message : String(error ?? '')
  return /\b(?:401|403)\b|unauthorized|invalid pt-token|token is not active|token_invalid|authentication_error|bad token/i.test(msg)
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

export function createAuthController(deps: AuthControllerDeps): AuthController {
  const { ctx, entryId } = deps
  const authChangeListeners = new Set<() => void>()
  const notifyAuthChanged = (): void => {
    for (const listener of authChangeListeners) {
      try { listener() } catch { /* contain listener errors */ }
    }
  }

  const resolveAmbientBaseURL = (): string | undefined => {
    const ambientBase = launchEnvironmentOf(ctx).get(credentialRef('QODER_BASE_URL'))?.value?.trim()
    if (ambientBase === undefined || ambientBase.length === 0) return undefined
    try {
      return validateGatewayBaseUrl(ambientBase)
    } catch {
      return undefined
    }
  }

  const readConfiguredBase = (): string | undefined => {
    const raw = deps.configuredBaseURL()?.trim().replace(/\/+$/, '')
    return raw !== undefined && raw.length > 0 ? raw : undefined
  }

  const readInlineToken = (): string | undefined => {
    const raw = deps.configuredInlineToken()
    return raw !== undefined && raw.length > 0 ? raw : undefined
  }

  let seenLiveBase = readConfiguredBase()
  let hasBaseOverride = false
  let baseOverride: string | undefined
  let persistedBaseURL = seenLiveBase ?? resolveAmbientBaseURL() ?? DEFAULT_BASE_URL

  const syncExternalBase = (): void => {
    const curLive = readConfiguredBase()
    if (curLive !== seenLiveBase) {
      seenLiveBase = curLive
      hasBaseOverride = false
      baseOverride = undefined
      persistedBaseURL = curLive ?? resolveAmbientBaseURL() ?? DEFAULT_BASE_URL
    }
  }

  const currentBaseURL = (): string => {
    syncExternalBase()
    if (hasBaseOverride && baseOverride !== undefined) return baseOverride
    return seenLiveBase ?? resolveAmbientBaseURL() ?? DEFAULT_BASE_URL
  }

  let seenInlineToken = readInlineToken()
  let ignoreSeenInlineToken = false
  // Process-only fallbacks retained ONLY when credentials/settings persistence was unavailable or failed.
  let processOnlyToken: string | undefined
  let processOnlyGitToken: string | undefined

  const syncExternalInlineToken = (): string | undefined => {
    const curInline = readInlineToken()
    if (curInline !== seenInlineToken) {
      seenInlineToken = curInline
      ignoreSeenInlineToken = false
      processOnlyToken = undefined
    }
    return ignoreSeenInlineToken ? undefined : seenInlineToken
  }

  let mutationQueue: Promise<unknown> = Promise.resolve()
  const enqueueMutation = <T>(task: () => Promise<T>): Promise<T> => {
    const run = mutationQueue.then(task, task)
    mutationQueue = run.catch(() => {})
    return run
  }

  let promptQueue: Promise<unknown> = Promise.resolve()

  const tokenCandidateNames = (): readonly string[] =>
    deps.tokenEnv === 'QODER_PAT' ? [deps.tokenEnv, ...FALLBACK_TOKEN_ENVS] : [deps.tokenEnv]

  const resolveToken = async (): Promise<string | undefined> => {
    const activeInline = syncExternalInlineToken()
    if (processOnlyToken !== undefined) return processOnlyToken
    if (activeInline !== undefined) return activeInline
    const names = tokenCandidateNames()
    for (const name of names) {
      const stored = await resolveStoredCredential(ctx, name)
      if (stored !== undefined) return stored
    }
    for (const name of names) {
      const ambient = resolveAmbientSecret(ctx, name)
      if (ambient !== undefined) return ambient
    }
    return undefined
  }

  const resolveGitToken = async (): Promise<string | undefined> => {
    if (processOnlyGitToken !== undefined) return processOnlyGitToken
    return resolveSecret(ctx, deps.gitTokenEnv)
  }

  const missingPatMessage = (): string => {
    const base = currentBaseURL()
    return `no Qoder PAT — click the 🔑 button next to Cloud mode (云端模式), run \`/qoder-cloud-agents login\` (${patConsoleUrl(base)}), or set ${deps.tokenEnv}`
  }

  const client = async (): Promise<QoderCloudClient | string> => {
    const token = await resolveToken()
    if (token === undefined) return missingPatMessage()
    return new QoderCloudClient({ baseURL: currentBaseURL(), token, headers: deps.headers })
  }

  const status = async (): Promise<AuthStatusView> => {
    const base = currentBaseURL()
    const [token, gitToken] = await Promise.all([resolveToken(), resolveGitToken()])
    return {
      ok: true,
      configured: token !== undefined,
      gitTokenConfigured: gitToken !== undefined,
      baseURL: base,
      region: regionOfBaseUrl(base),
      tokenEnv: deps.tokenEnv,
      gitTokenEnv: deps.gitTokenEnv,
      patConsoleURL: patConsoleUrl(base),
      patUrls: { intl: INTL_PAT_URL, cn: CN_PAT_URL },
    }
  }

  const configureAuth = (params: ConfigureAuthParams, signal?: AbortSignal): Promise<ConfigureAuthResult> =>
    enqueueMutation(async () => {
      signal?.throwIfAborted()
      const cleanToken = extractPatToken(params.token)
      if (cleanToken.length === 0) {
        throw new Error('Please enter a Qoder Personal Access Token (pt-…)')
      }
      const baseAtStart = currentBaseURL()
      const requestedURL = validateGatewayBaseUrl(params.baseURL?.trim() || baseAtStart)
      const candidates = [requestedURL]
      if (params.autoDetectRegion !== false) {
        if (requestedURL === INTL_BASE_URL) candidates.push(CN_BASE_URL)
        else if (requestedURL === CN_BASE_URL) candidates.push(INTL_BASE_URL)
      }

      let verifiedURL: string | undefined
      let verifiedProbe: QoderCloudClient | undefined
      let verifiedEnvIds = new Set<string>()
      const errorsByCandidate = new Map<string, unknown>()
      for (const url of candidates) {
        const candidateSignal = signal !== undefined
          ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
          : AbortSignal.timeout(10_000)
        try {
          const probe = new QoderCloudClient({
            baseURL: url,
            token: cleanToken,
            headers: deps.headers,
            maxRetries: 0,
          })
          const envsRes = await probe.listEnvironments(candidateSignal)
          verifiedURL = url
          verifiedProbe = probe
          verifiedEnvIds = new Set(envsRes.data.filter(e => !e.archived_at).map(e => e.id))
          break
        } catch (err: unknown) {
          errorsByCandidate.set(url, err)
          if (signal?.aborted) throw err
        }
      }

      signal?.throwIfAborted()

      if (verifiedURL === undefined || verifiedProbe === undefined) {
        const primaryErr = errorsByCandidate.get(requestedURL)
        if (isAuthFailure(primaryErr)) {
          throw new Error('Token verification failed: the PAT was rejected (invalid or expired). Generate a valid pt-… token in Qoder Integrations.')
        }
        const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr ?? 'unknown error')
        throw new Error(`Could not connect to Qoder Cloud: ${primaryMsg}`)
      }

      // Drop any process-memoized environment / agent from a previous account first,
      // then revalidate explicit profile configuration against the new account.
      deps.resolver.forget()
      const currentSel = deps.configured()
      const staleReset: Selection = {}
      if (currentSel.environmentId !== undefined && !verifiedEnvIds.has(currentSel.environmentId)) {
        staleReset.environmentId = undefined
      }
      if (currentSel.agentId !== undefined) {
        const checkSignal = signal !== undefined
          ? AbortSignal.any([signal, AbortSignal.timeout(8_000)])
          : AbortSignal.timeout(8_000)
        const agentsRes = await verifiedProbe.listAgents(checkSignal).catch(() => undefined)
        if (agentsRes !== undefined && !agentsRes.data.some(a => !a.archived_at && a.id === currentSel.agentId)) {
          staleReset.agentId = undefined
        }
      }
      if ('environmentId' in staleReset || 'agentId' in staleReset) {
        await deps.persistSelection(staleReset)
      }

      let credSaved = false
      let gitTokenPersisted = false
      const cleanGitToken = params.gitToken === undefined ? '' : extractGitToken(params.gitToken)
      const credentials = ctx.get('credentials')
      if (credentials !== undefined && typeof credentials.set === 'function') {
        try {
          await credentials.set(credentialRef(deps.tokenEnv), cleanToken)
          credSaved = true
        } catch (error: unknown) {
          ctx.logger.warn('qoder-cloud-agents: could not persist PAT to credentials store: %o', error)
        }
        if (cleanGitToken.length > 0) {
          try {
            await credentials.set(credentialRef(deps.gitTokenEnv), cleanGitToken)
            gitTokenPersisted = true
          } catch (error: unknown) {
            ctx.logger.warn('qoder-cloud-agents: could not persist git token to credentials store: %o', error)
          }
        }
      }

      syncExternalBase()
      const activeInline = syncExternalInlineToken()
      const needsBasePersist = verifiedURL !== persistedBaseURL
      const settings = ctx.get('settings')
      const hasSettingsNs = settings !== undefined && settings.describe().some(form => form.ns === entryId)
      let settingsMutated = false
      if (settings !== undefined && hasSettingsNs) {
        const ops: ({ op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] })[] = []
        if (needsBasePersist) {
          ops.push({ op: 'set', path: ['baseURL'], value: verifiedURL })
        }
        if (activeInline !== undefined) {
          ops.push(credSaved
            ? { op: 'unset', path: ['token'] }
            : { op: 'set', path: ['token'], value: cleanToken })
        }
        if (ops.length > 0) {
          try {
            await settings.mutate(entryId, ops)
            settingsMutated = true
            seenLiveBase = readConfiguredBase()
            seenInlineToken = readInlineToken()
            if (needsBasePersist) persistedBaseURL = verifiedURL
          } catch (error: unknown) {
            ctx.logger.warn('qoder-cloud-agents: could not persist auth settings to profile: %o', error)
          }
        }
      }

      hasBaseOverride = true
      baseOverride = verifiedURL

      if (credSaved) {
        // Resolve from `ctx.credentials` on every subsequent run so host-side rotation/removal applies immediately.
        processOnlyToken = undefined
        ignoreSeenInlineToken = true
      } else if (activeInline !== undefined && settingsMutated) {
        processOnlyToken = undefined
        ignoreSeenInlineToken = false
      } else {
        processOnlyToken = cleanToken
        ignoreSeenInlineToken = true
      }

      if (cleanGitToken.length > 0) {
        processOnlyGitToken = gitTokenPersisted ? undefined : cleanGitToken
      }

      notifyAuthChanged()

      const gatewayPersisted = !needsBasePersist || settingsMutated
      const inlineTokenHandled = activeInline === undefined || settingsMutated
      const tokenPersisted = (credSaved && inlineTokenHandled) || (!credSaved && activeInline !== undefined && settingsMutated)
      const persisted = tokenPersisted && gatewayPersisted

      const currentStatus = await status()
      return {
        ...currentStatus,
        configured: true,
        persisted,
        gitTokenPersisted,
        environmentCount: verifiedEnvIds.size,
      }
    })

  const clearAuth = (options?: { clearGitToken?: boolean }): Promise<ClearAuthResult> =>
    enqueueMutation(async () => {
      let clearedCredentials = false
      const credentials = ctx.get('credentials')
      if (credentials !== undefined && typeof credentials.unset === 'function') {
        for (const name of tokenCandidateNames()) {
          await credentials.unset(credentialRef(name))
        }
        if (options?.clearGitToken) {
          await credentials.unset(credentialRef(deps.gitTokenEnv))
        }
        clearedCredentials = true
      }

      const activeInline = syncExternalInlineToken()
      const settings = ctx.get('settings')
      if (activeInline !== undefined && settings !== undefined && settings.describe().some(form => form.ns === entryId)) {
        await settings.mutate(entryId, [{ op: 'unset', path: ['token'] }])
        seenInlineToken = readInlineToken()
      }

      processOnlyToken = undefined
      if (options?.clearGitToken) processOnlyGitToken = undefined
      ignoreSeenInlineToken = true
      deps.resolver.forget()
      notifyAuthChanged()

      return {
        ...(await status()),
        clearedCredentials,
      }
    })

  const promptForPat = async (asker: Asker, signal: AbortSignal): Promise<QoderCloudClient | string> => {
    const existing = await client()
    if (typeof existing !== 'string') return existing

    const consoleUrl = patConsoleUrl(currentBaseURL())
    const question: AskUserQuestionItem = {
      id: PAT_QUESTION_ID,
      header: 'Qoder PAT',
      question: 'Paste your Qoder Personal Access Token (pt-…) in the custom input below to connect Qoder Cloud:',
      detail: `1. Open ${INTL_PAT_URL} (or ${CN_PAT_URL} for China) to generate a Personal Access Token (pt-…).\n`
        + '2. Paste the pt-… token into the custom answer input below. It will be verified online and saved to DeepSeek Harness credentials with zero restart.',
      options: [
        {
          label: CANCEL_PAT_OPTION,
          description: `Open ${consoleUrl} in your browser first, or click 🔑 next to Cloud mode`,
        },
      ],
    }

    let answer
    try {
      answer = await asker([question], signal)
    } catch (error: unknown) {
      const code = errorCode(error)
      if (code !== undefined && UNANSWERABLE.has(code)) {
        return missingPatMessage()
      }
      throw error
    }

    const entry = answer.answers.find(item => item.id === PAT_QUESTION_ID)
    const rawCustom = entry?.custom?.trim()
    const rawSelected = entry?.selected[0]?.trim()
    const rawCandidate = rawCustom !== undefined && rawCustom.length > 0
      ? rawCustom
      : rawSelected !== undefined && rawSelected !== CANCEL_PAT_OPTION
        ? rawSelected
        : ''
    const extracted = extractPatToken(rawCandidate)
    if (extracted.length === 0) {
      return missingPatMessage()
    }

    await configureAuth({ token: extracted, autoDetectRegion: true }, signal)
    return client()
  }

  const ensureClient = (asker: Asker | undefined, signal: AbortSignal): Promise<QoderCloudClient | string> => {
    if (asker === undefined) return client()
    const next = promptQueue.then(() => promptForPat(asker, signal))
    promptQueue = next.catch(() => {})
    return next
  }

  const onAuthChange = (listener: () => void): (() => void) => {
    authChangeListeners.add(listener)
    return () => { authChangeListeners.delete(listener) }
  }

  const handleHttpRequest = async (req: Request): Promise<Response> => {
    if (req.method === 'GET') {
      return jsonResponse(await status())
    }
    if (req.method !== 'POST') {
      return jsonResponse({ ok: false, error: `Method ${req.method} not allowed` }, 405)
    }

    let body: Record<string, unknown>
    try {
      const parsed: unknown = await req.json()
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonResponse({ ok: false, error: 'Request body must be a JSON object' }, 400)
      }
      body = parsed as Record<string, unknown>
    } catch {
      return jsonResponse({ ok: false, error: 'Malformed JSON body' }, 400)
    }

    try {
      if (body.action === 'clear') {
        const cleared = await clearAuth({ clearGitToken: body.clearGitToken === true })
        return jsonResponse(cleared)
      }
      const configuredResult = await configureAuth({
        token: typeof body.token === 'string' ? body.token : '',
        gitToken: typeof body.gitToken === 'string' ? body.gitToken : undefined,
        baseURL: typeof body.baseURL === 'string' ? body.baseURL : undefined,
        autoDetectRegion: typeof body.autoDetectRegion === 'boolean' ? body.autoDetectRegion : undefined,
      }, req.signal)
      return jsonResponse(configuredResult)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      const statusCode = /token verification failed|rejected/i.test(message)
        ? 401
        : /please enter|invalid gateway|must use https/i.test(message)
          ? 400
          : 502
      return jsonResponse({ ok: false, error: message }, statusCode)
    }
  }

  return {
    baseURL: currentBaseURL,
    resolveToken,
    resolveGitToken,
    client,
    ensureClient,
    status,
    configureAuth,
    clearAuth,
    onAuthChange,
    handleHttpRequest,
  }
}
