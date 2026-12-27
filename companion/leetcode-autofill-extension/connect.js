;(() => {
  const query = new URLSearchParams(window.location.search)
  const queryToken = query.get('orca-connect')
  const queryPort = query.get('port')
  const hashMatch = /^#orca-connect=([A-Za-z0-9_-]{32,128})&port=(\d{1,5})$/.exec(window.location.hash)
  const token = queryToken || hashMatch?.[1]
  const portText = queryPort || hashMatch?.[2]
  if (!token || !portText || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) return

  const port = Number(portText)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return

  void chrome.storage.local.set({ orcaConnectDebug: { stage: 'content-captured', at: Date.now() } })
  void chrome.runtime.sendMessage({
    type: 'ORCA_CONNECT',
    token,
    port
  }).then((result) => chrome.storage.local.set({ orcaConnectDebug: { stage: result?.accepted ? 'background-accepted' : 'background-rejected', at: Date.now() } }))
    .catch((error) => chrome.storage.local.set({ orcaConnectDebug: { stage: `send-error: ${error.message}`, at: Date.now() } }))
  try {
    window.history.replaceState(null, '', window.location.pathname)
  } catch {
    // Some early document commits reject history updates; the captured token is already sent.
  }
})()
