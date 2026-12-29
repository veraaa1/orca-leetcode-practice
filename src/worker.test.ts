import { fileURLToPath } from 'node:url'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as workerModule from './worker'
import type { AuthStatus } from './protocol'

const fakeMcp = fileURLToPath(new URL('./test/fake-leetcode-mcp.mjs', import.meta.url))
const validSession = 'fake-valid-session-cookie-value-12345678901234567890'

test('authenticates through MCP and runs/submits online without non-JSON fields', async () => {
  const previous = process.env.LEETCODE_MCP_NPX
  process.env.LEETCODE_MCP_NPX = fakeMcp
  const host = mockHost({ storage: {}, secrets: {} })
  const worker = await mountWorker(workerModule, { host })
  try {
    assert.deepEqual(await worker.request('auth.status', undefined), { signedIn: false, site: 'cn' })

    const bridge = await worker.request('auth.begin', undefined)
    const bridgeUrl = new URL(bridge.url)
    const token = bridgeUrl.searchParams.get('token')
    const port = bridgeUrl.port
    assert.ok(token)
    assert.ok(port)
    const bridgePage = await (await fetch(bridge.url)).text()
    assert.match(bridgePage, /ORCA_CONNECT/)
    assert.match(bridgePage, /ddigcjbgpchmojgepinjbiianihnipin/)
    const waiting = worker.request('auth.wait', undefined)
    const preflight = await fetch(`http://127.0.0.1:${port}/connect/${token}`, {
      method: 'OPTIONS',
      headers: {
        origin: 'chrome-extension://test-extension',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-orca-bridge'
      }
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'chrome-extension://test-extension')
    assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true')
    const status = await fetch(`http://127.0.0.1:${port}/status/${token}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-orca-bridge': '1',
        origin: 'chrome-extension://test-extension'
      },
      body: JSON.stringify({ state: 'extension-connected' })
    })
    assert.equal(status.status, 204)
    const rejected = await fetch(`http://127.0.0.1:${port}/connect/${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-orca-bridge': '1', origin: 'https://example.com' },
      body: JSON.stringify({ session: validSession })
    })
    assert.equal(rejected.status, 403)
    const callback = await fetch(`http://127.0.0.1:${port}/connect/${token}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-orca-bridge': '1',
        origin: 'chrome-extension://test-extension'
      },
      body: JSON.stringify({ session: validSession })
    })
    assert.equal(callback.status, 202)
    for (let index = 0; index < 50 && !worker.posts.some((post) => {
      const payload = post.payload as { status?: AuthStatus } | undefined
      return post.event === 'auth.changed' && payload?.status?.signedIn === true
    }); index++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(worker.posts.some((post) => {
      const payload = post.payload as { status?: AuthStatus } | undefined
      return post.event === 'auth.changed' && payload?.status?.connectionState === 'extension-connected'
    }))
    const changed = worker.posts.filter((post) => post.event === 'auth.changed').at(-1)
    const auth = (changed?.payload as { status: AuthStatus } | undefined)?.status
    assert.deepEqual(await waiting, auth)
    assert.deepEqual(auth, {
      signedIn: true,
      site: 'cn',
      username: 'orca-tester',
      avatar: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxIiBoZWlnaHQ9IjEiPjwvc3ZnPg=='
    })
    assert.equal(host.data().secrets['leetcode.session.v1'], validSession)

    const run = await worker.request('practice.run', {
      slug: 'two-sum',
      language: 'javascript',
      code: 'var twoSum = function(nums, target) { return [0, 1] }'
    })
    assert.equal(run.passed, true)
    assert.equal(run.judge, 'run')
    assert.equal(run.source, 'leetcode-online')
    assert.equal(run.runtime, '3 ms')
    assert.deepEqual(JSON.parse(JSON.stringify(run)), run)

    const submitted = await worker.request('practice.submit', {
      slug: 'two-sum',
      language: 'python',
      code: 'class Solution:\n    def twoSum(self, nums, target):\n        return [0, 1]'
    })
    assert.equal(submitted.passed, true)
    assert.equal(submitted.judge, 'submit')
    assert.equal(worker.posts.at(-1)?.event, 'progress.changed')

    const progress = await worker.request('progress.list', undefined)
    assert.equal(progress['two-sum'].passed, true)
    assert.equal(progress['two-sum'].attempts, 2)

    assert.deepEqual(await worker.request('auth.logout', undefined), { ok: true })
    assert.equal(host.data().secrets['leetcode.session.v1'], undefined)
    assert.deepEqual(worker.refusals, [])
  } finally {
    if (previous === undefined) delete process.env.LEETCODE_MCP_NPX
    else process.env.LEETCODE_MCP_NPX = previous
    await worker.deactivate()
  }
})

test('rejects an invalid session before starting an MCP process', async () => {
  const worker = await mountWorker(workerModule, { host: mockHost({ storage: {}, secrets: {} }) })
  try {
    await assert.rejects(() => worker.request('auth.save', { session: 'too-short' }), /格式不正确/)
    assert.equal(Object.keys(worker.host.data().secrets).length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('prepares a one-time local autofill bridge without exposing code in the URL or HTML', async () => {
  const worker = await mountWorker(workerModule, { host: mockHost({ storage: {}, secrets: {} }) })
  try {
    const code = 'class Solution:\n    def twoSum(self, nums, target):\n        return [0, 1]'
    const bridge = await worker.request('practice.prepareAutofill', {
      slug: 'two-sum',
      language: 'python',
      code
    })
    const bridgeUrl = new URL(bridge.url)
    const token = bridgeUrl.searchParams.get('token')
    assert.equal(bridgeUrl.hostname, '127.0.0.1')
    assert.equal(bridgeUrl.pathname, '/bridge')
    assert.ok(token)
    assert.equal(bridgeUrl.toString().includes('class Solution'), false)

    const page = await (await fetch(bridge.url)).text()
    assert.match(page, /ORCA_AUTOFILL/)
    assert.match(page, /ddigcjbgpchmojgepinjbiianihnipin/)
    assert.match(page, /https:\/\/leetcode\.cn\/problems\/two-sum\//)
    assert.equal(page.includes('class Solution'), false)
    const inlineScript = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1]
    assert.ok(inlineScript)
    let parseError: unknown = null
    try {
      new Function(inlineScript)
    } catch (error) {
      parseError = error
    }
    assert.equal(parseError, null)

    const jobResponse = await fetch(`http://127.0.0.1:${bridgeUrl.port}/job/${token}`)
    assert.equal(jobResponse.status, 200)
    assert.deepEqual(await jobResponse.json(), {
      slug: 'two-sum',
      language: 'python3',
      code,
      targetUrl: 'https://leetcode.cn/problems/two-sum/'
    })

    await assert.rejects(
      () => worker.request('practice.prepareAutofill', {
        slug: '../invalid',
        language: 'javascript',
        code: 'const x = 1'
      }),
      /题目地址不正确/
    )
  } finally {
    await worker.deactivate()
  }
})

test('maps online compile and runtime failures to a displayable submission result', () => {
  const result = workerModule.normalizeOnlineResult(
    {
      check: {
        state: 'SUCCESS',
        status_code: 15,
        status_msg: 'Runtime Error',
        run_success: false,
        runtime_error: 'IndexError: list index out of range'
      }
    },
    'submit'
  )
  assert.equal(result.passed, false)
  assert.equal(result.judge, 'submit')
  assert.equal(result.source, 'leetcode-online')
  assert.match(result.cases[0].error || '', /IndexError/)
})

test('extracts the requested language and a code-free explanation from online articles', () => {
  const markdown = [
    '## 方法一',
    '',
    '先解释算法。',
    '',
    '```JavaScript',
    'var solve = (x) => x',
    '```',
    '',
    '```Python3',
    'def solve(x): return x',
    '```'
  ].join('\n')
  assert.equal(workerModule.extractFencedCode(markdown, 'javascript'), 'var solve = (x) => x')
  assert.equal(workerModule.extractFencedCode(markdown, 'python'), 'def solve(x): return x')
  const explanation = workerModule.explanationFromArticle({ title: '方法一', content: markdown })
  assert.match(explanation, /先解释算法/)
  assert.equal(/var solve|def solve|```/.test(explanation), false)
})

test('parses the AI tutor JSON and strips code fences', () => {
  assert.match(workerModule.TUTOR_SYSTEM_PROMPT, /700～1100/)
  assert.match(workerModule.TUTOR_SYSTEM_PROMPT, /生活场景、游戏画面或位置图/)
  assert.match(workerModule.TUTOR_SYSTEM_PROMPT, /禁止只用普通项目符号列表/)
  assert.match(workerModule.TUTOR_SYSTEM_PROMPT, /关键理解/)
  assert.match(workerModule.TUTOR_SYSTEM_PROMPT, /不要复用内容/)
  const parsed = workerModule.parseTutorResponse(
    JSON.stringify({
      explanation: '## 一句话看懂\n\n用累计和查看以前是否出现过目标差值，这样每个元素只处理一次。\n\n## 核心想法\n\n用一个哈希表记住以前走到哪里、各到过多少次。每次先查再记录，因此重复位置也会被正确统计。',
      javascript: '```javascript\nvar solve = (x) => x;\n```',
      python: '```python\ndef solve(x):\n    return x\n```'
    })
  )
  assert.equal(parsed.javascript, 'var solve = (x) => x;')
  assert.equal(parsed.python, 'def solve(x):\n    return x')
  assert.match(parsed.explanation, /一句话看懂/)
})

test('parses a concise selected-code explanation', () => {
  const explanation = workerModule.parseSelectionExplanation(
    JSON.stringify({ explanation: '这段代码负责清理队伍。\n\n> **关键理解：** 新来的人更强也更晚离开，所以旧的弱选手不用再排队。' })
  )
  assert.match(explanation, /清理队伍/)
  assert.match(explanation, /关键理解/)
})

test('stores an OpenAI-compatible tutor config and encrypted API key', async () => {
  const host = mockHost({ storage: {}, secrets: {} })
  const worker = await mountWorker(workerModule, { host })
  try {
    const initial = await worker.request('tutor.config.get', undefined)
    assert.equal(initial.provider, 'deepseek')
    assert.equal(initial.configured, false)
    const saved = await worker.request('tutor.config.save', {
      provider: 'custom',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen-local',
      apiKey: 'test-secret-key'
    })
    assert.equal(saved.configured, true)
    assert.equal(saved.hasKey, true)
    assert.equal(saved.model, 'qwen-local')
    assert.equal(host.data().secrets['ai.tutor.apiKey.v1'], 'test-secret-key')
    assert.deepEqual(host.data().storage['ai.tutor.config.v1'], {
      provider: 'custom',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen-local'
    })
  } finally {
    await worker.deactivate()
  }
})
