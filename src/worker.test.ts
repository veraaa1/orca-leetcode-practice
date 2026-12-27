import { fileURLToPath } from 'node:url'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as workerModule from './worker'

const fakeMcp = fileURLToPath(new URL('./test/fake-leetcode-mcp.mjs', import.meta.url))
const validSession = 'fake-valid-session-cookie-value-12345678901234567890'

test('authenticates through MCP and runs/submits online without non-JSON fields', async () => {
  const previous = process.env.LEETCODE_MCP_NPX
  process.env.LEETCODE_MCP_NPX = fakeMcp
  const host = mockHost({ storage: {}, secrets: {} })
  const worker = await mountWorker(workerModule, { host })
  try {
    assert.deepEqual(await worker.request('auth.status', undefined), { signedIn: false, site: 'cn' })

    const auth = await worker.request('auth.save', { session: validSession })
    assert.deepEqual(auth, {
      signedIn: true,
      site: 'cn',
      username: 'orca-tester',
      avatar: 'https://example.com/avatar.png'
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
  assert.doesNotMatch(explanation, /var solve|def solve|```/)
})
