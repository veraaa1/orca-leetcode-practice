;(() => {
  const match = /^#orca-connect=([A-Za-z0-9_-]{32,128})&port=(\d{1,5})$/.exec(window.location.hash)
  if (!match) return

  const port = Number(match[2])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return

  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
  void chrome.runtime.sendMessage({
    type: 'ORCA_CONNECT',
    token: match[1],
    port
  })
})()
