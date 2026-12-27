;(() => {
  const marker = /^#orca-autofill=(javascript|python3)$/.exec(window.location.hash)
  if (!marker) return

  const language = marker[1]
  const requestId = `orca-${Date.now()}-${Math.random().toString(36).slice(2)}`
  let settled = false

  function removeMarker() {
    if (!window.location.hash.includes('orca-autofill')) return
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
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

  async function begin() {
    let code
    try {
      code = await navigator.clipboard.readText()
      if (!code.trim()) throw new Error('剪贴板为空')
    } catch (error) {
      removeMarker()
      showNotice(`Orca 已复制代码，但浏览器未能自动读取剪贴板。请直接按 ${navigator.platform.includes('Mac') ? '⌘V' : 'Ctrl+V'} 粘贴。`, 'error')
      return
    }

    const onMessage = (event) => {
      if (event.source !== window || event.data?.source !== 'orca-leetcode-autofill-result' || event.data.requestId !== requestId) return
      settled = true
      window.removeEventListener('message', onMessage)
      removeMarker()
      if (event.data.ok) {
        showNotice(`Orca 已把 ${language === 'python3' ? 'Python' : 'JavaScript'} 代码填入编辑器。请检查后点击“调试”或“提交”。`, 'success')
      } else {
        showNotice(`Orca 自动填充失败：${event.data.error || '力扣编辑器结构可能已变化'}。代码仍在剪贴板，可直接粘贴。`, 'error')
      }
    }
    window.addEventListener('message', onMessage)
    window.postMessage(
      {
        source: 'orca-leetcode-autofill-request',
        requestId,
        language,
        code
      },
      window.location.origin
    )

    window.setTimeout(() => {
      if (settled) return
      window.removeEventListener('message', onMessage)
      removeMarker()
      showNotice('Orca 没有等到力扣编辑器就绪。代码仍在剪贴板，可直接粘贴。', 'error')
    }, 18000)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => window.setTimeout(begin, 80), { once: true })
  } else {
    window.setTimeout(begin, 80)
  }
})()
