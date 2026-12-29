import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { OrcaWorkerApi } from 'orca/worker'
import { LeetCodeMcpClient } from './mcp'
import type {
  AuthStatus,
  CatalogResponse,
  Language,
  ProblemDetail,
  ProgressEntry,
  RunCaseResult,
  RunResult,
  TutorConfig,
  TutorResponse,
  TutorSelectionResponse
} from './protocol'
import type { CatalogItem, LearningMaterial, ProblemMetadata } from './types'

const SECRET_KEY = 'leetcode.session.v1'
const TUTOR_CONFIG_KEY = 'ai.tutor.config.v1'
const TUTOR_API_KEY_SECRET = 'ai.tutor.apiKey.v1'
const TUTOR_PROMPT_VERSION = '3'
const SELECTION_PROMPT_VERSION = 'selection-v1'
const GRAPHQL_URL = 'https://leetcode.cn/graphql/'
const STUDY_PLAN_URL = 'https://leetcode.cn/studyplan/top-100-liked/'
const ONLINE_RUN_TIMEOUT_MS = 108_000
const COMPANION_EXTENSION_ID = 'ddigcjbgpchmojgepinjbiianihnipin'
const AUTOFILL_TTL_MS = 60_000
const AUTOFILL_MAX_CODE_LENGTH = 200_000

let activeMcp: { session: string; client: LeetCodeMcpClient } | null = null
interface PendingAuth {
  server: Server
  token: string
  expiresAt: number
  timer: NodeJS.Timeout
  completion: Promise<AuthStatus>
  resolveCompletion: (status: AuthStatus) => void
}

let pendingAuth: PendingAuth | null = null
interface PendingAutofillJob {
  slug: string
  language: 'javascript' | 'python3'
  code: string
  targetUrl: string
}
interface PendingAutofill {
  server: Server
  token: string
  expiresAt: number
  timer: NodeJS.Timeout
  job: PendingAutofillJob
}

const pendingAutofills = new Map<string, PendingAutofill>()
let catalogCache: { items: CatalogItem[]; fetchedAt: number } | null = null
const problemCache = new Map<string, ProblemDetail>()
const avatarCache = new Map<string, string>()

interface LeetcodeQuestion {
  questionFrontendId?: string
  translatedTitle?: string
  title?: string
  titleSlug: string
  translatedContent?: string
  content?: string
  difficulty?: string
  hints?: string[]
  topicTags?: Array<{ name?: string; nameTranslated?: string }>
  codeSnippets?: Array<{ langSlug?: string; code?: string }>
  metaData?: string
}

interface SolutionArticleSummary {
  slug?: string
  canSee?: boolean
  topic?: { id?: string | number }
}

interface SolutionArticleDetail {
  title?: string
  content?: string
  slug?: string
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function jsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', le: '≤', ge: '≥', ne: '≠',
    times: '×', divide: '÷', hellip: '…', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’'
  }
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_, number: string) => {
      const code = Number(number)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&([a-z]+);/gi, (entity, name: string) => named[name.toLowerCase()] ?? entity)
}

function htmlToMarkdown(html: string): string {
  const value = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<img[^>]*alt="([^"]*)"[^>]*src="([^"]*)"[^>]*>/gi, '![$1]($2)')
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, body: string) => {
      const text = decodeEntities(body.replace(/<[^>]+>/g, '')).trim()
      return `\n\n\`\`\`text\n${text}\n\`\`\`\n\n`
    })
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, body: string) => `\`${decodeEntities(body.replace(/<[^>]+>/g, '')).trim()}\``)
    .replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<sup[^>]*>([\s\S]*?)<\/sup>/gi, '^($1)')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/li>/gi, '')
    .replace(/<h[1-6][^>]*>/gi, '\n\n### ')
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/(?:div|section|table|thead|tbody|tr)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
  return decodeEntities(value)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .trim()
}

function extractJsonAfter(html: string, marker: string): unknown {
  const markerIndex = html.indexOf(marker)
  if (markerIndex < 0) throw new Error('力扣页面中没有找到热题数据')
  const start = markerIndex + marker.length
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < html.length; index++) {
    const character = html[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') inString = true
    else if (character === '[' || character === '{') depth++
    else if (character === ']' || character === '}') {
      depth--
      if (depth === 0) return JSON.parse(html.slice(start, index + 1))
    }
  }
  throw new Error('热题数据格式不完整')
}

async function fetchTop100(): Promise<CatalogItem[]> {
  const response = await fetch(STUDY_PLAN_URL, {
    headers: { 'user-agent': 'Mozilla/5.0', accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) throw new Error(`力扣页面返回 HTTP ${response.status}`)
  const groups = extractJsonAfter(await response.text(), '"planSubGroups":') as Array<{
    name: string
    questions: Array<{
      questionFrontendId: string
      titleSlug: string
      translatedTitle?: string
      title?: string
      difficulty?: string
      topicTags?: Array<{ nameTranslated?: string; name?: string }>
    }>
  }>
  const items: CatalogItem[] = []
  groups.forEach((group, groupOrder) => {
    group.questions.forEach((question) => {
      items.push({
        id: String(question.questionFrontendId),
        slug: question.titleSlug,
        titleZh: question.translatedTitle || question.title || question.titleSlug,
        titleEn: question.title || question.titleSlug,
        difficulty: ({ EASY: 'Easy', MEDIUM: 'Medium', HARD: 'Hard' } as const)[question.difficulty?.toUpperCase() || ''] || 'Medium',
        group: group.name,
        groupOrder,
        order: items.length + 1,
        tags: (question.topicTags || []).map((tag) => tag.nameTranslated || tag.name || '').filter(Boolean)
      })
    })
  })
  if (items.length !== 100) throw new Error(`力扣返回了 ${items.length} 道题，预期为 100 道`)
  return items
}

function difficultyFromLeetcode(value?: string): CatalogItem['difficulty'] {
  return ({ EASY: 'Easy', MEDIUM: 'Medium', HARD: 'Hard' } as const)[value?.toUpperCase() || ''] || 'Medium'
}

async function fetchQuestion(slug: string): Promise<LeetcodeQuestion> {
  const query = `query questionData($titleSlug: String!) {
    question(titleSlug: $titleSlug) {
      questionFrontendId title translatedTitle titleSlug translatedContent difficulty hints
      topicTags { name slug }
      codeSnippets { langSlug code }
      metaData
    }
  }`
  const response = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://leetcode.cn',
      referer: `https://leetcode.cn/problems/${slug}/`,
      'user-agent': 'Mozilla/5.0'
    },
    body: JSON.stringify({ query, variables: { titleSlug: slug } }),
    signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) throw new Error(`力扣接口返回 HTTP ${response.status}`)
  const payload = (await response.json()) as { data?: { question?: LeetcodeQuestion }; errors?: Array<{ message?: string }> }
  if (!payload.data?.question) throw new Error(payload.errors?.[0]?.message || '力扣没有返回题目详情')
  return payload.data.question
}

function normalizeSession(raw: string): string {
  let value = raw.trim()
  if (value.startsWith('orca-leetcode-session:v1:')) value = value.slice('orca-leetcode-session:v1:'.length).trim()
  if (value.startsWith('{')) {
    try {
      const parsed = JSON.parse(value) as { session?: unknown; leetcodeSession?: unknown }
      value = String(parsed.session || parsed.leetcodeSession || '').trim()
    } catch {
      throw new Error('登录同步内容不是有效的 JSON')
    }
  }
  const cookieMatch = /(?:^|[;\s])LEETCODE_SESSION=([^;\s]+)/.exec(value)
  if (cookieMatch) value = cookieMatch[1]
  value = value.replace(/^LEETCODE_SESSION=/, '').trim()
  if (!value) throw new Error('没有找到 LEETCODE_SESSION 会话')
  if (value.length < 40 || value.length > 8192 || /[\r\n]/.test(value)) throw new Error('LEETCODE_SESSION 格式不正确')
  return value
}

async function storedSession(orca: OrcaWorkerApi): Promise<string | null> {
  const value = await orca.secrets.get(SECRET_KEY)
  return value ? normalizeSession(value) : null
}

async function mcpFor(orca: OrcaWorkerApi): Promise<LeetCodeMcpClient> {
  const session = await storedSession(orca)
  if (!session) throw new Error('请先登录力扣')
  if (activeMcp?.session === session && activeMcp.client.usable) return activeMcp.client
  activeMcp?.client.close()
  const client = new LeetCodeMcpClient(session)
  await client.connect()
  activeMcp = { session, client }
  return client
}

async function proxyAvatar(url: string): Promise<string> {
  if (!url) return ''
  if (url.startsWith('data:image/')) return url
  if (avatarCache.has(url)) return avatarCache.get(url) || ''
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://leetcode.cn/' },
      signal: AbortSignal.timeout(8000)
    })
    const contentType = response.headers.get('content-type')?.split(';')[0] || ''
    if (!response.ok || !contentType.startsWith('image/')) return ''
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > 512_000) return ''
    const dataUrl = `data:${contentType};base64,${buffer.toString('base64')}`
    avatarCache.set(url, dataUrl)
    return dataUrl
  } catch {
    return ''
  }
}

async function parseUserStatus(payload: unknown): Promise<AuthStatus> {
  const record = payload as { status?: { isSignedIn?: boolean; username?: string; avatar?: string } }
  const status = record.status
  if (!status?.isSignedIn) return { signedIn: false, site: 'cn', expired: true }
  return {
    signedIn: true,
    site: 'cn',
    username: status.username || '',
    avatar: await proxyAvatar(status.avatar || '')
  }
}

async function authStatus(orca: OrcaWorkerApi): Promise<AuthStatus> {
  const session = await storedSession(orca).catch(() => null)
  if (!session) return { signedIn: false, site: 'cn' }
  try {
    const client = await mcpFor(orca)
    return await parseUserStatus(await client.callTool('get_user_status', {}, 25_000))
  } catch (error) {
    return { signedIn: false, site: 'cn', error: `验证力扣会话失败：${errorText(error)}` }
  }
}

async function saveSession(orca: OrcaWorkerApi, raw: string): Promise<AuthStatus> {
  const session = normalizeSession(raw)
  activeMcp?.client.close()
  activeMcp = null
  const client = new LeetCodeMcpClient(session)
  try {
    await client.connect()
    const status = await parseUserStatus(await client.callTool('get_user_status', {}, 25_000))
    if (!status.signedIn) throw new Error('会话已过期或未登录力扣')
    await orca.secrets.set(SECRET_KEY, session)
    activeMcp = { session, client }
    return status
  } catch (error) {
    client.close()
    throw error instanceof Error ? error : new Error(String(error))
  }
}

function takePendingAuth(): PendingAuth | null {
  if (!pendingAuth) return null
  const current = pendingAuth
  pendingAuth = null
  clearTimeout(current.timer)
  current.server.close()
  return current
}

function settlePendingAuth(status: AuthStatus): PendingAuth | null {
  const current = pendingAuth
  if (!current) return null
  takePendingAuth()
  current.resolveCompletion(status)
  return current
}

function closePendingAuth(): void {
  settlePendingAuth({ signedIn: false, site: 'cn', error: '登录连接已取消' })
}

function closePendingAutofill(token: string): void {
  const current = pendingAutofills.get(token)
  if (!current) return
  pendingAutofills.delete(token)
  clearTimeout(current.timer)
  current.server.close()
}

function closeAllPendingAutofills(): void {
  for (const token of [...pendingAutofills.keys()]) closePendingAutofill(token)
}

function writeJson(res: import('node:http').ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  })
  res.end(JSON.stringify(payload))
}

function authBridgePage(token: string, port: number): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>连接 Orca × LeetCode</title>
<style>html,body{height:100%;margin:0;background:#0d1016;color:#eef2f7;font:14px system-ui,sans-serif}body{display:grid;place-items:center}.box{text-align:center}.orb{width:64px;height:64px;margin:0 auto 18px;border:1px solid #55627c;border-radius:50%;box-shadow:0 0 34px #315aa955,inset 0 0 18px #315aa966}.orb:after{content:"";display:block;width:18px;height:18px;margin:22px;border-radius:50%;background:#71a7ff;box-shadow:0 0 18px #71a7ff}strong{display:block;margin-bottom:8px;font-size:17px}p{max-width:380px;margin:0;color:#98a6ba;line-height:1.6}</style></head>
<body><div class="box"><div class="orb"></div><strong id="title">正在连接力扣…</strong><p id="detail">正在把一次性连接标识交给 Orca 浏览器扩展</p></div>
<script>
const token=${JSON.stringify(token)},port=${port},extensionId=${JSON.stringify(COMPANION_EXTENSION_ID)};
const title=document.getElementById('title'),detail=document.getElementById('detail');
function missing(message){title.textContent='没有连接到浏览器扩展';detail.textContent=message+'。请重新加载配套扩展后回到 Orca 重试。';void fetch('/extension-missing/'+token,{method:'POST'}).catch(()=>{});}
if(typeof chrome==='undefined'||!chrome.runtime||!chrome.runtime.sendMessage){missing('当前标签页无法访问扩展接口')}
else{chrome.runtime.sendMessage(extensionId,{type:'ORCA_PING'},(ping)=>{if(chrome.runtime.lastError||!ping?.alive){missing(chrome.runtime.lastError?.message||'扩展后台没有响应');return}chrome.runtime.sendMessage(extensionId,{type:'ORCA_CONNECT',token,port},(response)=>{if(chrome.runtime.lastError||!response||!response.accepted){missing(chrome.runtime.lastError?.message||response?.reason||'扩展没有接受请求');return}title.textContent='连接已发送到 Orca';detail.textContent='如果没有自动进入力扣登录页，请回到 Orca 查看连接状态。'})})}
</script></body></html>`
}

function autofillBridgePage(token: string, targetUrl: string): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:"><title>同步代码到力扣</title>
<style>html,body{height:100%;margin:0;background:#0d1016;color:#eef2f7;font:14px system-ui,sans-serif}body{display:grid;place-items:center}.box{max-width:420px;padding:24px;text-align:center}.orb{width:64px;height:64px;margin:0 auto 18px;border:1px solid #55627c;border-radius:50%;box-shadow:0 0 34px #315aa955,inset 0 0 18px #315aa966}.orb:after{content:"";display:block;width:18px;height:18px;margin:22px;border-radius:50%;background:#71a7ff;box-shadow:0 0 18px #71a7ff}strong{display:block;margin-bottom:8px;font-size:17px}p{margin:0;color:#98a6ba;line-height:1.6}</style></head>
<body><div class="box"><div class="orb"></div><strong id="title">正在把代码交给浏览器扩展…</strong><p id="detail">请保持这个标签页打开，稍后会自动进入力扣题目页</p></div>
<script>
const token=${JSON.stringify(token)},extensionId=${JSON.stringify(COMPANION_EXTENSION_ID)},targetUrl=${JSON.stringify(targetUrl)};
const title=document.getElementById('title'),detail=document.getElementById('detail');
let leaving=false,fallbackUrl=targetUrl;
function fallback(message){if(leaving)return;leaving=true;title.textContent='未能自动填入代码';detail.textContent=message+'。正在打开力扣；如果代码没有自动填入，请按 ⌘V 或 Ctrl+V 粘贴。';if(fallbackUrl)setTimeout(function(){location.replace(fallbackUrl)},1800)}
fetch('/job/'+encodeURIComponent(token),{cache:'no-store'}).then(function(response){if(!response.ok)throw new Error('同步链接已失效');return response.json()}).then(function(job){
fallbackUrl=targetUrl+'#orca-autofill='+encodeURIComponent(job.language);
if(typeof chrome==='undefined'||!chrome.runtime||!chrome.runtime.sendMessage){fallback('当前浏览器没有安装 Orca LeetCode Code Fill 扩展');return}
chrome.runtime.sendMessage(extensionId,{type:'ORCA_AUTOFILL',slug:job.slug,language:job.language,code:job.code},function(response){
if(chrome.runtime.lastError||!response||!response.accepted){fallback((chrome.runtime.lastError&&chrome.runtime.lastError.message)||(response&&response.reason)||'扩展没有接收代码');return}
title.textContent='正在打开力扣并填入代码';detail.textContent='扩展已接收代码，马上切换到题目页面。';
})
}).catch(function(error){fallback(error&&error.message?error.message:'代码同步失败')});
</script></body></html>`
}

async function prepareAutofill(input: {
  slug: string
  language: Language
  code: string
}): Promise<{ url: string; expiresAt: number }> {
  const slug = input.slug.trim()
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 120) {
    throw new Error('题目地址不正确')
  }
  const language = input.language === 'python'
    ? 'python3'
    : input.language === 'javascript'
      ? 'javascript'
      : ''
  if (!language) throw new Error('不支持的代码语言')
  if (typeof input.code !== 'string' || !input.code.trim()) throw new Error('没有可同步的代码')
  if (input.code.length > AUTOFILL_MAX_CODE_LENGTH) throw new Error('代码过长，无法自动同步到力扣')

  closeAllPendingAutofills()
  const token = randomBytes(32).toString('base64url')
  const expiresAt = Date.now() + AUTOFILL_TTL_MS
  const targetUrl = `https://leetcode.cn/problems/${slug}/`
  const job: PendingAutofillJob = { slug, language, code: input.code, targetUrl }

  const server = createServer((req, res) => {
    try {
      const requestUrl = new URL(req.url || '/', 'http://127.0.0.1')
      if (req.method !== 'GET') {
        writeJson(res, 405, { error: 'method not allowed' })
        return
      }
      if (requestUrl.pathname === '/bridge') {
        if (requestUrl.searchParams.get('token') !== token) {
          writeJson(res, 404, { error: 'not found' })
          return
        }
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:"
        })
        res.end(autofillBridgePage(token, targetUrl))
        return
      }
      if (requestUrl.pathname === `/job/${token}`) {
        const current = pendingAutofills.get(token)
        if (!current) {
          writeJson(res, 410, { error: '同步链接已失效，请回到 Orca 重试' })
          return
        }
        res.setHeader('connection', 'close')
        writeJson(res, 200, current.job)
        setImmediate(() => closePendingAutofill(token))
        return
      }
      writeJson(res, 404, { error: 'not found' })
    } catch (error) {
      writeJson(res, 400, { error: errorText(error) })
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('无法启动本机代码同步桥接')
  }
  const timer = setTimeout(() => closePendingAutofill(token), AUTOFILL_TTL_MS)
  timer.unref?.()
  server.unref?.()
  pendingAutofills.set(token, { server, token, expiresAt, timer, job })
  return {
    url: `http://127.0.0.1:${address.port}/bridge?token=${token}`,
    expiresAt
  }
}

async function beginAuth(orca: OrcaWorkerApi): Promise<{ url: string; expiresAt: number }> {
  closePendingAuth()
  const token = randomBytes(32).toString('base64url')
  const expiresAt = Date.now() + 120_000
  let resolveCompletion: (status: AuthStatus) => void = () => {}
  const completion = new Promise<AuthStatus>((resolve) => {
    resolveCompletion = resolve
  })
  const server = createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url || '/', 'http://127.0.0.1')
      if (req.method === 'GET' && requestUrl.pathname === '/bridge' && requestUrl.searchParams.get('token') === token) {
        const address = server.address()
        if (!address || typeof address === 'string') {
          writeJson(res, 503, { error: 'bridge unavailable' })
          return
        }
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff'
        })
        res.end(authBridgePage(token, address.port))
        return
      }
      if (req.method === 'POST' && requestUrl.pathname === `/extension-missing/${token}`) {
        const status: AuthStatus = {
          signedIn: false,
          site: 'cn',
          error: '没有连接到配套浏览器扩展。请在扩展管理页重新加载 Orca LeetCode Code Fill 后重试'
        }
        settlePendingAuth(status)
        orca.panels.post('auth.changed', { status })
        res.writeHead(204, { 'cache-control': 'no-store' })
        res.end()
        return
      }
      const origin = req.headers.origin
      if (origin && origin !== 'null' && !/^(?:chrome|moz|safari-web)-extension:\/\//.test(origin)) {
        writeJson(res, 403, { error: 'forbidden origin' })
        return
      }
      if (origin && /^(?:chrome|moz|safari-web)-extension:\/\//.test(origin)) {
        res.setHeader('access-control-allow-origin', origin)
        res.setHeader('vary', 'origin')
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'content-type, x-orca-bridge',
          'access-control-allow-private-network': 'true',
          'access-control-max-age': '60'
        })
        res.end()
        return
      }
      const isConnect = req.url === `/connect/${token}`
      const isStatus = req.url === `/status/${token}`
      if (req.method !== 'POST' || (!isConnect && !isStatus) || req.headers['x-orca-bridge'] !== '1') {
        writeJson(res, 404, { error: 'not found' })
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > 16_384) {
          writeJson(res, 413, { error: 'payload too large' })
          return
        }
        chunks.push(buffer)
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { session?: unknown; state?: unknown }
      if (isStatus) {
        const state = payload.state === 'waiting-cookie' ? 'waiting-cookie' : 'extension-connected'
        orca.log(`login bridge: ${state}`)
        orca.panels.post('auth.changed', {
          status: { signedIn: false, site: 'cn', connectionState: state }
        })
        res.writeHead(204, { 'cache-control': 'no-store' })
        res.end()
        return
      }
      if (typeof payload.session !== 'string') throw new Error('没有收到力扣会话')
      const received = payload.session
      const current = takePendingAuth()
      writeJson(res, 202, { accepted: true })
      void saveSession(orca, received)
        .then((status) => {
          current?.resolveCompletion(status)
          orca.panels.post('auth.changed', { status })
        })
        .catch((error) => {
          const status: AuthStatus = { signedIn: false, site: 'cn', error: `自动登录失败：${errorText(error)}` }
          current?.resolveCompletion(status)
          orca.panels.post('auth.changed', {
            status
          })
        })
    } catch (error) {
      writeJson(res, 400, { error: errorText(error) })
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('无法启动本机登录桥接')
  }
  const timer = setTimeout(() => {
    if (pendingAuth?.token !== token) return
    const status: AuthStatus = { signedIn: false, site: 'cn', error: '登录连接已超时，请重新点击连接开关' }
    settlePendingAuth(status)
    orca.panels.post('auth.changed', { status })
  }, 120_000)
  pendingAuth = { server, token, expiresAt, timer, completion, resolveCompletion }
  return {
    url: `http://127.0.0.1:${address.port}/bridge?token=${token}`,
    expiresAt
  }
}

export function extractFencedCode(markdown: string, language: 'javascript' | 'python'): string {
  const pattern = /```([^\n]*)\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(markdown))) {
    const info = match[1].toLowerCase()
    const matches = language === 'javascript'
      ? /javascript|\bjs\b/.test(info)
      : /python/.test(info)
    if (matches && match[2].trim()) return match[2].trim()
  }
  return ''
}

export function explanationFromArticle(article: SolutionArticleDetail): string {
  const content = (article.content || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^!\[[^\]]*\]\([^)]*\)\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return `${article.title ? `## ${article.title}\n\n` : ''}${content}`
}

async function listSolutionArticles(
  client: LeetCodeMcpClient,
  slug: string,
  tag?: 'javascript' | 'python'
): Promise<SolutionArticleSummary[]> {
  const payload = (await client.callTool('list_problem_solutions', {
    questionSlug: slug,
    limit: 5,
    orderBy: tag ? 'HOT' : 'DEFAULT',
    tagSlugs: tag ? [tag] : []
  }, 25_000)) as { solutionArticles?: { articles?: SolutionArticleSummary[] } }
  return payload.solutionArticles?.articles || []
}

async function getSolutionArticle(client: LeetCodeMcpClient, articleSlug: string): Promise<SolutionArticleDetail> {
  const payload = (await client.callTool('get_problem_solution', { slug: articleSlug }, 25_000)) as {
    solution?: SolutionArticleDetail
  }
  if (!payload.solution) throw new Error('力扣题解内容为空')
  return payload.solution
}

async function languageSolution(
  client: LeetCodeMcpClient,
  slug: string,
  language: 'javascript' | 'python'
): Promise<{ code: string; source: string }> {
  const articles = (await listSolutionArticles(client, slug, language)).filter((article) => article.canSee !== false && article.slug)
  for (const summary of articles.slice(0, 3)) {
    const article = await getSolutionArticle(client, summary.slug!)
    const code = extractFencedCode(article.content || '', language)
    if (code) {
      const topicId = summary.topic?.id ? `/${summary.topic.id}` : ''
      return { code, source: `https://leetcode.cn/problems/${slug}/solutions${topicId}/${summary.slug}` }
    }
  }
  return { code: '', source: `https://leetcode.cn/problems/${slug}/solutions/` }
}

async function onlineLearningMaterial(client: LeetCodeMcpClient, slug: string): Promise<LearningMaterial> {
  const generalArticles = (await listSolutionArticles(client, slug)).filter((article) => article.canSee !== false && article.slug)
  const general = generalArticles[0]
  let explanation = '这道题暂时没有可读取的力扣公开题解。'
  let defaultSource = `https://leetcode.cn/problems/${slug}/solutions/`
  let generalCode = ''
  if (general?.slug) {
    const article = await getSolutionArticle(client, general.slug)
    explanation = explanationFromArticle(article)
    generalCode = article.content || ''
    const topicId = general.topic?.id ? `/${general.topic.id}` : ''
    defaultSource = `https://leetcode.cn/problems/${slug}/solutions${topicId}/${general.slug}`
  }
  let javascript = extractFencedCode(generalCode, 'javascript')
  let python = extractFencedCode(generalCode, 'python')
  let source = defaultSource
  const jobs: Array<Promise<void>> = []
  if (!javascript) {
    jobs.push(languageSolution(client, slug, 'javascript').then((result) => {
      javascript = result.code
    }))
  }
  if (!python) {
    jobs.push(languageSolution(client, slug, 'python').then((result) => {
      python = result.code
    }))
  }
  await Promise.allSettled(jobs)
  if (!javascript && !python) source = defaultSource
  return { explanation, javascript, python, source }
}

interface StoredTutorConfig {
  provider: TutorConfig['provider']
  baseUrl: string
  model: string
}

interface GeneratedTutor {
  explanation: string
  javascript: string
  python: string
}

const TUTOR_PRESETS: Record<Exclude<TutorConfig['provider'], 'custom'>, { baseUrl: string; model: string }> = {
  deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' }
}

async function readTutorConfig(orca: OrcaWorkerApi): Promise<TutorConfig> {
  const stored = await orca.storage.get(TUTOR_CONFIG_KEY)
  const config = stored && typeof stored === 'object' && !Array.isArray(stored)
    ? (stored as unknown as StoredTutorConfig)
    : { provider: 'deepseek' as const, ...TUTOR_PRESETS.deepseek }
  const apiKey = await orca.secrets.get(TUTOR_API_KEY_SECRET)
  const hasKey = Boolean(apiKey)
  return {
    provider: config.provider || 'deepseek',
    baseUrl: config.baseUrl || TUTOR_PRESETS.deepseek.baseUrl,
    model: config.model || TUTOR_PRESETS.deepseek.model,
    hasKey,
    configured: Boolean(config.baseUrl && config.model && (hasKey || config.provider === 'custom'))
  }
}

async function saveTutorConfig(
  orca: OrcaWorkerApi,
  input: { provider: TutorConfig['provider']; baseUrl: string; model: string; apiKey?: string }
): Promise<TutorConfig> {
  let baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
  let model = input.model.trim()
  if (input.provider !== 'custom') {
    const preset = TUTOR_PRESETS[input.provider]
    baseUrl = baseUrl || preset.baseUrl
    model = model || preset.model
  }
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    throw new Error('AI 接口地址不正确')
  }
  const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !localHttp) throw new Error('AI 接口必须使用 HTTPS；本机 localhost 可使用 HTTP')
  if (!model) throw new Error('请填写模型名称')
  const apiKey = input.apiKey?.trim()
  if (apiKey) await orca.secrets.set(TUTOR_API_KEY_SECRET, apiKey)
  const stored: StoredTutorConfig = { provider: input.provider, baseUrl, model }
  await orca.storage.set(
    TUTOR_CONFIG_KEY,
    stored as unknown as Parameters<OrcaWorkerApi['storage']['set']>[1]
  )
  return readTutorConfig(orca)
}

function stripOuterFence(value: string): string {
  const trimmed = value.trim()
  const fenced = /^```(?:json|javascript|js|python|py)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed)
  return fenced ? fenced[1].trim() : trimmed
}

export function parseTutorResponse(content: string): GeneratedTutor {
  let text = stripOuterFence(content)
  if (!text.startsWith('{')) {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) text = text.slice(start, end + 1)
  }
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error('AI 导师返回内容不是有效 JSON')
  }
  const explanation = String(parsed.explanation || '').trim()
  const javascript = stripOuterFence(String(parsed.javascript || ''))
  const python = stripOuterFence(String(parsed.python || ''))
  if (explanation.length < 80) throw new Error('AI 导师没有返回完整的白话讲解')
  if (!javascript || !python) throw new Error('AI 导师没有返回完整的 JavaScript/Python 答案')
  return { explanation, javascript, python }
}

async function chatCompletion(
  config: StoredTutorConfig,
  apiKey: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
): Promise<string> {
  const endpoint = /\/chat\/completions$/.test(config.baseUrl)
    ? config.baseUrl
    : `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const request = async (withJsonMode: boolean): Promise<Response> =>
    fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: 0.2,
        max_tokens: 4096,
        ...(withJsonMode ? { response_format: { type: 'json_object' } } : {})
      }),
      signal: AbortSignal.timeout(55_000)
    })

  let response = await request(true)
  if (!response.ok && response.status === 400) response = await request(false)
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500)
    throw new Error(`AI 接口返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`)
  }
  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>
  }
  const content = payload.choices?.[0]?.message?.content
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => part.text || '').join('')
      : ''
  if (!text.trim()) throw new Error('AI 接口没有返回内容')
  return text
}

export const TUTOR_SYSTEM_PROMPT = `你是一位特别会“把人讲懂”的算法启蒙导师。只讲题目约束下时间复杂度和空间复杂度最优的方案，绝不先用暴力解法铺垫。

讲解必须像在纸上边画边讲，遵守这些硬要求：
1. 全文控制在约 700～1100 个中文字符，最多 1300 字。每段最多两句，宁可少说，不要写成教科书。
2. 先找一个贴切的生活场景、游戏画面或位置图来解释，让读者在脑中看到一个具体画面；不要只抽象地说“维护一个状态”。
3. “小例子走一遍”必须做成真正的视觉走查：首选 Markdown 表格（列为“步骤 / 现在看到 / 小本子或队伍的变化 / 得到什么”）；空间过程可用 \`\`\`text 位置图或箭头图。禁止只用普通项目符号列表罗列步骤。
4. 全文必须用 **加粗** 标出 3～6 个真正关键的理解点，不能整段加粗；至少加入两处 \`> **关键理解：……**\` 引用提示，分别强调“为什么这样做”和“容易错在哪里”。
5. 变量或数据结构尽量用有含义的日常名字解释，例如“小本子”“当前累计位置”“已经见过的配对”。
6. 遇到“哈希表、单调栈、动态规划、状态转移、不变量”等术语时，先用白话解释它在这道题里到底代表什么；能不用就不用。
7. 只给这一种最优算法，不给备选方案，不复述题目，不贴社区题解，不讲无关背景。
8. Markdown 固定使用六个小标题：一句话看懂、先看这个画面、跟着走一遍、小例子走一遍、为什么它是最优的、复杂度。
9. “复杂度”只需各一行，并用一句白话解释原因。

风格参考（只模仿这种讲法，不要复用内容）：
“把它想成记录走过的位置。走到位置 10 时，只要回头找以前有没有到过位置 5；因为 10 - 5 = 5，从位置 5 到位置 10 中间走过的路正好就是答案。”

这份讲解只负责让读者真正理解的“最优方案”。同时给出与讲解完全对应的 JavaScript 和 Python 3 LeetCode 答案。代码必须保留题目模板要求的函数名或类名，直接可运行，注释简短。只返回 JSON 对象：{"explanation":"Markdown 讲解","javascript":"完整代码","python":"完整代码"}。`

function tutorMessages(detail: ProblemDetail): Array<{ role: 'system' | 'user'; content: string }> {
  return [
    {
      role: 'system',
      content: TUTOR_SYSTEM_PROMPT
    },
    {
      role: 'user',
      content: `题目：${detail.id}. ${detail.titleZh}（${detail.titleEn}）\n\n题目描述：\n${detail.statement.slice(0, 18_000)}\n\nJavaScript 模板：\n${detail.starterJavascript}\n\nPython 模板：\n${detail.starterPython}`
    }
  ]
}

async function validateTutorCode(
  client: LeetCodeMcpClient,
  slug: string,
  language: 'javascript' | 'python3',
  code: string
): Promise<{ passed: boolean; unavailable?: boolean; message: string }> {
  try {
    const payload = await client.callTool('run_code', {
      titleSlug: slug,
      lang: language,
      typedCode: code,
      timeoutMs: 24_000,
      pollIntervalMs: 750
    }, 28_000)
    const result = normalizeOnlineResult(payload, 'run')
    return { passed: result.passed, message: result.message || result.status || '未通过' }
  } catch (error) {
    const message = errorText(error)
    const unavailable = /\b429\b|rate.?limit|timed? out|timeout|fetch failed|ECONN|not authenticated|HTTP 5\d\d/i.test(message)
    return { passed: false, unavailable, message }
  }
}

async function generateTutorMaterial(orca: OrcaWorkerApi, slug: string): Promise<TutorResponse> {
  const status = await readTutorConfig(orca)
  if (!status.configured) return { configured: false }
  const stored = await orca.storage.get(TUTOR_CONFIG_KEY)
  const config = stored && typeof stored === 'object' && !Array.isArray(stored)
    ? (stored as unknown as StoredTutorConfig)
    : { provider: 'deepseek' as const, ...TUTOR_PRESETS.deepseek }
  const apiKey = (await orca.secrets.get(TUTOR_API_KEY_SECRET)) || ''
  const cacheKey = `ai.tutor.v${TUTOR_PROMPT_VERSION}.${slug}.${encodeURIComponent(config.model)}`
  const cached = await orca.storage.get(cacheKey)
  if (cached && typeof cached === 'object' && !Array.isArray(cached)) {
    const material = cached as unknown as LearningMaterial
    if (material.explanation && material.javascript && material.python) {
      return { configured: true, material, model: config.model, cached: true }
    }
  }

  const detail = await problemDetail(orca, slug)
  const messages = tutorMessages(detail)
  const first = await chatCompletion(config, apiKey, messages)
  let generated = parseTutorResponse(first)
  const client = await mcpFor(orca)
  const validateBoth = async (candidate: GeneratedTutor) => {
    const javascript = await validateTutorCode(client, slug, 'javascript', candidate.javascript)
    if (javascript.unavailable) {
      return {
        javascript,
        python: { passed: false, unavailable: true, message: '力扣校验限流，已跳过第二次校验' }
      }
    }
    const python = await validateTutorCode(client, slug, 'python3', candidate.python)
    return { javascript, python }
  }
  const failedMessages = (checks: Awaited<ReturnType<typeof validateBoth>>): string[] => {
    const messages: string[] = []
    if (!checks.javascript.passed && !checks.javascript.unavailable) {
      messages.push(`JavaScript=${checks.javascript.message}`)
    }
    if (!checks.python.passed && !checks.python.unavailable) {
      messages.push(`Python=${checks.python.message}`)
    }
    return messages
  }
  let checks = await validateBoth(generated)
  let failures = failedMessages(checks)

  if (failures.length) {
    const repair = await chatCompletion(config, apiKey, [
      ...messages,
      { role: 'assistant', content: first },
      {
        role: 'user',
        content: `力扣公开样例自动校验失败：${failures.join('；')}。请修正代码并重新返回完整 JSON，explanation 也必须与修正后的最优方案一致，不要只返回补丁。`
      }
    ])
    generated = parseTutorResponse(repair)
    checks = await validateBoth(generated)
    failures = failedMessages(checks)
    if (failures.length) throw new Error(`AI 导师答案仍未通过力扣公开样例：${failures.join('；')}`)
  }
  const validationUnavailable = checks.javascript.unavailable || checks.python.unavailable

  const material: LearningMaterial = {
    ...generated,
    source: '',
    origin: 'ai-tutor',
    model: config.model,
    validation: validationUnavailable ? 'unavailable' : 'passed'
  }
  await orca.storage.set(
    cacheKey,
    material as unknown as Parameters<OrcaWorkerApi['storage']['set']>[1]
  )
  return { configured: true, material, model: config.model, cached: false }
}

export function parseSelectionExplanation(content: string): string {
  let text = stripOuterFence(content)
  if (!text.startsWith('{')) {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) text = text.slice(start, end + 1)
  }
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error('AI 老师返回内容不是有效 JSON')
  }
  const explanation = String(parsed.explanation || '').trim()
  if (explanation.length < 20) throw new Error('AI 老师没有返回有效的代码段讲解')
  return explanation
}

async function explainSelectedCode(
  orca: OrcaWorkerApi,
  input: { slug: string; selectedCode: string; contextCode: string; language: Language }
): Promise<TutorSelectionResponse> {
  const status = await readTutorConfig(orca)
  if (!status.configured) throw new Error('请先配置 AI 导师')
  const selectedCode = input.selectedCode.trim().slice(0, 5000)
  const contextCode = input.contextCode.trim().slice(0, 14_000)
  if (!selectedCode) throw new Error('请先选择一段代码')
  const stored = await orca.storage.get(TUTOR_CONFIG_KEY)
  const config = stored && typeof stored === 'object' && !Array.isArray(stored)
    ? (stored as unknown as StoredTutorConfig)
    : { provider: 'deepseek' as const, ...TUTOR_PRESETS.deepseek }
  const apiKey = (await orca.secrets.get(TUTOR_API_KEY_SECRET)) || ''
  const digest = createHash('sha256')
    .update(`${SELECTION_PROMPT_VERSION}\n${config.model}\n${input.slug}\n${selectedCode}`)
    .digest('hex')
    .slice(0, 28)
  const cacheKey = `ai.selection.v1.${input.slug}.${encodeURIComponent(config.model)}.${digest}`
  const cached = await orca.storage.get(cacheKey)
  if (typeof cached === 'string' && cached.trim()) {
    return { explanation: cached, model: config.model, cached: true }
  }

  const response = await chatCompletion(config, apiKey, [
    {
      role: 'system',
      content: `你是一位会用生活画面讲代码的老师。只解释用户选中的这一小段代码，不重讲整道题，不生成或修改完整答案，也不要把代码逐行翻译。

硬要求：
1. 全文 150～300 个中文字符，最多 380 字；最多三段，每段一两句。
2. 第一句直接说这段代码此刻在做什么。
3. 必须用一个贴切的生活化小故事或画面说明为什么这样做；不要堆术语。
4. 最后用 \`> **关键理解：……**\` 点出这一小段真正重要的原因或容易错的地方。
5. 可以加粗 1～2 个关键词；不要标题、长列表、复杂度分析或无关背景。
6. 只返回 JSON：{"explanation":"简短 Markdown 讲解"}。`
    },
    {
      role: 'user',
      content: `题目：${input.slug}\n语言：${input.language === 'python' ? 'Python 3' : 'JavaScript'}\n\n选中的代码：\n${selectedCode}\n\n它所在的完整答案：\n${contextCode}`
    }
  ])
  const explanation = parseSelectionExplanation(response)
  await orca.storage.set(cacheKey, explanation)
  return { explanation, model: config.model, cached: false }
}

async function problemDetail(orca: OrcaWorkerApi, slug: string): Promise<ProblemDetail> {
  const cached = problemCache.get(slug)
  if (cached) return cached
  const question = await fetchQuestion(slug)
  const snippets = Object.fromEntries((question.codeSnippets || []).map((snippet) => [snippet.langSlug || '', snippet.code || '']))
  const metadata = question.metaData ? (JSON.parse(question.metaData) as ProblemMetadata) : ({} as ProblemMetadata)
  const summary = catalogCache?.items.find((item) => item.slug === slug)
  const learning: LearningMaterial = {
    explanation: '',
    javascript: '',
    python: '',
    source: '',
    origin: 'ai-tutor'
  }
  const detail: ProblemDetail = {
    id: summary?.id || String(question.questionFrontendId || ''),
    slug,
    titleZh: question.translatedTitle || summary?.titleZh || question.title || slug,
    titleEn: question.title || summary?.titleEn || slug,
    difficulty: summary?.difficulty || difficultyFromLeetcode(question.difficulty),
    group: summary?.group || '力扣题库',
    tags: (question.topicTags || []).map((tag) => tag.name || '').filter(Boolean),
    statement: htmlToMarkdown(question.translatedContent || ''),
    hints: question.hints || [],
    starterJavascript: snippets.javascript || '',
    starterPython: snippets.python3 || snippets.python || '',
    metadata,
    learning,
    sourceUrl: `https://leetcode.cn/problems/${slug}/`,
    loadedFrom: 'live',
    notice: undefined
  }
  problemCache.set(slug, detail)
  return detail
}

function durationMilliseconds(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value)
  const match = /(\d+(?:\.\d+)?)\s*ms/i.exec(String(value || ''))
  return match ? Math.round(Number(match[1])) : 0
}

export function normalizeOnlineResult(payload: unknown, judge: 'run' | 'submit'): RunResult {
  const record = payload as Record<string, unknown>
  const check = (record.check && typeof record.check === 'object' ? record.check : record) as Record<string, unknown>
  const statusCode = Number(check.status_code)
  const compare = typeof check.compare_result === 'string' ? check.compare_result : ''
  const passed =
    check.correct_answer === true ||
    statusCode === 10 ||
    (compare.length > 0 && /^1+$/.test(compare) && check.run_success !== false)
  const expected = check.expected_code_answer ?? check.expected_output ?? check.expected_code_output
  const actual = check.code_answer ?? check.std_output_list ?? check.full_code_output
  const total = Math.max(1, Number(check.total_testcases) || (Array.isArray(expected) ? expected.length : 1))
  const passedCount = Number.isFinite(Number(check.total_correct))
    ? Number(check.total_correct)
    : passed
      ? total
      : 0
  const runtime = check.runtime ?? check.status_runtime
  const memory = check.memory
  const status = String(check.status_msg || check.state || (passed ? 'Accepted' : 'Finished'))
  const runError = check.compile_error || check.runtime_error || check.error
  const caseResult: RunCaseResult = {
    index: 0,
    input: judge === 'submit' ? '力扣线上正式提交 · 完整隐藏测试集' : '力扣线上运行 · 服务端测试输入',
    expected,
    actual,
    passed,
    error: runError ? String(runError) : undefined
  }
  return {
    passed,
    passedCount,
    total,
    durationMs: durationMilliseconds(runtime),
    cases: [caseResult],
    message: status,
    stderr: check.std_output ? String(check.std_output) : undefined,
    judge,
    source: 'leetcode-online',
    runtime: runtime == null ? undefined : String(runtime),
    memory: memory == null ? undefined : String(memory),
    status
  }
}

async function officialProgress(client: LeetCodeMcpClient): Promise<Record<string, ProgressEntry>> {
  const payload = (await client.callTool('get_problem_progress', { offset: 0, limit: 200 }, 30_000)) as {
    questions?: { questions?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>
  }
  const questions = Array.isArray(payload.questions)
    ? payload.questions
    : Array.isArray(payload.questions?.questions)
      ? payload.questions.questions
      : []
  const progress: Record<string, ProgressEntry> = {}
  for (const question of questions) {
    const slug = String(question.titleSlug || '')
    if (!slug) continue
    const passed = String(question.questionStatus || '').toUpperCase() === 'SOLVED'
    const submittedAt = Number(question.lastSubmittedAt)
    progress[slug] = {
      attempts: Number(question.numSubmitted) || 0,
      passed,
      passedCount: passed ? 1 : 0,
      total: 1,
      updatedAt: Number.isFinite(submittedAt) ? (submittedAt > 10_000_000_000 ? submittedAt : submittedAt * 1000) : Date.now()
    }
  }
  return progress
}

function validateRunInput(input: { slug: string; language: Language; code: string }): void {
  if (!/^[a-z0-9-]+$/.test(input.slug)) throw new Error('题目标识不正确')
  if (input.language !== 'javascript' && input.language !== 'python') throw new Error('只支持 JavaScript 和 Python 3')
  if (!input.code.trim()) throw new Error('请先编写代码')
  if (input.code.length > 200_000) throw new Error('代码超过 200 KB')
}

async function runOnline(orca: OrcaWorkerApi, input: { slug: string; language: Language; code: string }, judge: 'run' | 'submit'): Promise<RunResult> {
  validateRunInput(input)
  const client = await mcpFor(orca)
  const toolArgs = {
    titleSlug: input.slug,
    lang: input.language === 'python' ? 'python3' : 'javascript',
    typedCode: input.code,
    timeoutMs: ONLINE_RUN_TIMEOUT_MS,
    pollIntervalMs: 1000
  }
  const payload = judge === 'submit'
    ? await client.callTool('submit_solution', toolArgs, ONLINE_RUN_TIMEOUT_MS + 8000)
    : await client.callTool('run_code', toolArgs, ONLINE_RUN_TIMEOUT_MS + 8000)
  const result = jsonValue(normalizeOnlineResult(payload, judge))
  if (judge === 'submit' && result.passed) {
    try {
      orca.panels.post('progress.changed', { progress: await officialProgress(client) })
    } catch {
      // The submission result is still valid if progress refresh is temporarily unavailable.
    }
  }
  return result
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('auth.status', async () => authStatus(orca))

  orca.panels.handle('auth.save', async ({ session }) => saveSession(orca, session))

  orca.panels.handle('auth.begin', async () => beginAuth(orca))

  orca.panels.handle('auth.wait', async () => {
    const current = pendingAuth
    if (!current) return { signedIn: false, site: 'cn', error: '没有进行中的登录连接' } satisfies AuthStatus
    return jsonValue(await current.completion)
  })

  orca.panels.handle('auth.cancel', async () => {
    closePendingAuth()
    return { ok: true } as const
  })

  orca.panels.handle('auth.logout', async () => {
    closePendingAuth()
    activeMcp?.client.close()
    activeMcp = null
    await orca.secrets.delete(SECRET_KEY)
    catalogCache = null
    problemCache.clear()
    return { ok: true } as const
  })

  orca.panels.handle('catalog.list', async () => {
    if (catalogCache && Date.now() - catalogCache.fetchedAt < 5 * 60_000) {
      return { items: catalogCache.items, source: 'cache', fetchedAt: catalogCache.fetchedAt } satisfies CatalogResponse
    }
    const items = await fetchTop100()
    catalogCache = { items, fetchedAt: Date.now() }
    return { items, source: 'live', fetchedAt: catalogCache.fetchedAt } satisfies CatalogResponse
  })

  orca.panels.handle('catalog.refresh', async () => {
    try {
      const items = await fetchTop100()
      catalogCache = { items, fetchedAt: Date.now() }
      return { items, source: 'live', fetchedAt: catalogCache.fetchedAt } satisfies CatalogResponse
    } catch (error) {
      if (catalogCache) {
        return {
          items: catalogCache.items,
          source: 'cache',
          fetchedAt: catalogCache.fetchedAt,
          notice: `刷新失败，继续使用本次会话已获取的题单：${errorText(error)}`
        } satisfies CatalogResponse
      }
      throw error
    }
  })

  orca.panels.handle('problem.get', async ({ slug }) => jsonValue(await problemDetail(orca, slug)))

  orca.panels.handle('progress.list', async () => officialProgress(await mcpFor(orca)))

  orca.panels.handle('tutor.config.get', async () => jsonValue(await readTutorConfig(orca)))

  orca.panels.handle('tutor.config.save', async (input) => jsonValue(await saveTutorConfig(orca, input)))

  orca.panels.handle('tutor.get', async ({ slug }) => jsonValue(await generateTutorMaterial(orca, slug)))

  orca.panels.handle('tutor.explainSelection', async (input) => jsonValue(await explainSelectedCode(orca, input)))

  orca.panels.handle('practice.run', async (input) => runOnline(orca, input, 'run'))

  orca.panels.handle('practice.submit', async (input) => runOnline(orca, input, 'submit'))

  orca.panels.handle('practice.prepareAutofill', async (input) => jsonValue(await prepareAutofill(input)))

  orca.log('LeetCode Practice 2.0 ready: online catalog, solutions, run, and submit via LeetCode MCP.')
}

export async function deactivate(): Promise<void> {
  closePendingAuth()
  closeAllPendingAutofills()
  activeMcp?.client.close()
  activeMcp = null
}
