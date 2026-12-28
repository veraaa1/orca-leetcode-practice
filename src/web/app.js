import {
  completionsFor,
  highlightCode,
  insertCompletion,
  removePairBackspace,
  toggleComment,
  transformEnter,
  transformPair,
  transformTab,
  wordBeforeCaret
} from './editor.js'
import { renderMarkdown } from './markdown.js'

const WEB_STATE_KEY = 'web.panel.state.v2'
const app = document.getElementById('app')
const toastElement = document.getElementById('toast')
const teacherRoot = document.createElement('div')
teacherRoot.id = 'code-teacher-root'
teacherRoot.className = 'code-teacher-root'
document.body.append(teacherRoot)

const state = {
  auth: { checking: true, signedIn: false, site: 'cn' },
  loginBusy: false,
  loginError: '',
  loginNotice: '',
  sessionInput: '',
  logoutConfirmUntil: 0,
  tutorConfig: { configured: false, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', hasKey: false },
  showAiConfig: false,
  tutorLoading: '',
  tutorErrors: {},
  codeSelection: null,
  teacherOpen: false,
  teacherLoading: false,
  teacherResult: '',
  teacherError: '',
  teacherBox: null,
  catalog: [],
  catalogSource: 'bundled',
  catalogFetchedAt: null,
  catalogNotice: '',
  catalogLoading: true,
  refreshing: false,
  progress: {},
  details: {},
  selectedSlug: '',
  activeTab: 'practice',
  practiceLanguage: 'javascript',
  referenceLanguage: 'javascript',
  drafts: {},
  search: '',
  difficulty: 'all',
  group: 'all',
  loadingSlug: '',
  running: false,
  submitting: false,
  submitConfirmUntil: 0,
  runResults: {},
  notice: '',
  showHints: false,
  showQuickHints: true,
  completion: null,
  resetConfirmUntil: 0,
  updatedAt: Date.now()
}

let toastTimer = 0
let saveTimer = 0
let renderFrame = 0
let composing = false

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function toast(message) {
  clearTimeout(toastTimer)
  toastElement.textContent = message
  toastElement.classList.add('show')
  toastTimer = window.setTimeout(() => toastElement.classList.remove('show'), 2400)
}

function difficultyLabel(value) {
  return value === 'Easy' ? '简单' : value === 'Hard' ? '困难' : '中等'
}

function languageLabel(value) {
  return value === 'python' ? 'Python 3' : 'JavaScript'
}

function draftKey(slug, language) {
  return `${slug}:${language}`
}

function persistedSnapshot() {
  return {
    selectedSlug: state.selectedSlug,
    activeTab: state.activeTab,
    practiceLanguage: state.practiceLanguage,
    referenceLanguage: state.referenceLanguage,
    drafts: state.drafts,
    updatedAt: state.updatedAt
  }
}

function persistState(delay = 180) {
  state.updatedAt = Date.now()
  const snapshot = persistedSnapshot()
  try {
    localStorage.setItem(WEB_STATE_KEY, JSON.stringify(snapshot))
  } catch {
    // Plugin storage remains the durable copy.
  }
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    void orca.storage.set(WEB_STATE_KEY, snapshot).catch(() => {})
  }, delay)
}

function readLocalState() {
  try {
    return JSON.parse(localStorage.getItem(WEB_STATE_KEY) || 'null')
  } catch {
    return null
  }
}

function applyPersisted(value) {
  if (!value || typeof value !== 'object') return
  if (typeof value.selectedSlug === 'string') state.selectedSlug = value.selectedSlug
  if (['problem', 'idea', 'solution', 'practice'].includes(value.activeTab)) state.activeTab = value.activeTab
  if (['javascript', 'python'].includes(value.practiceLanguage)) state.practiceLanguage = value.practiceLanguage
  if (['javascript', 'python'].includes(value.referenceLanguage)) state.referenceLanguage = value.referenceLanguage
  if (value.drafts && typeof value.drafts === 'object' && !Array.isArray(value.drafts)) {
    state.drafts = { ...value.drafts, ...state.drafts }
  }
  state.updatedAt = Number(value.updatedAt) || state.updatedAt
}

async function restoreState() {
  const local = readLocalState()
  let stored = null
  try {
    stored = await orca.storage.get(WEB_STATE_KEY)
  } catch {
    // Local storage can still restore the panel when plugin storage is unavailable.
  }
  const newer = Number(stored?.updatedAt || 0) >= Number(local?.updatedAt || 0) ? stored : local
  applyPersisted(newer)

  try {
    const legacyDrafts = await orca.storage.get('drafts.v1')
    if (legacyDrafts && typeof legacyDrafts === 'object' && !Array.isArray(legacyDrafts)) {
      for (const [key, value] of Object.entries(legacyDrafts)) {
        if (typeof value === 'string' && state.drafts[key] === undefined) state.drafts[key] = value
      }
    }
  } catch {
    // Legacy components-panel drafts are optional.
  }
}

async function request(name, input, options) {
  return orca.plugin.request(name, input, options)
}

function selectedDetail() {
  return state.details[state.selectedSlug] || null
}

function starterFor(detail, language) {
  return language === 'python' ? detail.starterPython : detail.starterJavascript
}

function currentCode(detail, language = state.practiceLanguage) {
  return state.drafts[draftKey(detail.slug, language)] ?? starterFor(detail, language)
}

function setDraft(detail, language, value) {
  state.drafts[draftKey(detail.slug, language)] = value
  persistState()
}

function syncEditorLayers(editor = document.getElementById('code-editor')) {
  if (!editor) return
  const shell = editor.closest('.editor-shell')
  const highlight = shell?.querySelector('.highlight-layer')
  const gutter = shell?.querySelector('.line-gutter pre')
  if (!highlight || !gutter) return
  const value = editor.value || ' '
  highlight.innerHTML = `${highlightCode(value, state.practiceLanguage)}\n`
  const lineCount = editor.value.split('\n').length
  gutter.textContent = Array.from({ length: lineCount }, (_, index) => String(index + 1)).join('\n')
  highlight.style.transform = `translate(${-editor.scrollLeft}px, ${-editor.scrollTop}px)`
  gutter.style.transform = `translateY(${-editor.scrollTop}px)`

  const status = document.getElementById('editor-position')
  if (status) {
    const before = editor.value.slice(0, editor.selectionStart)
    const line = before.split('\n').length
    const column = before.length - before.lastIndexOf('\n')
    status.textContent = `Ln ${line}, Col ${column}`
  }
}

function scheduleEditorSync(editor) {
  cancelAnimationFrame(renderFrame)
  renderFrame = requestAnimationFrame(() => syncEditorLayers(editor))
}

function replaceEditorValue(editor, nextValue, selectionStart, selectionEnd = selectionStart) {
  const oldValue = editor.value
  let prefix = 0
  const commonLimit = Math.min(oldValue.length, nextValue.length)
  while (prefix < commonLimit && oldValue[prefix] === nextValue[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < oldValue.length - prefix &&
    suffix < nextValue.length - prefix &&
    oldValue[oldValue.length - 1 - suffix] === nextValue[nextValue.length - 1 - suffix]
  ) {
    suffix += 1
  }
  editor.setRangeText(
    nextValue.slice(prefix, nextValue.length - suffix),
    prefix,
    oldValue.length - suffix,
    'preserve'
  )
  editor.setSelectionRange(selectionStart, selectionEnd)
  const detail = selectedDetail()
  if (detail) setDraft(detail, state.practiceLanguage, editor.value)
  scheduleEditorSync(editor)
}

function hideCompletions() {
  state.completion = null
  const popover = document.getElementById('completion-popover')
  if (popover) {
    popover.hidden = true
    popover.innerHTML = ''
  }
}

function renderCompletionPopover() {
  const popover = document.getElementById('completion-popover')
  const completion = state.completion
  if (!popover) return
  if (!completion?.items?.length) {
    popover.hidden = true
    return
  }
  popover.hidden = false
  popover.innerHTML = completion.items
    .map((item, index) => {
      const kind = item.kind === 'snippet' ? 'S' : item.kind === 'problem' ? 'P' : 'K'
      return `<button type="button" class="completion-item${index === completion.index ? ' active' : ''}" data-action="accept-completion" data-index="${index}" role="option" aria-selected="${index === completion.index}">
        <span class="completion-kind">${kind}</span>
        <span><span class="completion-label">${escapeHtml(item.label)}</span><span class="completion-detail">${escapeHtml(item.detail)}</span></span>
        <span class="completion-key">${index === completion.index ? '↵' : ''}</span>
      </button>`
    })
    .join('')
  popover.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
}

function showCompletions(editor, showAll = false) {
  const detail = selectedDetail()
  if (!detail) return
  const { start, word } = wordBeforeCaret(editor.value, editor.selectionStart)
  const items = completionsFor(state.practiceLanguage, word, detail, showAll)
  if (!items.length) {
    hideCompletions()
    return
  }
  state.completion = { items, index: 0, start, end: editor.selectionStart }
  renderCompletionPopover()
}

function acceptCompletion(index = state.completion?.index ?? 0) {
  const editor = document.getElementById('code-editor')
  const completion = state.completion
  const item = completion?.items?.[index]
  if (!editor || !completion || !item) return
  const next = insertCompletion(editor.value, completion.start, editor.selectionStart, item.insert)
  hideCompletions()
  replaceEditorValue(editor, next.text, next.caret)
  editor.focus()
}

function insertSnippet(label) {
  const editor = document.getElementById('code-editor')
  const detail = selectedDetail()
  if (!editor || !detail) return
  const item = completionsFor(state.practiceLanguage, '', detail, true).find((entry) => entry.label === label)
  if (!item) return
  const next = insertCompletion(editor.value, editor.selectionStart, editor.selectionEnd, item.insert)
  replaceEditorValue(editor, next.text, next.caret)
  editor.focus()
}

function attachEditor() {
  const editor = document.getElementById('code-editor')
  if (!editor) return
  const detail = selectedDetail()
  if (detail) editor.value = currentCode(detail)
  syncEditorLayers(editor)

  editor.addEventListener('compositionstart', () => { composing = true })
  editor.addEventListener('compositionend', () => {
    composing = false
    scheduleEditorSync(editor)
    showCompletions(editor)
  })
  editor.addEventListener('input', () => {
    if (!detail) return
    setDraft(detail, state.practiceLanguage, editor.value)
    scheduleEditorSync(editor)
    if (!composing) showCompletions(editor)
  })
  editor.addEventListener('scroll', () => syncEditorLayers(editor), { passive: true })
  editor.addEventListener('click', () => {
    hideCompletions()
    syncEditorLayers(editor)
  })
  editor.addEventListener('keyup', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    syncEditorLayers(editor)
  })
  editor.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey

    if (state.completion?.items?.length && !mod) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const amount = event.key === 'ArrowDown' ? 1 : -1
        state.completion.index = (state.completion.index + amount + state.completion.items.length) % state.completion.items.length
        renderCompletionPopover()
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        acceptCompletion()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        hideCompletions()
        return
      }
    }

    if (mod && event.key === ' ') {
      event.preventDefault()
      showCompletions(editor, true)
      return
    }
    if (mod && event.key === 'Enter') {
      event.preventDefault()
      void runCode()
      return
    }
    if (mod && event.key === '/') {
      event.preventDefault()
      const edit = toggleComment(editor.value, editor.selectionStart, editor.selectionEnd, state.practiceLanguage)
      replaceEditorValue(editor, edit.text, edit.selectionStart, edit.selectionEnd)
      hideCompletions()
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const edit = transformTab(editor.value, editor.selectionStart, editor.selectionEnd, event.shiftKey)
      replaceEditorValue(editor, edit.text, edit.selectionStart, edit.selectionEnd)
      hideCompletions()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const edit = transformEnter(editor.value, editor.selectionStart, editor.selectionEnd, state.practiceLanguage)
      replaceEditorValue(editor, edit.text, edit.caret)
      hideCompletions()
      return
    }
    if (event.key === 'Backspace') {
      const edit = removePairBackspace(editor.value, editor.selectionStart, editor.selectionEnd)
      if (edit) {
        event.preventDefault()
        replaceEditorValue(editor, edit.text, edit.selectionStart, edit.selectionEnd)
        hideCompletions()
      }
      return
    }
    if (!mod && !event.altKey && event.key.length === 1) {
      const edit = transformPair(editor.value, editor.selectionStart, editor.selectionEnd, event.key, state.practiceLanguage)
      if (edit) {
        event.preventDefault()
        replaceEditorValue(editor, edit.text, edit.selectionStart, edit.selectionEnd)
        hideCompletions()
      }
    }
  })
}

function progressSummaryHtml() {
  const solved = state.catalog.filter((item) => state.progress[item.slug]?.passed).length
  return `<section class="progress-hud" style="--progress:${solved}%" aria-label="练习进度，已完成 ${solved} / 100">
    <div class="progress-hud-head">
      <div class="progress-label"><span class="progress-node" aria-hidden="true"></span><span>练习进度</span><span class="progress-code">HOT_100</span></div>
      <div class="progress-readout"><strong>${solved}</strong><span>/ 100</span></div>
    </div>
    <div class="progress-rail" aria-hidden="true"><span class="progress-fill"></span><i class="progress-cursor"></i></div>
  </section>`
}

function filteredCatalog() {
  const query = state.search.trim().toLowerCase()
  return state.catalog.filter((item) => {
    const matchesQuery =
      !query ||
      item.titleZh.toLowerCase().includes(query) ||
      item.titleEn.toLowerCase().includes(query) ||
      item.id.includes(query) ||
      item.tags.some((tag) => tag.toLowerCase().includes(query))
    return matchesQuery && (state.difficulty === 'all' || item.difficulty === state.difficulty) && (state.group === 'all' || item.group === state.group)
  })
}

function problemListHtml() {
  const items = filteredCatalog()
  if (!items.length) {
    return '<div class="empty"><strong>没有匹配的题目</strong><span>试试清空搜索词，或切换难度和专题。</span></div>'
  }
  return items
    .map((item) => {
      const entry = state.progress[item.slug]
      const difficulty = item.difficulty.toLowerCase()
      return `<button type="button" class="problem-item${entry?.passed ? ' solved' : ''}" data-action="open-problem" data-slug="${escapeHtml(item.slug)}">
        <span class="problem-number">${entry?.passed ? '✓' : escapeHtml(item.id)}</span>
        <span>
          <span class="problem-title">${escapeHtml(item.titleZh)}</span>
          <span class="problem-meta">${escapeHtml(item.group)}${entry ? ` · 已练 ${entry.attempts} 次` : ''}</span>
        </span>
        <span class="difficulty difficulty-${difficulty}">${difficultyLabel(item.difficulty)}</span>
      </button>`
    })
    .join('')
}

function avatarHtml(auth) {
  const initial = (auth.username || 'L').slice(0, 1).toUpperCase()
  if (auth.avatar?.startsWith('data:image/')) {
    return `<span class="nav-avatar"><img src="${escapeHtml(auth.avatar)}" alt="${escapeHtml(auth.username || '力扣用户')}头像" /></span>`
  }
  return `<span class="nav-avatar is-fallback" aria-hidden="true">${escapeHtml(initial)}</span>`
}

function renderHome() {
  const groups = [...new Set(state.catalog.map((item) => item.group))]
  const sourceText = state.catalogSource === 'live' ? '官方实时题单' : state.catalogSource === 'cache' ? '上次刷新缓存' : '内置快照'
  return `<div class="page">
    <header class="command-nav">
      <div class="command-brand">
        <span class="command-emblem" aria-hidden="true"><i></i></span>
        <div class="command-title">
          <span class="command-code">LEETCODE <b>//</b> HOT_100</span>
          <h1>力扣热题 100</h1>
        </div>
      </div>
      <div class="command-actions">
        <button type="button" class="nav-ai-chip${state.tutorConfig.configured ? ' is-ready' : ''}" data-action="open-ai-config" aria-label="配置 AI 导师" title="${state.tutorConfig.configured ? `AI 导师：${escapeHtml(state.tutorConfig.model)}` : '配置 AI 导师'}"><span aria-hidden="true"></span>AI</button>
        <button type="button" class="nav-icon-btn" data-action="refresh-catalog" aria-label="刷新题单" title="从力扣刷新热题 100" ${state.refreshing ? 'disabled' : ''}>${state.refreshing ? '◌' : '↻'}</button>
        <span class="nav-divider" aria-hidden="true"></span>
        <div class="nav-user" title="${escapeHtml(state.auth.username || '已登录力扣')}">${avatarHtml(state.auth)}<span class="nav-username">${escapeHtml(state.auth.username || '已登录')}</span></div>
        <button type="button" class="nav-icon-btn nav-logout${Date.now() < state.logoutConfirmUntil ? ' is-confirming' : ''}" data-action="logout" aria-label="${Date.now() < state.logoutConfirmUntil ? '确认退出登录' : '退出登录'}" title="${Date.now() < state.logoutConfirmUntil ? '再次点击确认退出' : '退出登录'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v9"/><path d="M7.1 6.4a8 8 0 1 0 9.8 0"/></svg></button>
      </div>
    </header>
    ${progressSummaryHtml()}
    ${state.catalogNotice ? `<div class="callout callout-warning"><span class="callout-icon">!</span><div><strong>题单提示</strong><span>${escapeHtml(state.catalogNotice)}</span></div></div>` : ''}
    <div class="search-box"><input id="catalog-search" class="input" type="search" placeholder="题号、标题或标签" value="${escapeHtml(state.search)}" aria-label="搜索题目" autocomplete="off" /></div>
    <div class="filters">
      <select id="difficulty-filter" class="select" aria-label="按难度筛选">
        <option value="all"${state.difficulty === 'all' ? ' selected' : ''}>全部难度</option>
        <option value="Easy"${state.difficulty === 'Easy' ? ' selected' : ''}>简单</option>
        <option value="Medium"${state.difficulty === 'Medium' ? ' selected' : ''}>中等</option>
        <option value="Hard"${state.difficulty === 'Hard' ? ' selected' : ''}>困难</option>
      </select>
      <select id="group-filter" class="select" aria-label="按专题筛选">
        <option value="all"${state.group === 'all' ? ' selected' : ''}>全部专题</option>
        ${groups.map((group) => `<option value="${escapeHtml(group)}"${state.group === group ? ' selected' : ''}>${escapeHtml(group)}</option>`).join('')}
      </select>
    </div>
    <div class="row row-between small muted"><span>${state.catalogLoading ? '正在载入题单…' : `${filteredCatalog().length} 道题`}</span><span>${sourceText}</span></div>
    <section id="problem-list" class="problem-list" aria-label="热题列表">${state.catalogLoading ? '<div class="loading-card"><span class="spinner"></span><span>正在载入题目…</span></div>' : problemListHtml()}</section>
  </div>`
}

function loginHtml() {
  const busy = state.auth.checking || state.loginBusy
  const label = state.auth.checking ? 'SYNCING' : state.loginBusy ? 'RECONNECT' : state.loginError ? 'RETRY' : 'CONNECT'
  const status = state.loginError || (state.auth.checking ? '正在验证已保存的力扣会话' : state.loginNotice || '点击开关连接 LeetCode')
  return `<div class="login-stage">
    <div class="login-emblem" aria-hidden="true"><span></span></div>
    <div class="login-kicker">LEETCODE · ONLINE</div>
    <button type="button" class="portal-switch${busy ? ' is-loading' : ''}" data-action="connect-leetcode" ${state.auth.checking ? 'disabled' : ''} aria-label="${escapeHtml(label === 'CONNECT' ? '连接力扣' : label === 'RETRY' ? '重试连接力扣' : '重新连接力扣')}">
      <span class="portal-track">
        <span class="portal-grid" aria-hidden="true"></span>
        <span class="portal-glow" aria-hidden="true"></span>
        <span class="portal-knob"><span class="portal-core" aria-hidden="true"></span></span>
      </span>
      <span class="portal-label">${label}</span>
    </button>
    <div class="login-status${state.loginError ? ' is-error' : ''}" role="status" aria-live="polite">${escapeHtml(status)}</div>
  </div>`
}

function aiConfigModalHtml() {
  const config = state.tutorConfig
  return `<div class="ai-modal-backdrop">
    <section class="ai-config-card" role="dialog" aria-modal="true" aria-label="配置 AI 导师">
      <header class="ai-config-head">
        <span class="ai-config-glyph" aria-hidden="true"><i></i></span>
        <div><div class="eyebrow">AI TUTOR LINK</div><h2>配置 AI 导师</h2></div>
        <button type="button" class="nav-icon-btn ai-config-close" data-action="close-ai-config" aria-label="关闭">×</button>
      </header>
      <div class="ai-config-body">
        <label class="ai-field"><span>服务商</span><select id="ai-provider" class="form-input"><option value="deepseek"${config.provider === 'deepseek' ? ' selected' : ''}>DeepSeek</option><option value="openai"${config.provider === 'openai' ? ' selected' : ''}>OpenAI</option><option value="custom"${config.provider === 'custom' ? ' selected' : ''}>自定义 OpenAI 兼容接口</option></select></label>
        <label class="ai-field"><span>接口地址</span><input id="ai-base-url" class="form-input" type="url" value="${escapeHtml(config.baseUrl)}" spellcheck="false" autocomplete="off" /></label>
        <label class="ai-field"><span>模型</span><input id="ai-model" class="form-input" type="text" value="${escapeHtml(config.model)}" spellcheck="false" autocomplete="off" /></label>
        <label class="ai-field"><span>API Key</span><input id="ai-api-key" class="form-input" type="password" value="" placeholder="${config.hasKey ? '已加密保存，留空保持不变' : '输入 API Key'}" autocomplete="new-password" /></label>
        <p class="ai-config-note">${config.hasKey ? '当前 API Key 已保存在 Orca 加密 secrets。' : 'API Key 只保存在 Orca 加密 secrets，不会写入讲解缓存。'} 自定义本机 localhost 接口可以不填。</p>
      </div>
      <footer class="ai-config-actions"><button type="button" class="btn btn-ghost btn-sm" data-action="close-ai-config">取消</button><button id="ai-save-button" type="button" class="btn btn-primary btn-sm" data-action="save-ai-config">保存配置</button></footer>
    </section>
  </div>`
}

function problemHeaderHtml(detail) {
  const difficulty = detail.difficulty.toLowerCase()
  return `<header class="page problem-head">
    <button type="button" class="icon-btn" data-action="back-home" aria-label="返回题单" title="返回题单">←</button>
    <div class="grow">
      <div class="eyebrow">${escapeHtml(detail.id)} · ${escapeHtml(detail.group)}</div>
      <h2>${escapeHtml(detail.titleZh)}</h2>
      <div class="small muted truncate">${escapeHtml(detail.titleEn)}</div>
      <div class="tag-row" style="margin-top:7px"><span class="difficulty difficulty-${difficulty}">${difficultyLabel(detail.difficulty)}</span>${detail.tags.slice(0, 5).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
    </div>
  </header>`
}

function tabsHtml() {
  const tabs = [
    ['problem', '题目'],
    ['idea', '思路'],
    ['solution', '题解'],
    ['practice', '练习']
  ]
  return `<div class="tabs" role="tablist" aria-label="题目内容">${tabs.map(([value, label]) => `<button type="button" class="tab-btn" role="tab" aria-selected="${state.activeTab === value}" data-action="select-tab" data-tab="${value}">${label}</button>`).join('')}</div>`
}

function statementHtml(detail) {
  return `<section class="card">
    ${detail.notice ? `<div class="callout callout-warning" style="margin-bottom:10px"><span class="callout-icon">!</span><div><strong>离线可用</strong><span>${escapeHtml(detail.notice)}</span></div></div>` : ''}
    <article class="markdown">${renderMarkdown(detail.statement || '题目正文为空。')}</article>
    ${detail.hints.length ? `<div style="margin-top:10px"><button type="button" class="collapse-btn" data-action="toggle-hints" aria-expanded="${state.showHints}"><span>力扣提示（${detail.hints.length}）</span><span>${state.showHints ? '⌃' : '⌄'}</span></button>${state.showHints ? `<div class="hint-list">${detail.hints.map((hint, index) => `<p class="small"><strong>提示 ${index + 1}：</strong>${escapeHtml(hint)}</p>`).join('')}</div>` : ''}</div>` : ''}
    <div class="row row-between row-wrap small muted" style="margin-top:12px">
      <span>来自力扣线上数据</span>
      <button type="button" class="btn btn-ghost btn-sm" data-action="open-external" data-url="${escapeHtml(detail.sourceUrl)}">在力扣打开 ↗</button>
    </div>
  </section>`
}

function tutorBanner(detail, subtitle = '只用白话讲清最优方案') {
  return `<section class="ai-tutor-banner"><span class="ai-tutor-glyph" aria-hidden="true"><i></i></span><div><div class="eyebrow">AI MENTOR // OPTIMAL</div><strong>${escapeHtml(subtitle)}</strong></div><span class="ai-tutor-model">${escapeHtml(detail.learning.model || state.tutorConfig.model || 'AI')}</span></section>`
}

function tutorPendingHtml(detail, compact = false) {
  if (state.tutorLoading === detail.slug) {
    return `<div class="card ai-tutor-loading"><span class="ai-orbit" aria-hidden="true"></span><div><strong>AI 导师正在备课</strong><span>正在寻找最优算法、组织白话讲解并校验答案…</span></div></div>`
  }
  if (state.tutorErrors[detail.slug]) {
    return `<div class="callout callout-danger"><span class="callout-icon">!</span><div><strong>AI 导师生成失败</strong><span>${escapeHtml(state.tutorErrors[detail.slug])}</span></div></div><button type="button" class="btn btn-secondary btn-sm" data-action="retry-tutor">重新生成</button>`
  }
  if (!state.tutorConfig.configured) {
    return `<section class="card ai-tutor-empty"><span class="ai-tutor-glyph" aria-hidden="true"><i></i></span><strong>连接 AI 导师</strong><span>配置模型后，这里只展示最优时间与空间复杂度的白话讲解和对应答案。</span><button type="button" class="btn btn-primary btn-sm" data-action="open-ai-config">配置 AI 导师</button></section>`
  }
  return compact ? '' : `<div class="card ai-tutor-loading"><span class="ai-orbit" aria-hidden="true"></span><div><strong>准备生成…</strong></div></div>`
}

function renderTutorExplanation(markdown) {
  const matches = [...markdown.matchAll(/^##\s+(.+)$/gm)]
  if (!matches.length) return `<section class="ai-tutor-content card"><article class="markdown">${renderMarkdown(markdown)}</article></section>`
  const sections = matches.map((match, index) => {
    const start = (match.index || 0) + match[0].length
    const end = index + 1 < matches.length ? matches[index + 1].index || markdown.length : markdown.length
    const title = match[1].trim()
    const kind = /小例子/.test(title) ? 'example' : /复杂度/.test(title) ? 'complexity' : /画面/.test(title) ? 'picture' : /最优/.test(title) ? 'why' : 'idea'
    return `<section class="tutor-section tutor-section-${kind}">
      <header class="tutor-section-head"><span class="tutor-section-index">${String(index + 1).padStart(2, '0')}</span><h3>${escapeHtml(title)}</h3>${kind === 'example' ? '<span class="tutor-visual-tag">VISUAL WALKTHROUGH</span>' : ''}<i aria-hidden="true"></i></header>
      <div class="markdown tutor-section-body">${renderMarkdown(markdown.slice(start, end).trim())}</div>
    </section>`
  }).join('')
  return `<div class="ai-tutor-content card"><div class="tutor-sections">${sections}</div></div>`
}

function applyCodeTeacherMark() {
  document.querySelectorAll('.ref-code.is-teacher-source').forEach((element) => element.classList.remove('is-teacher-source'))
  if (!state.codeSelection) return
  const code = document.querySelector('.ref-code')
  code?.classList.add('is-teacher-source')
}

function buildTextRange(root, startOffset, endOffset) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let cursor = 0
  let startNode = null
  let startLocal = 0
  let endNode = null
  let endLocal = 0
  let node
  while ((node = walker.nextNode())) {
    const length = node.textContent?.length || 0
    const next = cursor + length
    if (!startNode && startOffset >= cursor && startOffset <= next) {
      startNode = node
      startLocal = startOffset - cursor
    }
    if (!endNode && endOffset >= cursor && endOffset <= next) {
      endNode = node
      endLocal = endOffset - cursor
    }
    cursor = next
    if (startNode && endNode) break
  }
  if (!startNode || !endNode) return null
  const range = document.createRange()
  range.setStart(startNode, startLocal)
  range.setEnd(endNode, endLocal)
  return range
}

function applyCodeTeacherHighlight() {
  const registry = globalThis.CSS?.highlights
  const HighlightConstructor = globalThis.Highlight
  if (!registry || typeof HighlightConstructor !== 'function') return
  if (!state.codeSelection) {
    registry.delete('orca-teacher-code')
    return
  }
  let range = state.codeSelection.range
  if (!range || !range.startContainer.isConnected || !range.endContainer.isConnected) {
    const code = document.querySelector('.ref-code code')
    if (!code) return
    range = buildTextRange(code, state.codeSelection.startOffset, state.codeSelection.endOffset)
    if (!range) return
    state.codeSelection.range = range
  }
  registry.set('orca-teacher-code', new HighlightConstructor(range))
}

function renderCodeTeacher() {
  const selected = state.codeSelection
  if (!selected) {
    teacherRoot.innerHTML = ''
    applyCodeTeacherMark()
    applyCodeTeacherHighlight()
    return
  }
  applyCodeTeacherMark()
  applyCodeTeacherHighlight()
  const anchorX = Math.max(14, Math.min(window.innerWidth - 14, selected.anchor.x))
  const anchorY = Math.max(14, Math.min(window.innerHeight - 14, selected.anchor.y))
  const body = state.teacherLoading
    ? `<div class="teacher-bubble-loading"><span class="ai-orbit" aria-hidden="true"></span><span>老师正在看这段代码…</span></div>`
    : state.teacherError
      ? `<div class="teacher-bubble-error"><strong>还没讲出来</strong><span>${escapeHtml(state.teacherError)}</span><div class="row row-wrap">${!state.tutorConfig.configured ? '<button type="button" class="btn btn-primary btn-sm" data-teacher-action="open-config">配置 AI 导师</button>' : '<button type="button" class="btn btn-secondary btn-sm" data-teacher-action="retry">再讲一次</button>'}</div></div>`
      : state.teacherResult
        ? `<div class="markdown teacher-bubble-markdown">${renderMarkdown(state.teacherResult)}</div>`
        : ''
  let bubble = ''
  if (state.teacherOpen) {
    const width = Math.min(state.teacherBox?.width || 310, Math.max(240, window.innerWidth - 16))
    const height = Math.min(state.teacherBox?.height || 230, Math.max(150, window.innerHeight - 16))
    const defaultLeft = anchorX - width / 2
    const defaultTop = selected.above ? anchorY - height - 18 : anchorY + 18
    const box = state.teacherBox || {
      left: Math.max(8, Math.min(window.innerWidth - width - 8, defaultLeft)),
      top: Math.max(8, Math.min(window.innerHeight - height - 8, defaultTop)),
      width,
      height
    }
    box.width = Math.max(240, Math.min(window.innerWidth - 16, box.width))
    box.height = Math.max(150, Math.min(window.innerHeight - 16, box.height))
    box.left = Math.max(8, Math.min(window.innerWidth - box.width - 8, box.left))
    box.top = Math.max(8, Math.min(window.innerHeight - box.height - 8, box.top))
    state.teacherBox = box
    bubble = `<section class="teacher-bubble" role="dialog" aria-label="AI 老师讲解" aria-live="polite" style="left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px">
        <header class="teacher-bubble-head" data-teacher-drag-handle title="拖动讲解窗口"><span class="teacher-mini-glyph" aria-hidden="true">✦</span><div><strong>AI 老师</strong><span>${escapeHtml(state.tutorConfig.model || '')}</span></div><button type="button" class="teacher-bubble-close" data-teacher-action="close" aria-label="关闭讲解">×</button></header>
        <div class="teacher-bubble-body">${body}</div>
        <button type="button" class="teacher-resize-handle" data-teacher-resize aria-label="调整讲解窗口大小" title="拖动调整大小"></button>
      </section>`
  }
  teacherRoot.innerHTML = `
    <button type="button" class="teacher-orb" data-teacher-action="explain" aria-label="AI 老师讲解选中代码" aria-expanded="${state.teacherOpen}" title="举手问 AI 老师" style="left:${anchorX}px;top:${anchorY}px">
      <svg viewBox="0 0 16 16" aria-hidden="true" shape-rendering="crispEdges"><path d="M4 7h2V4h2v3h1V2h2v5h1V3h2v4h1V6h2v5h-1v3h-2v1H6v-1H4v-2H2V8h2V7Z"/></svg>
    </button>
    ${bubble}
  `
  attachTeacherWindowControls()
}

function attachTeacherWindowControls() {
  const bubble = teacherRoot.querySelector('.teacher-bubble')
  if (!bubble || !state.teacherBox) return
  const begin = (event, mode) => {
    if (event.button !== 0) return
    if (mode === 'drag' && event.target.closest?.('[data-teacher-action]')) return
    event.preventDefault()
    event.stopPropagation()
    const start = { x: event.clientX, y: event.clientY, ...state.teacherBox }
    const move = (pointer) => {
      const dx = pointer.clientX - start.x
      const dy = pointer.clientY - start.y
      const box = { ...state.teacherBox }
      if (mode === 'drag') {
        box.left = start.left + dx
        box.top = start.top + dy
      } else {
        box.width = start.width + dx
        box.height = start.height + dy
      }
      box.width = Math.max(240, Math.min(window.innerWidth - 16, box.width))
      box.height = Math.max(150, Math.min(window.innerHeight - 16, box.height))
      box.left = Math.max(8, Math.min(window.innerWidth - box.width - 8, box.left))
      box.top = Math.max(8, Math.min(window.innerHeight - box.height - 8, box.top))
      state.teacherBox = box
      bubble.style.left = `${box.left}px`
      bubble.style.top = `${box.top}px`
      bubble.style.width = `${box.width}px`
      bubble.style.height = `${box.height}px`
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      document.body.classList.remove('is-teacher-window-moving')
    }
    document.body.classList.add('is-teacher-window-moving')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }
  bubble.querySelector('[data-teacher-drag-handle]')?.addEventListener('pointerdown', (event) => begin(event, 'drag'))
  bubble.querySelector('[data-teacher-resize]')?.addEventListener('pointerdown', (event) => begin(event, 'resize'))
}

function captureCodeSelection(mousePoint = null) {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const anchorNode = range.commonAncestorContainer
  const element = anchorNode.nodeType === Node.ELEMENT_NODE ? anchorNode : anchorNode.parentElement
  const codeBlock = element?.closest('.ref-code')
  const rawSelectedCode = selection.toString().replace(/\r/g, '')
  const selectedCode = rawSelectedCode.trim()
  if (!codeBlock || selectedCode.length < 6) return
  const rects = [...range.getClientRects()].filter((item) => item.width > 0 && item.height > 0)
  const rect = rects.at(-1) || range.getBoundingClientRect()
  if (!rect.width && !rect.height) return
  const anchor = mousePoint && Number.isFinite(mousePoint.x) && Number.isFinite(mousePoint.y)
    ? { x: mousePoint.x + 9, y: mousePoint.y + 9 }
    : { x: rect.right + 8, y: rect.bottom + 7 }
  const codeElement = codeBlock.querySelector('code')
  let startOffset = 0
  let endOffset = rawSelectedCode.length
  if (codeElement) {
    const startRange = document.createRange()
    startRange.selectNodeContents(codeElement)
    startRange.setEnd(range.startContainer, range.startOffset)
    const endRange = document.createRange()
    endRange.selectNodeContents(codeElement)
    endRange.setEnd(range.endContainer, range.endOffset)
    startOffset = startRange.toString().replace(/\r/g, '').length
    endOffset = endRange.toString().replace(/\r/g, '').length
  }
  state.codeSelection = {
    slug: state.selectedSlug,
    language: state.referenceLanguage,
    selectedCode: selectedCode.slice(0, 5000),
    contextCode: codeElement?.textContent || '',
    startOffset,
    endOffset,
    range: range.cloneRange(),
    anchor,
    above: anchor.y + 240 > window.innerHeight && anchor.y > 180
  }
  state.teacherBox = null
  state.teacherOpen = false
  state.teacherLoading = false
  state.teacherResult = ''
  state.teacherError = ''
  renderCodeTeacher()
}

async function explainSelectedCode() {
  const selected = state.codeSelection
  if (!selected) return
  if (state.teacherResult) {
    state.teacherOpen = true
    state.teacherError = ''
    renderCodeTeacher()
    return
  }
  state.teacherOpen = true
  if (!state.tutorConfig.configured) {
    state.teacherLoading = false
    state.teacherError = '先连接 AI 导师，才能讲解选中的代码。'
    renderCodeTeacher()
    return
  }
  state.teacherLoading = true
  state.teacherError = ''
  renderCodeTeacher()
  try {
    const response = await request('tutor.explainSelection', selected, { timeoutMs: 90_000 })
    state.teacherResult = response.explanation
  } catch (error) {
    state.teacherError = errorMessage(error)
  } finally {
    state.teacherLoading = false
    renderCodeTeacher()
  }
}

function closeCodeTeacherBubble() {
  state.teacherOpen = false
  state.teacherLoading = false
  state.teacherError = ''
  renderCodeTeacher()
}

function clearCodeTeacher() {
  state.codeSelection = null
  state.teacherOpen = false
  state.teacherLoading = false
  state.teacherResult = ''
  state.teacherError = ''
  state.teacherBox = null
  renderCodeTeacher()
}

function ideaHtml(detail) {
  if (!detail.learning.explanation) return tutorPendingHtml(detail)
  return `${tutorBanner(detail)}
    ${renderTutorExplanation(detail.learning.explanation)}`
}

function solutionHtml(detail) {
  const language = state.referenceLanguage
  const code = language === 'python' ? detail.learning.python : detail.learning.javascript
  const validationText = detail.learning.validation === 'unavailable'
    ? 'AI 导师生成 · 力扣自动校验暂时限流，请先点击“在线运行”验证'
    : 'AI 导师生成 · 已通过力扣公开样例自动校验'
  if (!code) return tutorPendingHtml(detail)
  return `${tutorBanner(detail, '与白话思路一致的最优答案')}
    <section class="card ai-tutor-content">
      <div class="ref-toolbar" style="margin-bottom:9px">
        <select id="reference-language" class="select" aria-label="参考代码语言" style="max-width:150px"><option value="javascript"${language === 'javascript' ? ' selected' : ''}>JavaScript</option><option value="python"${language === 'python' ? ' selected' : ''}>Python 3</option></select>
        <button type="button" class="btn btn-secondary btn-sm" data-action="copy-reference">复制代码</button>
      </div>
      <pre class="ref-code" tabindex="0" aria-label="${escapeHtml(languageLabel(language))} AI 导师答案"><code>${highlightCode(code, language)}</code></pre>
      <div class="row row-between row-wrap small muted" style="margin-top:10px"><span>${escapeHtml(validationText)}</span><span>${escapeHtml(detail.learning.model || state.tutorConfig.model || '')}</span></div>
    </section>`
}

function jsonHighlight(value) {
  let text
  try {
    text = JSON.stringify(value, null, 2) ?? 'undefined'
  } catch {
    text = String(value)
  }
  if (text.length > 12_000) text = `${text.slice(0, 12_000)}\n…`
  return highlightCode(text, 'javascript')
}

function runResultsHtml(result) {
  if (!result) return ''
  const cases = result.cases || []
  const action = result.judge === 'submit' ? '正式提交' : '在线运行'
  const meta = [result.message, result.runtime ? `运行时间 ${result.runtime}` : '', result.memory ? `内存 ${result.memory}` : ''].filter(Boolean).join(' · ')
  return `<div class="run-result" aria-live="polite">
    <div class="callout callout-${result.passed ? 'success' : 'danger'}"><span class="callout-icon">${result.passed ? '✓' : '!'}</span><div><strong>${escapeHtml(action)}${result.passed ? '通过' : '未通过'}</strong><span>通过 ${result.passedCount} / ${result.total} 项${meta ? ` · ${escapeHtml(meta)}` : ''}</span></div></div>
    ${cases.map((item) => `<details class="case-card"${item.passed ? '' : ' open'}>
      <summary><span class="case-status ${item.passed ? 'ok' : 'bad'}">${item.passed ? '✓' : '!'}</span><span>力扣服务端结果 · ${item.passed ? '通过' : '未通过'}</span></summary>
      <div class="case-body">
        <div class="tiny muted">输入</div><pre class="result-json">${jsonHighlight(item.input)}</pre>
        ${item.error ? `<div class="tiny muted">运行错误</div><pre class="error-text">${escapeHtml(item.error)}</pre>` : ''}
        ${item.passed ? '' : `<div class="tiny muted">期望结果</div><pre class="result-json">${jsonHighlight(item.expected)}</pre><div class="tiny muted">你的结果</div><pre class="result-json">${jsonHighlight(item.actual)}</pre>`}
      </div>
    </details>`).join('')}
    ${result.stderr ? `<details class="case-card"><summary>标准错误输出</summary><div class="case-body"><pre class="error-text">${escapeHtml(result.stderr)}</pre></div></details>` : ''}
  </div>`
}

function shortcutsHtml() {
  const snippets = completionsFor(state.practiceLanguage, '', selectedDetail(), true).filter((item) => item.kind === 'snippet')
  return `<section class="card shortcuts-card">
    <div class="row row-between"><h3>编写快捷提示</h3><button type="button" class="btn btn-ghost btn-sm" data-action="toggle-quick-hints" aria-expanded="${state.showQuickHints}">${state.showQuickHints ? '收起' : '展开'}</button></div>
    ${state.showQuickHints ? `
      <div class="shortcut-grid">
        <div class="shortcut-row"><kbd>Tab</kbd><span>缩进 / 补全</span></div>
        <div class="shortcut-row"><kbd>⇧ Tab</kbd><span>减少缩进</span></div>
        <div class="shortcut-row"><kbd>${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} /</kbd><span>注释或取消注释</span></div>
        <div class="shortcut-row"><kbd>${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} Enter</kbd><span>力扣在线运行</span></div>
        <div class="shortcut-row"><kbd>${navigator.platform.includes('Mac') ? '⌃' : 'Ctrl'} Space</kbd><span>打开代码补全</span></div>
        <div class="shortcut-row"><kbd>Enter</kbd><span>自动缩进与补全</span></div>
      </div>
      <div><div class="tiny muted" style="margin-bottom:6px">点击模板，插入到光标位置</div><div class="snippet-row">${snippets.map((item) => `<button type="button" class="snippet-chip" data-action="insert-snippet" data-snippet="${escapeHtml(item.label)}" title="${escapeHtml(item.detail)}">${escapeHtml(item.label)}</button>`).join('')}</div></div>
    ` : ''}
  </section>`
}

function practiceHtml(detail) {
  const language = state.practiceLanguage
  const code = currentCode(detail)
  const result = state.runResults[`${detail.slug}:${language}`]
  return `<div class="editor-wrap">
      <div class="language-row">
        <select id="practice-language" class="select" aria-label="练习语言"><option value="javascript"${language === 'javascript' ? ' selected' : ''}>JavaScript</option><option value="python"${language === 'python' ? ' selected' : ''}>Python 3</option></select>
        <div class="row row-wrap"><button type="button" class="btn btn-secondary btn-sm" data-action="reset-draft">恢复初始代码</button><button id="run-button" type="button" class="btn btn-primary btn-sm" data-action="run-code" ${state.running || state.submitting ? 'disabled' : ''}>${state.running ? '◌ 力扣运行中…' : '▶ 在线运行'}</button><button id="submit-button" type="button" class="btn ${Date.now() < state.submitConfirmUntil ? 'btn-danger' : 'btn-secondary'} btn-sm" data-action="submit-code" ${state.running || state.submitting ? 'disabled' : ''}>${state.submitting ? '◌ 提交中…' : Date.now() < state.submitConfirmUntil ? '确认正式提交' : '正式提交'}</button></div>
      </div>
      <div class="editor-shell">
        <div class="line-gutter" aria-hidden="true"><pre>1</pre></div>
        <div class="editor-area"><pre class="highlight-layer" aria-hidden="true"></pre><textarea id="code-editor" class="code-input" aria-label="${escapeHtml(languageLabel(language))} 代码编辑器" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" wrap="off">${escapeHtml(code)}</textarea></div>
        <div id="completion-popover" class="completion-popover" role="listbox" hidden></div>
      </div>
      <div class="editor-status"><span><strong>${languageLabel(language)}</strong> · <span id="editor-position">Ln 1, Col 1</span></span><span>输入单词前缀自动提示 · 支持括号补全与智能缩进</span></div>
    </div>
    <div class="editor-actions"><button type="button" class="btn btn-secondary btn-sm" data-action="show-completions">＋ 代码提示</button><button type="button" class="btn btn-secondary btn-sm" data-action="copy-and-open-leetcode" title="安装配套扩展后会自动填入代码；未安装时仍会复制代码并打开题目">复制代码并去力扣测试 ↗</button><button type="button" class="btn btn-ghost btn-sm" data-action="toggle-quick-hints">${state.showQuickHints ? '收起快捷提示' : '显示快捷提示'}</button></div>
    ${state.notice ? `<div class="callout callout-warning"><span class="callout-icon">!</span><div><strong>运行提示</strong><span>${escapeHtml(state.notice)}</span></div></div>` : ''}
    ${runResultsHtml(result)}
    ${shortcutsHtml()}`
}

function renderSelected() {
  const slug = state.selectedSlug
  const detail = selectedDetail()
  if (!detail) {
    return `<div class="page"><header class="problem-head"><button type="button" class="icon-btn" data-action="back-home" aria-label="返回题单">←</button><div><div class="eyebrow">LOADING PROBLEM</div><h2>正在打开题目</h2></div></header>${state.notice ? `<div class="callout callout-danger"><span class="callout-icon">!</span><div><strong>无法打开</strong><span>${escapeHtml(state.notice)}</span></div></div><button type="button" class="btn btn-secondary" data-action="retry-problem" data-slug="${escapeHtml(slug)}">重试</button>` : ''}${state.loadingSlug === slug ? '<div class="loading-card"><span class="spinner"></span><span>正在获取题目正文与代码模板</span></div>' : ''}</div>`
  }
  let content = ''
  if (state.activeTab === 'problem') content = statementHtml(detail)
  else if (state.activeTab === 'idea') content = ideaHtml(detail)
  else if (state.activeTab === 'solution') content = solutionHtml(detail)
  else content = practiceHtml(detail)
  return `<div class="page">${problemHeaderHtml(detail)}${tabsHtml()}${content}</div>`
}

function render({ keepScroll = true } = {}) {
  const previousScroll = keepScroll ? app.scrollTop : 0
  hideCompletions()
  const page = !state.auth.signedIn ? loginHtml() : state.selectedSlug ? renderSelected() : renderHome()
  app.innerHTML = `${page}${state.showAiConfig && state.auth.signedIn ? aiConfigModalHtml() : ''}`
  app.scrollTop = previousScroll
  attachEditor()
  renderCodeTeacher()
}

function renderCatalogResults() {
  const list = document.getElementById('problem-list')
  if (list) list.innerHTML = problemListHtml()
  const counter = document.querySelector('.row.row-between.small.muted')
  if (counter) counter.firstElementChild.textContent = `${filteredCatalog().length} 道题`
}

async function enterSignedInState(auth) {
  state.auth = auth
  state.loginBusy = false
  state.loginError = ''
  state.loginNotice = ''
  state.sessionInput = ''
  persistState()
  await Promise.allSettled([loadCatalog(), loadProgress(), loadTutorConfig()])
  render({ keepScroll: false })
  if (state.selectedSlug && !state.details[state.selectedSlug]) void loadProblem(state.selectedSlug)
}

async function saveSession(session) {
  if (!session || !session.trim()) {
    state.loginError = '请先同步或粘贴力扣登录会话'
    render()
    return
  }
  state.loginBusy = true
  state.loginError = ''
  state.loginNotice = '正在连接 LeetCode MCP 并验证会话…'
  render()
  try {
    const auth = await request('auth.save', { session }, { timeoutMs: 90_000 })
    if (!auth.signedIn) throw new Error(auth.error || '会话未登录')
    await enterSignedInState(auth)
    toast(`已登录力扣：${auth.username || '当前账号'}`)
  } catch (error) {
    state.loginBusy = false
    state.loginNotice = ''
    state.loginError = `登录失败：${errorMessage(error)}`
    render()
  }
}

async function connectLeetCode() {
  if (state.loginBusy) await request('auth.cancel').catch(() => {})
  state.loginBusy = true
  state.loginError = ''
  state.loginNotice = '正在创建一次性安全连接…'
  render()
  try {
    const bridge = await request('auth.begin', undefined, { timeoutMs: 15_000 })
    if (!orca.shell) {
      await request('auth.cancel').catch(() => {})
      throw new Error('当前 Orca 不支持打开外部登录页')
    }
    const waiting = request('auth.wait', undefined, { timeoutMs: 120_000 })
    let opened
    try {
      opened = await orca.shell.openExternal(bridge.url)
    } catch (error) {
      await request('auth.cancel').catch(() => {})
      await waiting.catch(() => {})
      throw error
    }
    if (opened?.opened === false) {
      await request('auth.cancel').catch(() => {})
      await waiting.catch(() => {})
      throw new Error('未打开力扣登录页')
    }
    state.loginNotice = '已打开力扣。登录完成后，浏览器扩展会自动把会话回传给插件；此窗口无需再操作。'
    render()
    const status = await waiting
    if (status.signedIn) {
      await enterSignedInState(status)
      toast(`已登录力扣：${status.username || '当前账号'}`)
    } else {
      state.loginBusy = false
      state.loginNotice = ''
      state.loginError = status.error || '自动登录未完成'
      render()
    }
  } catch (error) {
    state.loginBusy = false
    state.loginNotice = ''
    state.loginError = `无法开始连接：${errorMessage(error)}`
    render()
  }
}

async function importClipboardSession() {
  try {
    const value = await navigator.clipboard.readText()
    state.sessionInput = value.trim()
    await saveSession(value)
    if (state.auth.signedIn) await navigator.clipboard.writeText('').catch(() => {})
  } catch (error) {
    state.loginError = `无法读取剪贴板：${errorMessage(error)}。请使用下方输入框粘贴会话值。`
    render()
  }
}

async function logout() {
  const now = Date.now()
  if (now > state.logoutConfirmUntil) {
    state.logoutConfirmUntil = now + 4000
    toast('再次点击“确认退出”将删除本机保存的力扣会话')
    render()
    return
  }
  state.logoutConfirmUntil = 0
  try {
    await request('auth.logout')
  } catch {
    // The local UI still returns to login if the MCP process was already gone.
  }
  state.auth = { checking: false, signedIn: false, site: 'cn' }
  state.catalog = []
  state.catalogLoaded = false
  state.progress = {}
  state.details = {}
  render({ keepScroll: false })
}

async function loadCatalog(force = false) {
  if (force) {
    state.refreshing = true
    state.catalogNotice = ''
    render()
  }
  try {
    const response = await request(force ? 'catalog.refresh' : 'catalog.list')
    state.catalog = response.items || []
    state.catalogSource = response.source || 'bundled'
    state.catalogFetchedAt = response.fetchedAt || null
    state.catalogNotice = response.notice || ''
  } catch (error) {
    state.catalogNotice = `加载题单失败：${errorMessage(error)}`
  } finally {
    state.catalogLoading = false
    state.refreshing = false
  }
}

async function loadProgress() {
  try {
    state.progress = await request('progress.list')
  } catch (error) {
    toast(`读取进度失败：${errorMessage(error)}`)
  }
}

async function loadTutorConfig() {
  try {
    state.tutorConfig = await request('tutor.config.get')
  } catch (error) {
    toast(`读取 AI 导师配置失败：${errorMessage(error)}`)
  }
}

async function loadTutor(slug) {
  const detail = selectedDetail()
  if (!detail || !state.tutorConfig.configured || state.tutorLoading === slug) return
  if (detail.learning.explanation && detail.learning.javascript && detail.learning.python) return
  state.tutorLoading = slug
  delete state.tutorErrors[slug]
  render()
  try {
    const response = await request('tutor.get', { slug }, { timeoutMs: 120_000 })
    if (!response.configured) {
      state.tutorConfig.configured = false
      return
    }
    if (response.material) {
      const current = state.details[slug]
      if (current) state.details[slug] = { ...current, learning: response.material }
    }
  } catch (error) {
    state.tutorErrors[slug] = errorMessage(error)
  } finally {
    state.tutorLoading = ''
    render()
  }
}

async function saveAiConfig() {
  const provider = document.getElementById('ai-provider')?.value || 'deepseek'
  const baseUrl = document.getElementById('ai-base-url')?.value || ''
  const model = document.getElementById('ai-model')?.value || ''
  const apiKey = document.getElementById('ai-api-key')?.value || ''
  const button = document.getElementById('ai-save-button')
  if (button) {
    button.disabled = true
    button.textContent = '保存中…'
  }
  try {
    state.tutorConfig = await request('tutor.config.save', { provider, baseUrl, model, apiKey })
    state.showAiConfig = false
    toast('AI 导师配置已保存')
    render()
    if (state.selectedSlug && ['idea', 'solution'].includes(state.activeTab)) void loadTutor(state.selectedSlug)
  } catch (error) {
    toast(`保存失败：${errorMessage(error)}`)
    if (button) {
      button.disabled = false
      button.textContent = '保存配置'
    }
  }
}

async function loadProblem(slug) {
  if (!slug) return
  state.loadingSlug = slug
  state.notice = ''
  render()
  try {
    const detail = await request('problem.get', { slug }, { timeoutMs: 90_000 })
    state.details[slug] = detail
  } catch (error) {
    state.notice = `加载题目失败：${errorMessage(error)}`
  } finally {
    if (state.loadingSlug === slug) state.loadingSlug = ''
    render()
    if (['idea', 'solution'].includes(state.activeTab) && state.details[slug] && state.tutorConfig.configured) void loadTutor(slug)
  }
}

function openProblem(slug) {
  state.selectedSlug = slug
  state.activeTab = 'practice'
  state.notice = ''
  hideCompletions()
  persistState()
  if (state.details[slug]) render({ keepScroll: false })
  else void loadProblem(slug)
}

function backHome() {
  state.selectedSlug = ''
  state.notice = ''
  hideCompletions()
  persistState()
  render({ keepScroll: false })
}

function resetDraft() {
  const detail = selectedDetail()
  const editor = document.getElementById('code-editor')
  if (!detail || !editor) return
  const now = Date.now()
  if (now > state.resetConfirmUntil) {
    state.resetConfirmUntil = now + 4000
    toast('再次点击即可恢复初始代码')
    return
  }
  state.resetConfirmUntil = 0
  const starter = starterFor(detail, state.practiceLanguage)
  replaceEditorValue(editor, starter, 0)
  toast('已恢复初始代码')
}

async function executeOnline(judge) {
  const detail = selectedDetail()
  const editor = document.getElementById('code-editor')
  if (!detail || !editor || state.running || state.submitting) return
  if (!editor.value.trim()) {
    state.notice = '请先编写代码，再使用力扣在线服务。'
    render()
    return
  }
  if (judge === 'submit') {
    const now = Date.now()
    if (now > state.submitConfirmUntil) {
      state.submitConfirmUntil = now + 5000
      const submitButton = document.getElementById('submit-button')
      if (submitButton) {
        submitButton.className = 'btn btn-danger btn-sm'
        submitButton.textContent = '确认正式提交'
      }
      toast('正式提交会产生力扣提交记录；再次点击确认')
      return
    }
    state.submitConfirmUntil = 0
  }
  state.running = judge === 'run'
  state.submitting = judge === 'submit'
  state.notice = ''
  hideCompletions()
  for (const id of ['run-button', 'submit-button']) {
    const button = document.getElementById(id)
    if (button) button.disabled = true
  }
  const activeButton = document.getElementById(judge === 'run' ? 'run-button' : 'submit-button')
  if (activeButton) activeButton.textContent = judge === 'run' ? '◌ 力扣运行中…' : '◌ 提交中…'
  const key = `${detail.slug}:${state.practiceLanguage}`
  try {
    const result = await request(
      judge === 'submit' ? 'practice.submit' : 'practice.run',
      { slug: detail.slug, language: state.practiceLanguage, code: editor.value },
      { timeoutMs: 120_000 }
    )
    state.runResults[key] = result
  } catch (error) {
    state.notice = judge === 'submit'
      ? `提交请求失败：${errorMessage(error)}。若服务端已受理，请先到力扣提交记录确认，避免重复提交。`
      : `力扣在线运行失败：${errorMessage(error)}`
  } finally {
    state.running = false
    state.submitting = false
    render()
  }
}

async function runCode() {
  await executeOnline('run')
}

async function submitCode() {
  await executeOnline('submit')
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    const helper = document.createElement('textarea')
    helper.value = value
    helper.style.position = 'fixed'
    helper.style.opacity = '0'
    document.body.append(helper)
    helper.select()
    const copied = document.execCommand('copy')
    helper.remove()
    return copied
  }
}

async function copyAndOpenLeetCode() {
  const detail = selectedDetail()
  if (!detail) return
  const editor = document.getElementById('code-editor')
  const code = editor?.value ?? currentCode(detail)
  if (!orca.shell) {
    toast('当前 Orca 不支持打开外部链接')
    return
  }
  const copying = copyText(code)
  try {
    const target = new URL(detail.sourceUrl)
    target.hash = `orca-autofill=${state.practiceLanguage === 'python' ? 'python3' : 'javascript'}`
    const opened = await orca.shell.openExternal(target.toString())
    const copied = await copying
    if (opened?.opened === false) {
      toast(copied ? '代码已复制，但未打开力扣页面' : '未打开力扣页面，请手动复制代码')
    } else {
      toast(copied ? `已复制${languageLabel(state.practiceLanguage)}代码，并打开力扣测试页面` : '已打开力扣页面；自动复制失败，请手动复制代码')
    }
  } catch (error) {
    const copied = await copying.catch(() => false)
    toast(copied ? `代码已复制，但无法打开力扣：${errorMessage(error)}` : `无法打开力扣：${errorMessage(error)}`)
  }
}

async function handleAction(target) {
  const action = target.dataset.action
  if (action === 'open-ai-config') {
    state.showAiConfig = true
    render()
  } else if (action === 'close-ai-config') {
    state.showAiConfig = false
    render()
  } else if (action === 'save-ai-config') {
    await saveAiConfig()
  } else if (action === 'retry-tutor') {
    if (state.selectedSlug) {
      const detail = selectedDetail()
      if (detail) {
        state.details[detail.slug] = {
          ...detail,
          learning: { explanation: '', javascript: '', python: '', source: '', origin: 'ai-tutor' }
        }
      }
      void loadTutor(state.selectedSlug)
    }
  } else if (action === 'connect-leetcode') {
    await connectLeetCode()
  } else if (action === 'open-leetcode-login') {
    try {
      await orca.shell.openExternal('https://leetcode.cn/accounts/login/')
    } catch (error) {
      state.loginError = `无法打开力扣登录页：${errorMessage(error)}`
      render()
    }
  } else if (action === 'import-clipboard-login') {
    await importClipboardSession()
  } else if (action === 'save-session-input') {
    const input = document.getElementById('session-input')
    state.sessionInput = input?.value || ''
    await saveSession(state.sessionInput)
  } else if (action === 'logout') {
    await logout()
  } else if (action === 'refresh-catalog') {
    await loadCatalog(true)
    render()
  } else if (action === 'open-problem') {
    openProblem(target.dataset.slug || '')
  } else if (action === 'back-home') {
    backHome()
  } else if (action === 'retry-problem') {
    void loadProblem(target.dataset.slug || state.selectedSlug)
  } else if (action === 'select-tab') {
    state.activeTab = target.dataset.tab || 'practice'
    state.completion = null
    persistState()
    render()
    if (['idea', 'solution'].includes(state.activeTab) && state.tutorConfig.configured && state.selectedSlug) void loadTutor(state.selectedSlug)
  } else if (action === 'toggle-hints') {
    state.showHints = !state.showHints
    render()
  } else if (action === 'toggle-quick-hints') {
    state.showQuickHints = !state.showQuickHints
    render()
  } else if (action === 'show-completions') {
    const editor = document.getElementById('code-editor')
    editor?.focus()
    if (editor) showCompletions(editor, true)
  } else if (action === 'insert-snippet') {
    insertSnippet(target.dataset.snippet || '')
  } else if (action === 'accept-completion') {
    acceptCompletion(Number(target.dataset.index || 0))
  } else if (action === 'reset-draft') {
    resetDraft()
  } else if (action === 'run-code') {
    void runCode()
  } else if (action === 'submit-code') {
    void submitCode()
  } else if (action === 'copy-reference') {
    const detail = selectedDetail()
    if (!detail) return
    const value = state.referenceLanguage === 'python' ? detail.learning.python : detail.learning.javascript
    if (!value) {
      toast('当前语言没有从线上题解中提取到代码')
      return
    }
    toast((await copyText(value)) ? '参考代码已复制' : '复制失败，请手动选择代码')
  } else if (action === 'copy-and-open-leetcode') {
    await copyAndOpenLeetCode()
  } else if (action === 'open-external') {
    try {
      await orca.shell.openExternal(target.dataset.url || '')
    } catch (error) {
      toast(`无法打开链接：${errorMessage(error)}`)
    }
  }
}

teacherRoot.addEventListener('click', (event) => {
  const target = event.target.closest?.('[data-teacher-action]')
  if (!target) return
  const action = target.dataset.teacherAction
  if (action === 'explain') {
    void explainSelectedCode()
  } else if (action === 'close') {
    closeCodeTeacherBubble()
  } else if (action === 'retry') {
    state.teacherResult = ''
    state.teacherError = ''
    void explainSelectedCode()
  } else if (action === 'open-config') {
    clearCodeTeacher()
    state.showAiConfig = true
    render()
  }
})

document.addEventListener('click', (event) => {
  if (event.target.classList?.contains('ai-modal-backdrop')) {
    state.showAiConfig = false
    render()
    return
  }
  const anchor = event.target.closest?.('a[href]')
  if (anchor) {
    event.preventDefault()
    const href = anchor.getAttribute('href') || ''
    if (/^https?:\/\//i.test(href)) void orca.shell.openExternal(href)
    return
  }
  const target = event.target.closest?.('[data-action]')
  if (!target) {
    hideCompletions()
    return
  }
  void handleAction(target)
})

document.addEventListener('mousedown', (event) => {
  if (state.codeSelection && !teacherRoot.contains(event.target)) {
    if (!event.target.closest?.('.ref-code')) {
      if (state.teacherOpen) closeCodeTeacherBubble()
      else clearCodeTeacher()
    }
  }
  if (event.target.closest?.('.completion-item')) event.preventDefault()
})

document.addEventListener('mouseup', (event) => {
  if (teacherRoot.contains(event.target)) return
  const point = { x: event.clientX, y: event.clientY }
  window.setTimeout(() => captureCodeSelection(point), 0)
})

document.addEventListener('keyup', () => {
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed) window.setTimeout(() => captureCodeSelection(), 0)
})

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !state.codeSelection) return
  if (state.teacherOpen) closeCodeTeacherBubble()
  else clearCodeTeacher()
})

app.addEventListener('scroll', () => {
  if (state.codeSelection && !state.teacherLoading) clearCodeTeacher()
}, { passive: true })

window.addEventListener('resize', () => {
  if (!state.codeSelection) return
  state.codeSelection.anchor.x = Math.max(14, Math.min(window.innerWidth - 14, state.codeSelection.anchor.x))
  state.codeSelection.anchor.y = Math.max(14, Math.min(window.innerHeight - 14, state.codeSelection.anchor.y))
  renderCodeTeacher()
})

document.addEventListener('input', (event) => {
  const target = event.target
  if (target.id === 'catalog-search') {
    state.search = target.value
    renderCatalogResults()
  } else if (target.id === 'session-input') {
    state.sessionInput = target.value
  }
})

document.addEventListener('change', (event) => {
  const target = event.target
  if (target.id === 'ai-provider') {
    const presets = {
      deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
      openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
      custom: { baseUrl: '', model: '' }
    }
    const preset = presets[target.value] || presets.custom
    const base = document.getElementById('ai-base-url')
    const model = document.getElementById('ai-model')
    if (base) base.value = preset.baseUrl
    if (model) model.value = preset.model
  } else if (target.id === 'difficulty-filter') {
    state.difficulty = target.value
    renderCatalogResults()
  } else if (target.id === 'group-filter') {
    state.group = target.value
    renderCatalogResults()
  } else if (target.id === 'practice-language') {
    state.practiceLanguage = target.value
    state.notice = ''
    persistState()
    render()
  } else if (target.id === 'reference-language') {
    state.referenceLanguage = target.value
    persistState()
    render()
  }
})

async function initialize() {
  await restoreState()
  try {
    state.auth = await request('auth.status', undefined, { timeoutMs: 60_000 })
  } catch (error) {
    state.auth = { checking: false, signedIn: false, site: 'cn', error: errorMessage(error) }
  }
  state.auth.checking = false
  if (!state.auth.signedIn) {
    state.loginError = state.auth.error || ''
    render({ keepScroll: false })
    return
  }
  await enterSignedInState(state.auth)
}

orca.plugin.on('progress.changed', (payload) => {
  if (payload?.progress && typeof payload.progress === 'object') {
    state.progress = payload.progress
    if (!state.selectedSlug) renderCatalogResults()
    else if (!state.running && !state.submitting) render()
  }
})

orca.plugin.on('auth.changed', ({ status }) => {
  if (status.connectionState) {
    state.loginBusy = true
    state.loginError = ''
    state.loginNotice = status.connectionState === 'waiting-cookie'
      ? '扩展已连接，正在等待你在力扣页面完成登录…'
      : '扩展已连接，正在读取浏览器中的力扣会话…'
    render()
    return
  }
  if (status.signedIn) return
  state.loginBusy = false
  state.loginNotice = ''
  state.loginError = status.error || '自动登录未完成'
  render()
})

void initialize()
