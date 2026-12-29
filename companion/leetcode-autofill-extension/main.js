;(() => {
  const LANGUAGE_IDS = {
    javascript: ['javascript'],
    python3: ['python3', 'python']
  }

  function waitFor(read, timeout = 25000, interval = 120) {
    return new Promise((resolve, reject) => {
      const started = Date.now()
      const check = () => {
        try {
          const value = read()
          if (value) {
            resolve(value)
            return
          }
        } catch {
          // LeetCode can be replacing the editor while the route settles.
        }
        if (Date.now() - started >= timeout) {
          reject(new Error('等待力扣编辑器超时'))
          return
        }
        window.setTimeout(check, interval)
      }
      check()
    })
  }

  function selectorButton() {
    return document.querySelector('[data-e2e-locator="lang-selector-button"]')
  }

  async function selectLanguage(language) {
    const aliases = LANGUAGE_IDS[language]
    if (!aliases) throw new Error('不支持的代码语言')
    const button = await waitFor(selectorButton)
    if (aliases.includes(button.dataset.e2eLang)) return

    button.click()
    const option = await waitFor(
      () => Array.from(document.querySelectorAll('[data-e2e-locator="lang-option"]')).find(
        (element) => aliases.includes(element.dataset.e2eLang)
      ),
      12000
    )
    option.click()
    await waitFor(() => aliases.includes(selectorButton()?.dataset.e2eLang), 12000)
  }

  function isVisibleEditor(editor) {
    const node = editor?.getDomNode?.()
    if (!node || !node.isConnected) return false
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }

  function findEditor(aliases) {
    const editors = window.monaco?.editor?.getEditors?.() || []
    return editors.find((editor) => {
      const model = editor.getModel?.()
      return Boolean(model) && aliases.includes(model.getLanguageId()) && isVisibleEditor(editor)
    }) || null
  }

  function sleep(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms))
  }

  async function fill({ language, code }) {
    const aliases = LANGUAGE_IDS[language]
    if (!aliases) throw new Error('不支持的代码语言')
    if (typeof code !== 'string' || !code.trim()) throw new Error('没有可填充的代码')

    await selectLanguage(language)
    await waitFor(() => findEditor(aliases), 20000)
    await sleep(300)

    let stableSince = 0
    const deadline = Date.now() + 7000
    while (Date.now() < deadline) {
      const editor = findEditor(aliases)
      const model = editor?.getModel?.()
      if (model) {
        if (model.getValue() !== code) {
          model.setValue(code)
          stableSince = 0
        } else if (stableSince) {
          if (Date.now() - stableSince >= 1200) {
            editor.focus()
            editor.setPosition({ lineNumber: 1, column: 1 })
            return true
          }
        } else {
          stableSince = Date.now()
        }
      } else {
        stableSince = 0
      }
      await sleep(100)
    }
    throw new Error('力扣编辑器重置了写入的代码')
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return
    const data = event.data
    if (data?.source !== 'orca-leetcode-autofill-request') return

    let ok = false
    let error = ''
    try {
      ok = await fill(data)
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
    }
    window.postMessage(
      {
        source: 'orca-leetcode-autofill-result',
        requestId: data.requestId,
        ok,
        error
      },
      window.location.origin
    )
  })
})()
