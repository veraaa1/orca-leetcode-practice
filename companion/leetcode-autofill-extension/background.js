const CONNECT_KEY = 'orcaPendingConnection'
const CONNECT_TTL_MS = 120_000
const AUTOFILL_KEY = 'orcaPendingAutofill'
const AUTOFILL_TTL_MS = 120_000
const AUTOFILL_MAX_CODE_LENGTH = 200_000
const AUTOFILL_LANGUAGES = new Set(['javascript', 'python3'])
const activeTokens = new Set()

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

async function sendStatus(pending, state) {
  try {
    await fetch(`http://127.0.0.1:${pending.port}/status/${pending.token}`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-orca-bridge': '1' },
      body: JSON.stringify({ state })
    })
  } catch {
    // A missing plugin listener is a normal timeout case.
  }
}

async function sendSession(pending, session) {
  try {
    const response = await fetch(`http://127.0.0.1:${pending.port}/connect/${pending.token}`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-orca-bridge': '1' },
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
  await sendStatus(active, 'extension-connected')
  const cookie = await chrome.cookies.get({ url: 'https://leetcode.cn', name: 'LEETCODE_SESSION' })
  if (cookie?.value) {
    await sendSession(active, cookie.value)
    return
  }

  await sendStatus(active, 'waiting-cookie')
  if (pending && !pending.loginOpened) {
    pending.loginOpened = true
    await chrome.storage.session.set({ [CONNECT_KEY]: pending })
    if (Number.isInteger(pending.tabId) && chrome.tabs?.update) {
      await chrome.tabs.update(pending.tabId, { url: 'https://leetcode.cn/accounts/login/' })
    } else if (chrome.tabs?.create) {
      await chrome.tabs.create({ url: 'https://leetcode.cn/accounts/login/' })
    }
  }
}

function parseConnectionUrl(url) {
  try {
    const parsed = new URL(url)
    if (!parsed.hostname.endsWith('leetcode.cn')) return null
    const token = parsed.searchParams.get('orca-connect')
    const port = Number(parsed.searchParams.get('port'))
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token || '') || !Number.isInteger(port) || port < 1 || port > 65535) return null
    return { token, port }
  } catch {
    return null
  }
}

async function acceptConnection(tabId, token, port) {
  if (activeTokens.has(token)) return true
  activeTokens.add(token)
  const cleanup = setTimeout(() => activeTokens.delete(token), CONNECT_TTL_MS)
  cleanup.unref?.()
  void chrome.storage.local.set({ orcaConnectDebug: { stage: 'background-received', at: Date.now() } })
  const pending = {
    token,
    port,
    tabId: Number.isInteger(tabId) ? tabId : null,
    loginOpened: false,
    expiresAt: Date.now() + CONNECT_TTL_MS
  }
  await chrome.storage.session.set({ [CONNECT_KEY]: pending })
  await syncCurrentCookie(pending)
  return true
}

function normalizeAutofillJob(message) {
  const slug = typeof message?.slug === 'string' ? message.slug.trim() : ''
  const language = message?.language
  const code = message?.code
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 120) return null
  if (!AUTOFILL_LANGUAGES.has(language)) return null
  if (typeof code !== 'string' || !code.trim() || code.length > AUTOFILL_MAX_CODE_LENGTH) return null
  return {
    slug,
    language,
    code,
    targetUrl: `https://leetcode.cn/problems/${slug}/`,
    expiresAt: Date.now() + AUTOFILL_TTL_MS
  }
}

function setAutofillDebug(value) {
  return Promise.resolve(chrome.storage.local.set({ orcaAutofillDebug: value })).catch(() => {})
}

async function acceptAutofill(job) {
  await chrome.storage.session.set({ [AUTOFILL_KEY]: job })
  await setAutofillDebug({ stage: 'queued', slug: job.slug, language: job.language, at: Date.now() })
  return job
}

async function takeAutofill(slug) {
  const stored = await chrome.storage.session.get(AUTOFILL_KEY)
  const pending = stored[AUTOFILL_KEY]
  if (!pending) return null
  if (!pending.expiresAt || pending.expiresAt < Date.now()) {
    await chrome.storage.session.remove(AUTOFILL_KEY)
    return null
  }
  if (!slug || pending.slug !== slug) return null
  await chrome.storage.session.remove(AUTOFILL_KEY)
  await setAutofillDebug({ stage: 'claimed', slug: pending.slug, language: pending.language, at: Date.now() })
  return { slug: pending.slug, language: pending.language, code: pending.code }
}

async function navigateAutofill(tabId, targetUrl) {
  try {
    if (Number.isInteger(tabId) && chrome.tabs?.update) {
      await chrome.tabs.update(tabId, { url: targetUrl })
      return true
    }
    if (chrome.tabs?.create) {
      await chrome.tabs.create({ url: targetUrl })
      return true
    }
  } catch {
    // The bridge page still has the clipboard fallback.
  }
  return false
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'ORCA_PING') {
    sendResponse({ alive: true, at: Date.now() })
    return false
  }
  if (message?.type === 'ORCA_AUTOFILL_CLAIM') {
    if (!sender.tab || typeof sender.tab.id !== 'number' || typeof message.slug !== 'string') {
      sendResponse({ job: null })
      return false
    }
    void takeAutofill(message.slug.trim()).then(
      (job) => sendResponse({ job }),
      () => sendResponse({ job: null })
    )
    return true
  }
  if (message?.type !== 'ORCA_CONNECT' || !sender.tab || typeof sender.tab.id !== 'number') {
    if (message?.type === 'ORCA_CONNECT') {
      void chrome.storage.local.set({ orcaConnectDebug: { stage: 'background-rejected-sender', at: Date.now() } })
    }
    sendResponse({ accepted: false })
    return false
  }
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(message.token) || !Number.isInteger(message.port)) {
    sendResponse({ accepted: false })
    return false
  }
  void acceptConnection(sender.tab.id, message.token, message.port).then(
    (accepted) => sendResponse({ accepted }),
    () => sendResponse({ accepted: false })
  )
  return true
})

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (message?.type === 'ORCA_PING') {
    sendResponse({ alive: true })
    return false
  }
  let isLocalPage = false
  try {
    const source = new URL(sender.url || sender.origin || '')
    isLocalPage = source.protocol === 'http:' && source.hostname === '127.0.0.1'
  } catch {
    isLocalPage = false
  }
  const reject = (reason) => {
    void chrome.storage.local.set({ orcaConnectDebug: { stage: `external-rejected: ${reason}`, at: Date.now() } })
    sendResponse({ accepted: false, reason })
    return false
  }
  if (!isLocalPage) return reject('来源不正确')
  if (message?.type === 'ORCA_AUTOFILL') {
    const job = normalizeAutofillJob(message)
    if (!job) return reject('代码同步参数不正确')
    void acceptAutofill(job).then(
      () => {
        sendResponse({ accepted: true })
        void navigateAutofill(sender.tab?.id, job.targetUrl)
      },
      (error) => reject(`后台处理失败：${error.message}`)
    )
    return true
  }
  if (message?.type !== 'ORCA_CONNECT' || !Number.isInteger(message.port)) {
    return reject('来源或参数不正确')
  }
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(message.token)) {
    return reject('连接标识不正确')
  }
  void chrome.storage.local.set({ orcaConnectDebug: { stage: 'external-received', at: Date.now() } })
  void acceptConnection(sender.tab?.id, message.token, message.port).then(
    (accepted) => sendResponse({ accepted }),
    (error) => reject(`后台处理失败：${error.message}`)
  )
  return true
})

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return
  const connection = parseConnectionUrl(changeInfo.url)
  if (connection) void acceptConnection(tabId, connection.token, connection.port)
})

chrome.cookies.onChanged.addListener((change) => {
  if (change.removed || change.cookie.name !== 'LEETCODE_SESSION' || !change.cookie.domain.includes('leetcode.cn')) return
  void readPending().then((pending) => pending && sendSession(pending, change.cookie.value))
})

chrome.runtime.onStartup.addListener(() => {
  void syncCurrentCookie()
})

void chrome.tabs.query({}).then((tabs) => {
  for (const tab of tabs) {
    if (!tab.url || !Number.isInteger(tab.id)) continue
    const connection = parseConnectionUrl(tab.url)
    if (connection) void acceptConnection(tab.id, connection.token, connection.port)
  }
})
