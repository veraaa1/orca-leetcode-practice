;(() => {
  const LANGUAGE_IDS = {
    javascript: ['javascript'],
    python3: ['python3', 'python']
  }

  function waitFor(read, timeout = 15000, interval = 120) {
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
          // The page can be replacing the editor while its route settles.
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
    await waitFor(selectorButton)
    if (selectorButton().dataset.e2eLang === language) return

    selectorButton().click()
    const option = await waitFor(() =>
      Array.from(document.querySelectorAll('[data-e2e-locator="lang-option"]')).find(
        (element) => element.dataset.e2eLang === language
      )
    )
    option.click()
    await waitFor(() => selectorButton()?.dataset.e2eLang === language)
  }

  function findModel(languages) {
    const models = window.monaco?.editor?.getModels?.() || []
    return models.find((model) => languages.includes(model.getLanguageId())) || null
  }

  function fillWithCodeMirror(code) {
    const content = document.querySelector('.cm-content[contenteditable="true"]')
    if (!content) return false
    content.focus()
    document.execCommand('selectAll', false)
    const inserted = document.execCommand('insertText', false, code)
    if (!inserted) {
      const range = document.createRange()
      range.selectNodeContents(content)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      document.execCommand('insertText', false, code)
    }
    return true
  }

  async function fill({ language, code }) {
    if (!LANGUAGE_IDS[language]) throw new Error('不支持的代码语言')
    if (typeof code !== 'string' || !code.trim()) throw new Error('没有可填充的代码')

    await selectLanguage(language)
    const monacoLanguages = LANGUAGE_IDS[language]
    let model
    try {
      model = await waitFor(() => findModel(monacoLanguages), 10000)
    } catch (error) {
      if (fillWithCodeMirror(code)) return true
      throw error
    }
    model.setValue(code)
    const editor = window.monaco?.editor?.getEditors?.().find((candidate) => candidate.getModel() === model)
    editor?.focus()
    editor?.setPosition({ lineNumber: 1, column: 1 })
    return true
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
