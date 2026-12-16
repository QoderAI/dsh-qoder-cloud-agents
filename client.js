/**
 * Web / Desktop client: a 「云端模式」 switch + Qoder PAT setup button in the
 * New Session row (`conversation.hero.options`). Turning the switch on selects
 * the `qoder-cloud-agents` agent preset for the blank session (prompting with a
 * one-click jump to Qoder's PAT page when `QODER_PAT` is not yet configured);
 * turning it off returns to the default preset. Credentials verified in the
 * modal are stored via DeepSeek Harness credentials with zero restart.
 *
 * Hand-written in the ModuleLoader format the Host serves for `exports["./client"]`;
 * React and the UI primitives come from the host.
 */
window.__ModuleLoader__.load({
  id: '@qoder-ai/dsh-qoder-cloud-agents',
  factory(require) {
    const React = require('react')
    const { Switch, IconGlobeOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement
    const PRESET = 'qoder-cloud-agents'
    const NS = 'qoderCloudAgents'
    const AUTH_ENDPOINT = '/api/qoder-cloud-agents/auth'
    const INTL_GATEWAY = 'https://api.qoder.com/api/v1/cloud'
    const CN_GATEWAY = 'https://api.qoder.com.cn/api/v1/cloud'
    const INTL_PAT_URL = 'https://qoder.com/account/integrations'
    const CN_PAT_URL = 'https://qoder.com.cn/account/integrations'
    const STYLE_ID = 'qoder-cloud-agents-auth-style'

    const zh = {
      label: '云端模式',
      on: '本会话的每一轮都交给 Qoder Cloud 云端 Agent 执行',
      off: '开启后，本会话的每一轮都交给 Qoder Cloud 云端 Agent 执行；当前目录的 git 仓库会挂载到云端',
      locked: '会话开始后不能切换模式',
      failed: '切换失败：',
      keyConfigured: '已配置 Qoder PAT（点击更换令牌或站点）',
      keyMissing: '未配置 Qoder PAT（点击前往 Qoder 生成并一键配置）',
      modalTitle: '配置 Qoder Cloud 访问令牌',
      modalEnableHint: '验证通过后将立即保存并自动开启「云端模式」，无需重启 DeepSeek Harness。',
      modalManageHint: '验证通过后将安全保存到 DeepSeek Harness 凭据库，立即生效、无需重启。',
      step1: '1. 点击下方按钮打开 Qoder 控制台创建 Personal Access Token（以 pt- 开头）并复制；',
      step2: '2. 切回此处点击「粘贴剪贴板并连接」，或在下方输入框按 ⌘V / Ctrl+V 自动连接。',
      openQoderIntl: '前往 Qoder（国际站）生成令牌',
      openQoderCn: '前往 Qoder（中国站）生成令牌',
      pasteConnect: '粘贴剪贴板并连接',
      stationLabel: '服务站点',
      stationIntl: '国际站 · qoder.com（自动识别中国站）',
      stationCn: '中国站 · qoder.com.cn（自动识别国际站）',
      stationCustom: '自定义网关地址',
      customUrlLabel: '自定义网关 URL（需 https://）',
      patLabel: 'Qoder 个人访问令牌（QODER_PAT）',
      patPlaceholder: '粘贴 pt-... 访问令牌',
      patSavedBadge: '当前已配置',
      show: '显示',
      hide: '隐藏',
      gitSection: '可选：代码仓库令牌（私有仓库克隆或云端 git push 时需要）',
      gitLabel: 'Git 仓库个人访问令牌（QODER_GIT_TOKEN）',
      gitPlaceholder: '例如 ghp_... / github_pat_... / glpat-...',
      gitSavedBadge: '已配置',
      clearToken: '清除已存令牌',
      cancel: '取消',
      saveAndEnable: '验证并开启云端模式',
      saveOnly: '验证并保存',
      verifying: '正在验证…',
      clipUnsupported: '当前环境不支持直接读取剪贴板，请在下方输入框按 ⌘V / Ctrl+V 粘贴',
      clipEmpty: '剪贴板为空，请先前往 Qoder 生成并复制 pt-... 访问令牌',
      clipNotPat: '剪贴板中未检测到 pt-... 格式的 Qoder 访问令牌；若使用其他凭证，请手动粘贴到下方输入框后点击验证',
      clipDenied: '未获得剪贴板读取权限，请在下方输入框按 ⌘V / Ctrl+V 直接粘贴',
      needCustomUrl: '请先填写自定义网关 URL',
      needToken: '请输入以 pt- 开头的 Qoder Personal Access Token',
      warnPatNotPersisted: '注意：Qoder 凭证或站点仅在当前进程生效，未能持久化保存到磁盘，重启后需重新配置。',
      warnGitNotPersisted: '注意：Git 仓库令牌仅在当前进程生效，未能持久化保存到磁盘，重启后需重新配置。',
      acknowledgeContinue: '已知晓，继续',
    }

    const en = {
      label: 'Cloud mode',
      on: 'Every turn of this session runs on a Qoder Cloud agent',
      off: 'Run every turn of this session on a Qoder Cloud agent; the git repository of this workspace is mounted in the cloud',
      locked: 'The mode is fixed once the session starts',
      failed: 'Could not switch: ',
      keyConfigured: 'Qoder PAT configured (click to update token or region)',
      keyMissing: 'Qoder PAT not configured (click to generate on Qoder and connect)',
      modalTitle: 'Configure Qoder Cloud Access Token',
      modalEnableHint: 'Once verified, your token is saved immediately and Cloud mode turns on with no restart.',
      modalManageHint: 'Verified tokens are stored in DeepSeek Harness credentials and take effect immediately.',
      step1: '1. Click below to open Qoder Integrations, create a Personal Access Token (pt-…), and copy it;',
      step2: '2. Click "Paste & Connect" or press ⌘V / Ctrl+V in the token field below.',
      openQoderIntl: 'Open Qoder (Global) to Create Token',
      openQoderCn: 'Open Qoder (China) to Create Token',
      pasteConnect: 'Paste & Connect',
      stationLabel: 'Region / Gateway',
      stationIntl: 'Global · qoder.com (auto-detects China)',
      stationCn: 'China · qoder.com.cn (auto-detects Global)',
      stationCustom: 'Custom Gateway URL',
      customUrlLabel: 'Custom Gateway URL (https:// required)',
      patLabel: 'Qoder Personal Access Token (QODER_PAT)',
      patPlaceholder: 'Paste pt-... token',
      patSavedBadge: 'Configured',
      show: 'Show',
      hide: 'Hide',
      gitSection: 'Optional: Git repository token (for private repos or cloud git push)',
      gitLabel: 'Git Repository Token (QODER_GIT_TOKEN)',
      gitPlaceholder: 'e.g. ghp_... / github_pat_... / glpat-...',
      gitSavedBadge: 'Configured',
      clearToken: 'Clear Saved Token',
      cancel: 'Cancel',
      saveAndEnable: 'Verify & Enable Cloud Mode',
      saveOnly: 'Verify & Save',
      verifying: 'Verifying…',
      clipUnsupported: 'Clipboard read is unavailable here; press ⌘V / Ctrl+V in the token input below',
      clipEmpty: 'Clipboard is empty; generate and copy a pt-… token from Qoder first',
      clipNotPat: 'Clipboard does not contain a pt-… Qoder PAT; paste non-standard credentials manually below and submit',
      clipDenied: 'Clipboard permission was declined; press ⌘V / Ctrl+V in the token input below',
      needCustomUrl: 'Enter a custom gateway URL first',
      needToken: 'Enter a Qoder Personal Access Token (pt-…)',
      warnPatNotPersisted: 'Warning: Qoder token or gateway is active for this process only and could not be saved across restarts.',
      warnGitNotPersisted: 'Warning: Git repository token is active for this process only and could not be saved across restarts.',
      acknowledgeContinue: 'Continue Anyway',
    }

    const CSS_TEXT = [
      '.qca-key-btn{display:inline-flex;align-items:center;justify-content:center;position:relative;width:24px;height:24px;padding:0;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--text-secondary,inherit);cursor:pointer;transition:background .15s,border-color .15s,color .15s}',
      '.qca-key-btn:hover{background:rgba(128,128,128,.12);color:var(--text-primary,inherit)}',
      '.qca-key-dot{position:absolute;right:3px;top:3px;width:6px;height:6px;border-radius:999px}',
      '.qca-dialog{padding:0;border:1px solid rgba(128,128,128,.25);border-radius:14px;max-width:480px;width:calc(100vw - 32px);background:var(--bg-elevated,var(--surface-primary,#1e1f24));color:var(--text-primary,#f3f4f6);box-shadow:0 20px 50px rgba(0,0,0,.38);font-size:13px;line-height:1.5}',
      '@media (prefers-color-scheme: light){.qca-dialog{background:var(--bg-elevated,var(--surface-primary,#ffffff));color:var(--text-primary,#111827);box-shadow:0 18px 44px rgba(15,23,42,.18)}}',
      '.qca-dialog::backdrop{background:rgba(0,0,0,.48);backdrop-filter:blur(2px)}',
      '.qca-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:15px 18px 12px;border-bottom:1px solid rgba(128,128,128,.16)}',
      '.qca-head h2{margin:0;font-size:15px;font-weight:600}',
      '.qca-close{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:none;border-radius:7px;background:transparent;color:inherit;opacity:.7;cursor:pointer}',
      '.qca-close:hover{opacity:1;background:rgba(128,128,128,.14)}',
      '.qca-body{display:flex;flex-direction:column;gap:12px;padding:14px 18px}',
      '.qca-hint{margin:0;font-size:12px;opacity:.8}',
      '.qca-steps{display:flex;flex-direction:column;gap:10px;padding:11px 12px;border-radius:10px;background:rgba(128,128,128,.09);border:1px solid rgba(128,128,128,.16)}',
      '.qca-steps p{margin:0;font-size:12px;line-height:1.55;opacity:.92}',
      '.qca-cta-row{display:flex;flex-wrap:wrap;gap:8px}',
      '.qca-jump-link,.qca-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;border-radius:8px;font-size:12.5px;font-weight:500;text-decoration:none;cursor:pointer;transition:opacity .15s,background .15s}',
      '.qca-jump-link,.qca-btn-primary{background:#2563eb;color:#ffffff;border:1px solid #1d4ed8}',
      '.qca-jump-link:hover,.qca-btn-primary:hover:not(:disabled){background:#1d4ed8}',
      '.qca-btn-secondary{background:rgba(128,128,128,.13);color:inherit;border:1px solid rgba(128,128,128,.22)}',
      '.qca-btn-secondary:hover:not(:disabled){background:rgba(128,128,128,.22)}',
      '.qca-btn-ghost{background:transparent;color:inherit;opacity:.78;border:1px solid transparent}',
      '.qca-btn-ghost:hover:not(:disabled){opacity:1;background:rgba(128,128,128,.12)}',
      '.qca-btn:disabled{opacity:.5;cursor:not-allowed}',
      '.qca-field{display:flex;flex-direction:column;gap:5px}',
      '.qca-label-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:500}',
      '.qca-badge{padding:1px 7px;border-radius:999px;font-size:11px;font-weight:500;background:rgba(16,185,129,.16);color:#10b981}',
      '.qca-input-wrap{display:flex;align-items:center;gap:6px}',
      '.qca-input,.qca-select{width:100%;height:34px;padding:0 10px;border-radius:8px;border:1px solid rgba(128,128,128,.28);background:rgba(128,128,128,.07);color:inherit;font-size:13px;box-sizing:border-box;outline:none}',
      '.qca-input:focus,.qca-select:focus{border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.2)}',
      '.qca-details{border-radius:8px;border:1px solid rgba(128,128,128,.18);padding:8px 10px}',
      '.qca-details summary{cursor:pointer;font-size:12px;opacity:.88;user-select:none}',
      '.qca-details[open] summary{margin-bottom:8px}',
      '.qca-error{padding:8px 10px;border-radius:8px;background:rgba(239,68,68,.14);border:1px solid rgba(239,68,68,.32);color:#ef4444;font-size:12px;word-break:break-word}',
      '.qca-warn{padding:8px 10px;border-radius:8px;background:rgba(245,158,11,.15);border:1px solid rgba(245,158,11,.36);color:#d97706;font-size:12px;word-break:break-word}',
      '.qca-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 18px 15px;border-top:1px solid rgba(128,128,128,.16)}',
      '.qca-foot-right{display:flex;align-items:center;gap:8px;margin-left:auto}',
    ].join('\n')

    function ensureStyles() {
      if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS_TEXT
      document.head.appendChild(style)
    }

    const PAT_SHAPE_RE = /^pt-[A-Za-z0-9._~+/=-]{12,}$/

    function isPatToken(value) {
      return typeof value === 'string' && PAT_SHAPE_RE.test(value.trim())
    }

    function extractPatToken(raw) {
      const trimmed = String(raw || '').trim()
      if (!trimmed) return ''
      const ptMatch = trimmed.match(/(?:^|[\s'":=])(pt-[A-Za-z0-9._~+/=-]{8,})(?=$|[\s'"])/)
      if (ptMatch && ptMatch[1]) return ptMatch[1]
      const assignMatch = trimmed.match(/^(?:export\s+)?[A-Z_][A-Z0-9_]*\s*=\s*(?!=)(['"]?)([^\s'"]+)\1$/)
      if (assignMatch && assignMatch[2]) return assignMatch[2].trim()
      const bearerMatch = trimmed.match(/^Bearer\s+([^\s'"]+)$/i)
      if (bearerMatch && bearerMatch[1]) return bearerMatch[1].trim()
      return trimmed.replace(/^['"]+|['"]+$/g, '').trim()
    }

    function patConsoleUrl(gatewayUrl) {
      if (typeof gatewayUrl === 'string') {
        try {
          const host = new URL(gatewayUrl).hostname.toLowerCase()
          if (host === 'qoder.com.cn' || host.endsWith('.qoder.com.cn')) return CN_PAT_URL
        } catch {
          if (gatewayUrl.includes('qoder.com.cn')) return CN_PAT_URL
        }
      }
      return INTL_PAT_URL
    }

    /** Message of a failed Remote result. */
    function refusal(error) {
      const reason = error && error.details && typeof error.details.reason === 'string' ? error.details.reason : undefined
      return reason || (error && error.message) || 'unknown error'
    }

    function KeySvg() {
      return h('svg', {
        width: 13,
        height: 13,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('circle', { cx: 7.5, cy: 15.5, r: 5.5 }),
      h('path', { d: 'm21 2-9.6 9.6' }),
      h('path', { d: 'm15.5 7.5 3 3L22 7l-3-3' }))
    }

    function ExternalLinkSvg() {
      return h('svg', {
        width: 13,
        height: 13,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('path', { d: 'M15 3h6v6' }),
      h('path', { d: 'M10 14 21 3' }),
      h('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }))
    }

    async function fetchAuthStatus() {
      try {
        const res = await fetch(AUTH_ENDPOINT, {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        })
        if (!res.ok) return null
        const data = await res.json()
        return data && data.ok ? data : null
      } catch {
        return null
      }
    }

    async function postAuthPayload(payload, signal) {
      const res = await fetch(AUTH_ENDPOINT, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data || data.ok !== true) {
        throw new Error((data && data.error) || `HTTP ${res.status}`)
      }
      return data
    }

    function PatSetupModal({ Portal, authInfo, pendingEnable, t, onAuthUpdated, onSaved, onCleared, onClose }) {
      const dialogRef = React.useRef(null)
      const tokenInputRef = React.useRef(null)
      const initialGateway = (authInfo && authInfo.baseURL) || INTL_GATEWAY
      const initialPreset = initialGateway === CN_GATEWAY
        ? CN_GATEWAY
        : initialGateway === INTL_GATEWAY
          ? INTL_GATEWAY
          : 'custom'

      const [preset, setPreset] = React.useState(initialPreset)
      const [customURL, setCustomURL] = React.useState(initialPreset === 'custom' ? initialGateway : '')
      const [token, setToken] = React.useState('')
      const [gitToken, setGitToken] = React.useState('')
      const [gitExpanded, setGitExpanded] = React.useState(false)
      const [reveal, setReveal] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [modalError, setModalError] = React.useState(null)
      const [pendingAckResult, setPendingAckResult] = React.useState(null)
      const [persistWarning, setPersistWarning] = React.useState(null)
      const inFlightRef = React.useRef(false)
      const mountedRef = React.useRef(true)
      const abortRef = React.useRef(null)

      React.useEffect(() => {
        mountedRef.current = true
        ensureStyles()
        const el = dialogRef.current
        if (el) {
          if (typeof el.showModal === 'function' && !el.open) {
            try { el.showModal() } catch { el.setAttribute('open', '') }
          }
          if (tokenInputRef.current) tokenInputRef.current.focus()
        }
        return () => {
          mountedRef.current = false
          if (abortRef.current) abortRef.current.abort()
          if (el && el.open && typeof el.close === 'function') {
            try { el.close() } catch { /* ignore */ }
          }
        }
      }, [])

      const targetGateway = preset === 'custom' ? customURL.trim() : preset
      const consoleURL = patConsoleUrl(targetGateway || initialGateway)
      const isChinaStation = consoleURL.includes('qoder.com.cn')

      const connectWithToken = async (rawPat, alreadyLocked) => {
        const cleanPat = extractPatToken(rawPat)
        if (!cleanPat) {
          setModalError(t('needToken'))
          if (tokenInputRef.current) tokenInputRef.current.focus()
          return
        }
        if (!alreadyLocked && inFlightRef.current) return
        if (preset === 'custom' && !targetGateway) {
          setModalError(t('needCustomUrl'))
          return
        }
        inFlightRef.current = true
        const controller = new AbortController()
        abortRef.current = controller
        setToken(cleanPat)
        setBusy(true)
        setModalError(null)
        setPersistWarning(null)
        setPendingAckResult(null)
        const submittedGitToken = gitToken.trim()
        try {
          const saved = await postAuthPayload({
            token: cleanPat,
            gitToken: submittedGitToken || undefined,
            baseURL: targetGateway || undefined,
            autoDetectRegion: preset !== 'custom',
          }, controller.signal)
          if (!mountedRef.current || controller.signal.aborted) return
          if (typeof onAuthUpdated === 'function') onAuthUpdated(saved)
          const warnings = []
          if (saved.persisted === false) warnings.push(t('warnPatNotPersisted'))
          if (submittedGitToken && saved.gitTokenPersisted === false) warnings.push(t('warnGitNotPersisted'))
          if (warnings.length > 0) {
            setPersistWarning(warnings.join(' '))
            setPendingAckResult(saved)
            return
          }
          await onSaved(saved)
        } catch (err) {
          if (mountedRef.current && !controller.signal.aborted) {
            setModalError((err && err.message) || String(err))
          }
        } finally {
          if (abortRef.current === controller) abortRef.current = null
          inFlightRef.current = false
          if (mountedRef.current) setBusy(false)
        }
      }

      const handlePasteButton = async () => {
        if (inFlightRef.current) return
        setModalError(null)
        if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
          setModalError(t('clipUnsupported'))
          if (tokenInputRef.current) tokenInputRef.current.focus()
          return
        }
        inFlightRef.current = true
        setBusy(true)
        let handedOff = false
        try {
          const clipText = await navigator.clipboard.readText()
          if (!mountedRef.current) return
          const clean = extractPatToken(clipText)
          if (!clean) {
            setModalError(t('clipEmpty'))
            if (tokenInputRef.current) tokenInputRef.current.focus()
            return
          }
          if (!isPatToken(clean)) {
            setModalError(t('clipNotPat'))
            if (tokenInputRef.current) tokenInputRef.current.focus()
            return
          }
          setToken(clean)
          if (preset === 'custom' && !targetGateway) {
            setModalError(t('needCustomUrl'))
            return
          }
          handedOff = true
          await connectWithToken(clean, true)
        } catch {
          if (mountedRef.current) {
            setModalError(t('clipDenied'))
            if (tokenInputRef.current) tokenInputRef.current.focus()
          }
        } finally {
          if (!handedOff) {
            inFlightRef.current = false
            if (mountedRef.current) setBusy(false)
          }
        }
      }

      const handleInputPaste = (e) => {
        if (inFlightRef.current) return
        const el = e.currentTarget
        const replacesAll = !token.trim() || (el && el.selectionStart === 0 && el.selectionEnd === token.length)
        if (!replacesAll) return
        const raw = (e.clipboardData && e.clipboardData.getData('text')) || ''
        const extracted = extractPatToken(raw)
        if (!extracted) return
        if (isPatToken(extracted)) {
          e.preventDefault()
          setModalError(null)
          setToken(extracted)
          if (!gitExpanded && (preset !== 'custom' || targetGateway)) {
            void connectWithToken(extracted, false)
          }
        } else if (extracted !== raw.trim()) {
          e.preventDefault()
          setModalError(null)
          setToken(extracted)
        }
      }

      const handleClear = async () => {
        if (inFlightRef.current) return
        inFlightRef.current = true
        const controller = new AbortController()
        abortRef.current = controller
        setBusy(true)
        setModalError(null)
        try {
          const cleared = await postAuthPayload({ action: 'clear' }, controller.signal)
          if (mountedRef.current && !controller.signal.aborted) onCleared(cleared)
        } catch (err) {
          if (mountedRef.current && !controller.signal.aborted) {
            setModalError((err && err.message) || String(err))
          }
        } finally {
          if (abortRef.current === controller) abortRef.current = null
          inFlightRef.current = false
          if (mountedRef.current) setBusy(false)
        }
      }

      const dialogNode = h('dialog', {
        ref: dialogRef,
        className: 'qca-dialog',
        'data-testid': 'qoder-cloud-auth-dialog',
        'data-window-drag-exclude': '',
        style: { WebkitAppRegion: 'no-drag' },
        onCancel: (e) => {
          e.preventDefault()
          if (!busy) onClose()
        },
        onClick: (e) => {
          if (e.target === dialogRef.current && !busy) onClose()
        },
      },
      h('div', { className: 'qca-head' },
        h('h2', null, t('modalTitle')),
        h('button', {
          type: 'button',
          className: 'qca-close',
          'aria-label': t('cancel'),
          disabled: busy,
          onClick: onClose,
        }, '✕')),
      h('form', {
        onSubmit: (e) => {
          e.preventDefault()
          if (pendingAckResult !== null) {
            void onSaved(pendingAckResult)
            return
          }
          void connectWithToken(token, false)
        },
      },
      h('div', { className: 'qca-body' },
        h('p', { className: 'qca-hint' }, pendingEnable ? t('modalEnableHint') : t('modalManageHint')),
        h('div', { className: 'qca-steps' },
          h('p', null, t('step1'), h('br'), t('step2')),
          h('div', { className: 'qca-cta-row' },
            h('a', {
              className: 'qca-jump-link',
              'data-testid': 'qoder-open-pat-link',
              href: consoleURL,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            h(ExternalLinkSvg),
            h('span', null, isChinaStation ? t('openQoderCn') : t('openQoderIntl'))),
            h('button', {
              type: 'button',
              className: 'qca-btn qca-btn-secondary',
              'data-testid': 'qoder-paste-connect-btn',
              disabled: busy,
              onClick: handlePasteButton,
            }, t('pasteConnect')))),
        h('label', { className: 'qca-field' },
          h('span', { className: 'qca-label-row' }, t('stationLabel')),
          h('select', {
            className: 'qca-select',
            value: preset,
            disabled: busy,
            onChange: (e) => {
              setModalError(null)
              setPreset(e.target.value)
            },
          },
          h('option', { value: INTL_GATEWAY }, t('stationIntl')),
          h('option', { value: CN_GATEWAY }, t('stationCn')),
          h('option', { value: 'custom' }, t('stationCustom')))),
        preset === 'custom'
          ? h('label', { className: 'qca-field' },
              h('span', { className: 'qca-label-row' }, t('customUrlLabel')),
              h('input', {
                type: 'url',
                className: 'qca-input',
                placeholder: INTL_GATEWAY,
                value: customURL,
                disabled: busy,
                onChange: (e) => setCustomURL(e.target.value),
              }))
          : null,
        h('label', { className: 'qca-field' },
          h('span', { className: 'qca-label-row' },
            h('span', null, t('patLabel')),
            authInfo && authInfo.configured ? h('span', { className: 'qca-badge' }, t('patSavedBadge')) : null),
          h('div', { className: 'qca-input-wrap' },
            h('input', {
              ref: tokenInputRef,
              type: reveal ? 'text' : 'password',
              className: 'qca-input',
              'data-testid': 'qoder-pat-input',
              placeholder: t('patPlaceholder'),
              autoComplete: 'off',
              spellCheck: false,
              value: token,
              disabled: busy,
              onPaste: handleInputPaste,
              onChange: (e) => {
                setModalError(null)
                setPersistWarning(null)
                setPendingAckResult(null)
                setToken(e.target.value)
              },
            }),
            h('button', {
              type: 'button',
              className: 'qca-btn qca-btn-secondary',
              disabled: busy,
              onClick: () => setReveal(v => !v),
            }, reveal ? t('hide') : t('show')))),
        h('details', {
          className: 'qca-details',
          open: gitExpanded,
          onToggle: (e) => setGitExpanded(Boolean(e.currentTarget.open)),
        },
        h('summary', null, t('gitSection')),
        h('label', { className: 'qca-field' },
          h('span', { className: 'qca-label-row' },
            h('span', null, t('gitLabel')),
            authInfo && authInfo.gitTokenConfigured ? h('span', { className: 'qca-badge' }, t('gitSavedBadge')) : null),
          h('input', {
            type: reveal ? 'text' : 'password',
            className: 'qca-input',
            placeholder: t('gitPlaceholder'),
            autoComplete: 'off',
            spellCheck: false,
            value: gitToken,
            disabled: busy,
            onChange: (e) => {
              setPersistWarning(null)
              setPendingAckResult(null)
              setGitToken(e.target.value)
            },
          }))),
        persistWarning !== null
          ? h('div', { className: 'qca-warn', role: 'alert', 'data-testid': 'qoder-process-only-warning' }, persistWarning)
          : null,
        modalError !== null ? h('div', { className: 'qca-error', role: 'alert' }, modalError) : null),
      h('div', { className: 'qca-foot' },
        authInfo && authInfo.configured
          ? h('button', {
              type: 'button',
              className: 'qca-btn qca-btn-ghost',
              disabled: busy,
              onClick: handleClear,
            }, t('clearToken'))
          : null,
        h('div', { className: 'qca-foot-right' },
          h('button', {
            type: 'button',
            className: 'qca-btn qca-btn-secondary',
            disabled: busy,
            onClick: onClose,
          }, t('cancel')),
          h('button', {
            type: 'submit',
            className: 'qca-btn qca-btn-primary',
            'data-testid': 'qoder-save-pat-btn',
            disabled: busy,
          }, busy
            ? t('verifying')
            : pendingAckResult !== null
              ? t('acknowledgeContinue')
              : (pendingEnable ? t('saveAndEnable') : t('saveOnly')))))))

      return Portal ? h(Portal, null, dialogNode) : dialogNode
    }

    function CloudModeSwitch({ useMode, setCloud, t, useDocumentPortal }) {
      const Portal = typeof useDocumentPortal === 'function' ? useDocumentPortal() : null
      // dsh turns `hooks.mode` into a selector hook: always pass a selector.
      const on = useMode(mode => mode.state === 'on')
      const locked = useMode(mode => !mode.blank)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [authInfo, setAuthInfo] = React.useState(null)
      const [modalOpen, setModalOpen] = React.useState(false)
      const [pendingEnable, setPendingEnable] = React.useState(false)

      React.useEffect(() => {
        ensureStyles()
        let active = true
        fetchAuthStatus().then((status) => {
          if (active && status !== null) setAuthInfo(status)
        })
        return () => { active = false }
      }, [])

      const applyCloudToggle = async (next) => {
        setBusy(true)
        setError(null)
        try {
          const failure = await setCloud(next)
          if (failure !== undefined) setError(failure)
        } finally {
          setBusy(false)
        }
      }

      const handleSwitchChange = async (next) => {
        if (next) {
          setBusy(true)
          setError(null)
          const latest = await fetchAuthStatus()
          setBusy(false)
          if (latest !== null) {
            setAuthInfo(latest)
            if (!latest.configured) {
              setPendingEnable(true)
              setModalOpen(true)
              return
            }
          }
        }
        await applyCloudToggle(next)
      }

      const hint = error !== null ? t('failed') + error : locked ? t('locked') : on ? t('on') : t('off')
      const keyTitle = authInfo && authInfo.configured ? t('keyConfigured') : t('keyMissing')
      const showKeyButton = authInfo !== null

      return h('div', {
        style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--text-secondary, inherit)' },
      },
      h('div', {
        title: hint,
        style: { display: 'inline-flex', alignItems: 'center', gap: 6 },
      },
      h(IconGlobeOutlineRegular, { size: 14 }),
      h('span', null, t('label')),
      h(Switch, {
        checked: on,
        label: t('label'),
        title: hint,
        disabled: busy || locked,
        onChange: handleSwitchChange,
      })),
      showKeyButton
        ? h('button', {
            type: 'button',
            className: 'qca-key-btn',
            'data-testid': 'qoder-cloud-auth-btn',
            title: keyTitle,
            'aria-label': keyTitle,
            disabled: busy,
            onClick: async () => {
              const latest = await fetchAuthStatus()
              if (latest !== null) setAuthInfo(latest)
              setPendingEnable(false)
              setModalOpen(true)
            },
          },
          h(KeySvg),
          h('span', {
            className: 'qca-key-dot',
            style: { background: authInfo.configured ? '#10b981' : '#f59e0b' },
          }))
        : null,
      modalOpen
        ? h(PatSetupModal, {
            Portal,
            authInfo,
            pendingEnable,
            t,
            onAuthUpdated: (latestStatus) => {
              setAuthInfo(latestStatus)
            },
            onSaved: async (savedStatus) => {
              setAuthInfo(savedStatus)
              const shouldEnable = pendingEnable && !locked
              setPendingEnable(false)
              setModalOpen(false)
              if (shouldEnable) {
                await applyCloudToggle(true)
              }
            },
            onCleared: (clearedStatus) => {
              setAuthInfo(clearedStatus)
            },
            onClose: () => {
              setPendingEnable(false)
              setModalOpen(false)
            },
          })
        : null)
    }

    return {
      inject: ['slots', 'sessions', 'remote', 'remote.agentPresets', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }))

        /** Snapshot cache keyed by session so the hook source stays referentially stable. */
        const snapshots = new Map()
        const modeOf = (sessionId) => {
          const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
          const values = summary && summary.projectionValues ? summary.projectionValues : undefined
          const preset = values ? values.agentPreset : undefined
          const state = preset === PRESET ? 'on' : 'off'
          const blank = summary !== undefined && (
            values && typeof values.agentPresetSelectable === 'boolean'
              ? values.agentPresetSelectable
              : summary.blank === true
          )
          const previous = snapshots.get(sessionId)
          if (previous !== undefined && previous.state === state && previous.blank === blank) return previous
          const next = { state, blank }
          snapshots.set(sessionId, next)
          return next
        }

        ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'qoder-cloud-agents-mode',
          order: 100,
          locale: NS,
          inject: (sessionId) => ({
            hooks: {
              mode: {
                getSnapshot: () => modeOf(sessionId),
                subscribe: listener => ctx.sessions.list.subscribe(listener),
              },
            },
            /** Select the cloud preset, or the default one; resolves to a refusal message or undefined. */
            setCloud: async (on) => {
              let target = PRESET
              if (!on) {
                const roster = await ctx.remote.agentPresets.list()
                if (!roster.ok) return refusal(roster.error)
                const presets = roster.value.presets || []
                const fallback = presets.find(preset => preset.isDefault && preset.id !== PRESET)
                  || presets.find(preset => preset.id !== PRESET)
                if (fallback === undefined) return 'no other agent preset is available'
                target = fallback.id
              }
              const result = await ctx.remote.agentPresets.select(sessionId, target)
              return result.ok ? undefined : refusal(result.error)
            },
          }),
        }, CloudModeSwitch))
      },
    }
  },
})
