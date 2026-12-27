import assert from 'node:assert/strict'
import test from 'node:test'

test('the extension reports connection stages and forwards the browser session', async () => {
  const memory = {}
  const messageListeners = []
  const externalMessageListeners = []
  const requests = []
  const previousChrome = globalThis.chrome
  const previousFetch = globalThis.fetch
  const session = 'browser-session-value-123456789012345678901234567890'
  globalThis.chrome = {
    storage: {
      local: {
        set: async () => {}
      },
      session: {
        get: async (key) => ({ [key]: memory[key] }),
        set: async (values) => Object.assign(memory, values),
        remove: async (key) => delete memory[key]
      }
    },
    runtime: {
      onMessage: { addListener: (listener) => messageListeners.push(listener) },
      onMessageExternal: { addListener: (listener) => externalMessageListeners.push(listener) },
      onStartup: { addListener: () => {} }
    },
    cookies: {
      get: async () => ({ value: session }),
      onChanged: { addListener: () => {} }
    },
    tabs: {
      onUpdated: { addListener: () => {} },
      query: async () => [],
      update: async () => {},
      create: async () => {}
    }
  }
  globalThis.fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    return { ok: true, status: 202 }
  }
  try {
    await import(`../../companion/leetcode-autofill-extension/background.js?test=${Date.now()}`)
    const token = 'a'.repeat(64)
    const accepted = await new Promise((resolve) =>
      externalMessageListeners[0](
        { type: 'ORCA_CONNECT', token, port: 43210 },
        { url: 'http://127.0.0.1:43210/bridge' },
        resolve
      )
    )
    assert.deepEqual(accepted, { accepted: true })
    assert.deepEqual(
      requests.map((request) => request.url),
      [
        `http://127.0.0.1:43210/status/${token}`,
        `http://127.0.0.1:43210/connect/${token}`
      ]
    )
    assert.equal(requests[0].body.state, 'extension-connected')
    assert.equal(requests[1].body.session, session)
    assert.equal(memory.orcaPendingConnection, undefined)
  } finally {
    globalThis.chrome = previousChrome
    globalThis.fetch = previousFetch
  }
})
