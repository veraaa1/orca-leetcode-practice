const CONNECT_KEY = 'orcaPendingConnection'
const CONNECT_TTL_MS = 120_000

async function readPending() {
  const stored = await chrome.storage.session.get(CONNECT_KEY)
  const pending = stored[CONNECT_KEY]
  if (!pending || pending.expiresAt < Date.now()) {
    if (pending) await chrome.storage.session.remove(CONNECT_KEY)
    return null
  }
  return pending
}

async function clearPending() {
  await chrome.storage.session.remove(CONNECT_KEY)
}

async function sendSession(pending, session) {
  try {
    const response = await fetch(`http://127.0.0.1:${pending.port}/connect/${pending.token}`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'content-type': 'application/json',
        'x-orca-bridge': '1'
      },
      body: JSON.stringify({ session })
    })
    if (response.ok) await clearPending()
  } catch {
    // The plugin may have closed or moved on; leave no stale in-memory connection.
  }
}

async function syncCurrentCookie(pending = null) {
  const active = pending || await readPending()
  if (!active) return
  const cookie = await chrome.cookies.get({ url: 'https://leetcode.cn', name: 'LEETCODE_SESSION' })
  if (cookie?.value) await sendSession(active, cookie.value)
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'ORCA_CONNECT' || sender.tab?.url?.startsWith('https://leetcode.cn/') !== true) {
    sendResponse({ accepted: false })
    return false
  }
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(message.token) || !Number.isInteger(message.port)) {
    sendResponse({ accepted: false })
    return false
  }
  const pending = {
    token: message.token,
    port: message.port,
    expiresAt: Date.now() + CONNECT_TTL_MS
  }
  void chrome.storage.session.set({ [CONNECT_KEY]: pending }).then(async () => {
    await syncCurrentCookie(pending)
    sendResponse({ accepted: true })
  })
  return true
})

chrome.cookies.onChanged.addListener((change) => {
  if (change.removed || change.cookie.name !== 'LEETCODE_SESSION' || !change.cookie.domain.includes('leetcode.cn')) return
  void readPending().then((pending) => pending && sendSession(pending, change.cookie.value))
})

chrome.runtime.onStartup.addListener(() => {
  void syncCurrentCookie()
})
