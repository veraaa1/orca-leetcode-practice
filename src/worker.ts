import { randomBytes } from 'node:crypto'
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
  RunResult
} from './protocol'
import type { CatalogItem, LearningMaterial, ProblemMetadata } from './types'

const SECRET_KEY = 'leetcode.session.v1'
const GRAPHQL_URL = 'https://leetcode.cn/graphql/'
const STUDY_PLAN_URL = 'https://leetcode.cn/studyplan/top-100-liked/'
const ONLINE_RUN_TIMEOUT_MS = 108_000
const AUTH_EXTENSION_ID = 'ddigcjbgpchmojgepinjbiianihnipin'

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
const token=${JSON.stringify(token)},port=${port},extensionId=${JSON.stringify(AUTH_EXTENSION_ID)};
const title=document.getElementById('title'),detail=document.getElementById('detail');
function missing(message){title.textContent='没有连接到浏览器扩展';detail.textContent=message+'。请重新加载配套扩展后回到 Orca 重试。';void fetch('/extension-missing/'+token,{method:'POST'}).catch(()=>{});}
if(typeof chrome==='undefined'||!chrome.runtime||!chrome.runtime.sendMessage){missing('当前标签页无法访问扩展接口')}
else{chrome.runtime.sendMessage(extensionId,{type:'ORCA_PING'},(ping)=>{if(chrome.runtime.lastError||!ping?.alive){missing(chrome.runtime.lastError?.message||'扩展后台没有响应');return}chrome.runtime.sendMessage(extensionId,{type:'ORCA_CONNECT',token,port},(response)=>{if(chrome.runtime.lastError||!response||!response.accepted){missing(chrome.runtime.lastError?.message||response?.reason||'扩展没有接受请求');return}title.textContent='连接已发送到 Orca';detail.textContent='如果没有自动进入力扣登录页，请回到 Orca 查看连接状态。'})})}
</script></body></html>`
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

async function problemDetail(orca: OrcaWorkerApi, slug: string): Promise<ProblemDetail> {
  const cached = problemCache.get(slug)
  if (cached) return cached
  const client = await mcpFor(orca)
  const question = await fetchQuestion(slug)
  const snippets = Object.fromEntries((question.codeSnippets || []).map((snippet) => [snippet.langSlug || '', snippet.code || '']))
  const metadata = question.metaData ? (JSON.parse(question.metaData) as ProblemMetadata) : ({} as ProblemMetadata)
  const summary = catalogCache?.items.find((item) => item.slug === slug)
  let learning: LearningMaterial
  let learningNotice = ''
  try {
    learning = await onlineLearningMaterial(client, slug)
  } catch (error) {
    learning = {
      explanation: '力扣题解暂时无法读取。题目描述、编辑器和在线运行仍可使用。',
      javascript: '',
      python: '',
      source: `https://leetcode.cn/problems/${slug}/solutions/`
    }
    learningNotice = `题解加载失败：${errorText(error)}`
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
    notice: learningNotice || undefined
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

  orca.panels.handle('practice.run', async (input) => runOnline(orca, input, 'run'))

  orca.panels.handle('practice.submit', async (input) => runOnline(orca, input, 'submit'))

  orca.log('LeetCode Practice 2.0 ready: online catalog, solutions, run, and submit via LeetCode MCP.')
}

export async function deactivate(): Promise<void> {
  closePendingAuth()
  activeMcp?.client.close()
  activeMcp = null
}
