import assert from 'node:assert/strict'
import test from 'node:test'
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
import { renderLatex, renderMarkdown } from './markdown.js'

test('highlights JavaScript and Python tokens without emitting raw HTML', () => {
  const javascript = highlightCode('const answer = "<script>" // note\nreturn 42', 'javascript')
  assert.match(javascript, /tok-keyword">const/)
  assert.match(javascript, /tok-string">&quot;&lt;script&gt;&quot;/)
  assert.match(javascript, /tok-comment">\/\/ note/)
  assert.doesNotMatch(javascript, /<script>/)

  const python = highlightCode('def solve(items):\n    # count\n    return len(items)', 'python')
  assert.match(python, /tok-definition">solve/)
  assert.match(python, /tok-comment"># count/)
  assert.match(python, /tok-keyword">return/)
})

test('offers language-specific snippets and places the cursor at the marker', () => {
  const jsItems = completionsFor('javascript', 'bin')
  assert.equal(jsItems[0].label, 'binarySearch')
  const pythonItems = completionsFor('python', 'df')
  assert.ok(pythonItems.some((item) => item.label === 'dfs'))

  const completion = insertCompletion('const x = ', 10, 10, 'new Map()|')
  assert.equal(completion.text, 'const x = new Map()')
  assert.equal(completion.caret, 19)
  assert.deepEqual(wordBeforeCaret('return binarySea', 16), { start: 7, word: 'binarySea' })
})

test('preserves the current line indentation for every multiline completion', () => {
  const source = 'function solve() {\n    for\n}'
  const start = source.indexOf('for')
  const loop = insertCompletion(
    source,
    start,
    start + 3,
    completionsFor('javascript', '', null, true).find((item) => item.label === 'for').insert
  )
  assert.equal(loop.text, 'function solve() {\n    for (let i = 0; i < ; i++) {\n        \n    }\n}')

  const pythonSource = 'def solve():\n    fori\n'
  const pythonStart = pythonSource.indexOf('fori')
  const pythonLoop = insertCompletion(
    pythonSource,
    pythonStart,
    pythonStart + 4,
    completionsFor('python', '', null, true).find((item) => item.label === 'fori').insert
  )
  assert.equal(pythonLoop.text, 'def solve():\n    for i in range():\n        \n')
})

test('while templates leave the cursor inside the condition', () => {
  const jsSource = '    while'
  const jsTemplate = completionsFor('javascript', '', null, true).find((item) => item.label === 'while').insert
  const js = insertCompletion(jsSource, 4, jsSource.length, jsTemplate)
  assert.equal(js.text, '    while () {\n        \n    }')
  assert.equal(js.text[js.caret], ')')

  const pythonSource = '    while'
  const pythonTemplate = completionsFor('python', '', null, true).find((item) => item.label === 'while').insert
  const python = insertCompletion(pythonSource, 4, pythonSource.length, pythonTemplate)
  assert.equal(python.text, '    while :\n        ')
  assert.equal(python.text[python.caret], ':')
})

test('all JavaScript block templates align their closing brace with the insertion line', () => {
  const baseIndent = '        '
  for (const item of completionsFor('javascript', '', null, true).filter((entry) => entry.kind === 'snippet')) {
    const before = `${baseIndent}${item.label}`
    const result = insertCompletion(before, baseIndent.length, before.length, item.insert)
    const lines = result.text.split('\n')
    const cleanLines = item.insert.replace('|', '').split('\n')
    lines.slice(1).forEach((line, index) => {
      assert.equal(line, `${baseIndent}${cleanLines[index + 1]}`, `${item.label} line ${index + 2}`)
    })
    if (item.insert.includes('\n') && cleanLines.at(-1).trim() === '}') {
      assert.equal(lines.at(-1), `${baseIndent}}`, `${item.label} closing brace`)
    }
  }
})

test('all Python multiline templates preserve base indentation and relative suite depth', () => {
  const baseIndent = '        '
  for (const item of completionsFor('python', '', null, true).filter((entry) => entry.kind === 'snippet')) {
    const before = `${baseIndent}${item.label}`
    const result = insertCompletion(before, baseIndent.length, before.length, item.insert)
    const cleanLines = item.insert.replace('|', '').split('\n')
    result.text.split('\n').slice(1).forEach((line, index) => {
      assert.equal(line, `${baseIndent}${cleanLines[index + 1]}`, `${item.label} line ${index + 2}`)
    })
  }
})

test('auto-indents blocks and Python suites', () => {
  const js = transformEnter('function f() {}', 14, 14, 'javascript')
  assert.equal(js.text, 'function f() {\n    \n}')
  assert.equal(js.caret, 19)

  const python = transformEnter('    if value:', 15, 15, 'python')
  assert.equal(python.text, '    if value:\n        ')
  assert.equal(python.caret, 24)
})

test('supports multiline indent, pair editing, and comment toggling', () => {
  const indented = transformTab('a\nb', 0, 3)
  assert.equal(indented.text, '    a\n    b')
  assert.equal(indented.selectionEnd, 11)
  assert.equal(transformTab(indented.text, 0, indented.text.length, true).text, 'a\nb')

  const wrapped = transformPair('value', 0, 5, '(', 'javascript')
  assert.equal(wrapped.text, '(value)')
  assert.equal(removePairBackspace('()', 1, 1).text, '')

  const commented = toggleComment('  const x = 1\n  return x', 0, 25, 'javascript')
  assert.equal(commented.text, '  // const x = 1\n  // return x')
  assert.equal(toggleComment(commented.text, 0, commented.text.length, 'javascript').text, '  const x = 1\n  return x')
})

test('renders markdown code and rejects script URLs', () => {
  const html = renderMarkdown('# 标题\n\n```js\nconst x = 1\n```\n\n[x](javascript:alert(1))')
  assert.match(html, /<h2>标题<\/h2>/)
  assert.match(html, /tok-keyword">const/)
  assert.match(html, /href="#"/)
  assert.doesNotMatch(html, /javascript:alert/)
})

test('renders the LaTeX used by algorithm explanations as readable math', () => {
  const inline = renderLatex(String.raw`\textit{target} - \textit{nums}[i] \le 10^4 \to O(n^2)`)
  assert.match(inline, /<em class="math-variable">target<\/em>/)
  assert.match(inline, /<em class="math-variable">nums<\/em>/)
  assert.match(inline, /≤/)
  assert.match(inline, /→/)
  assert.match(inline, /<sup>2<\/sup>/)
  assert.doesNotMatch(inline, /\\textit|\\le|\\to/)

  const markdown = renderMarkdown('判断 $\\textit{target} - x$，复杂度 $O(n \\log n)$。')
  assert.match(markdown, /class="math-expression"/)
  assert.match(markdown, /<em class="math-variable">target<\/em>/)
  assert.match(markdown, /<span class="math-operator">log<\/span>/)
  assert.doesNotMatch(markdown, /\\textit|\\log/)
  assert.doesNotMatch(renderMarkdown('>\n\n### 方法一'), /<blockquote>/)
})

test('renders display fractions and piecewise cases without exposing LaTeX source', () => {
  const markdown = renderMarkdown(String.raw`$$
f[i] = \frac{\max(f[i-1], 0)}{2} + \begin{cases}
1 & i = 0, j = 0 \\
f[i-1] + f[i] & \text{otherwise}
\end{cases}
$$`)
  assert.match(markdown, /class="math-display"/)
  assert.match(markdown, /class="math-fraction"/)
  assert.match(markdown, /class="math-cases"/)
  assert.match(markdown, /class="math-case-row"/)
  assert.equal((markdown.match(/class="math-case-row"/g) || []).length, 2)
  assert.doesNotMatch(markdown, /\\frac|\\begin|\\end|\\text|\\max/)
})
