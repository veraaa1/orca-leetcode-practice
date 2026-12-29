;(() => {
  const SLUG_PATTERN = /^\/problems\/([^/]+)/
  const RESULT_TIMEOUT_MS = 80_000

  function currentSlug() {
    try {
      const match = SLUG_PATTERN.exec(window.location.pathname)
      return match ? decodeURIComponent(match[1]) : ''
    } catch {
      return ''
    }
  }

  function showNotice(message, tone) {
    const notice = document.createElement('div')
    notice.setAttribute('data-orca-leetcode-notice', 'true')
    Object.assign(notice.style, {
      position: 'fixed',
      zIndex: '2147483647',
      top: '18px',
      left: '50%',
      transform: 'translateX(-50%)',
      maxWidth: 'min(520px, calc(100vw - 32px))',
      padding: '10px 14px',
      borderRadius: '10px',
      border: '1px solid rgba(255,255,255,.18)',
      color: '#fff',
      background: tone === 'error' ? '#9f2d39' : '#176b47',
      boxShadow: '0 10px 32px rgba(0,0,0,.28)',
      font: '13px/1.45 system-ui, sans-serif',
      textAlign: 'center'
    })
    notice.textContent = message
    const host = document.body || document.documentElement
    host.append(notice)
    window.setTimeout(() => notice.remove(), 5000)
  }

  function requestFill(language, code) {
    return new Promise((resolve) => {
      const requestId = 'orca-' + Date.now() + '-' + Math.random().toString(36).slice(2)
      let settled = false
      const finish = (payload) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        window.removeEventListener('message', onMessage)
        resolve(payload)
      }
      const onMessage = (event) => {
        if (event.source !== window || event.origin !== window.location.origin) return
        if (event.data?.source !== 'orca-leetcode-autofill-result' || event.data.requestId !== requestId) return
        finish({ ok: Boolean(event.data.ok), error: String(event.data.error || '') })
      }
      const timer = window.setTimeout(() => finish({ ok: false, error: '力扣编辑器加载超时' }), RESULT_TIMEOUT_MS)
      window.addEventListener('message', onMessage)
      window.postMessage(
        { source: 'orca-leetcode-autofill-request', requestId, language, code },
        window.location.origin
      )
    })
  }

  async function claimJob(slug) {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return null
    try {
      const response = await chrome.runtime.sendMessage({ type: 'ORCA_AUTOFILL_CLAIM', slug })
      return response?.job || null
    } catch {
      return null
    }
  }

  async function begin() {
    const slug = currentSlug()
    if (!slug) return
    const job = await claimJob(slug)
    if (!job || typeof job.code !== 'string' || !job.code.trim()) return

    const result = await requestFill(job.language, job.code)
    if (result.ok) {
      showNotice(
        'Orca 已把 ' + (job.language === 'python3' ? 'Python' : 'JavaScript') + ' 代码填入编辑器。请检查后点击“调试”或“提交”。',
        'success'
      )
    } else {
      showNotice(
        'Orca 自动填充失败：' + (result.error || '力扣编辑器结构可能已变化') + '。代码仍在剪贴板，可直接粘贴。',
        'error'
      )
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => window.setTimeout(begin, 80), { once: true })
  } else {
    window.setTimeout(begin, 80)
  }
})()
