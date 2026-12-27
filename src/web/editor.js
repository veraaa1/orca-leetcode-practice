const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'from', 'function', 'if', 'import',
  'in', 'instanceof', 'let', 'new', 'of', 'return', 'static', 'super', 'switch', 'throw', 'try',
  'typeof', 'var', 'void', 'while', 'with', 'yield'
])

const JS_LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'])
const JS_BUILTINS = new Set([
  'Array', 'Boolean', 'Date', 'Error', 'JSON', 'Map', 'Math', 'MaxPriorityQueue', 'MinPriorityQueue',
  'Node', 'Number', 'Object', 'PriorityQueue', 'Promise', 'Queue', 'RegExp', 'Set', 'String',
  'ListNode', 'TreeNode', 'console', 'globalThis', 'module', 'process', 'structuredClone'
])

const PY_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
  'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in',
  'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield'
])

const PY_BUILTINS = new Set([
  'abs', 'all', 'any', 'bool', 'bisect_left', 'bisect_right', 'Counter', 'defaultdict', 'deque',
  'dict', 'enumerate', 'filter', 'float', 'frozenset', 'heapq', 'inf', 'int', 'len', 'list', 'map',
  'max', 'min', 'next', 'object', 'pow', 'print', 'range', 'reversed', 'set', 'setattr', 'sorted',
  'str', 'sum', 'tuple', 'type', 'zip', 'List', 'Optional', 'Dict', 'Set', 'Tuple', 'Deque'
])

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function token(kind, value) {
  return `<span class="tok-${kind}">${escapeHtml(value)}</span>`
}

function scanQuoted(source, start, quote, triple = false) {
  const delimiter = triple ? quote.repeat(3) : quote
  let index = start + delimiter.length
  while (index < source.length) {
    if (source.startsWith(delimiter, index)) return index + delimiter.length
    if (source[index] === '\\') index += 2
    else index += 1
  }
  return source.length
}

function highlightJavaScript(source) {
  let html = ''
  let index = 0
  let expectName = false
  while (index < source.length) {
    const rest = source.slice(index)
    const whitespace = /^\s+/.exec(rest)
    if (whitespace) {
      html += escapeHtml(whitespace[0])
      index += whitespace[0].length
      continue
    }
    if (rest.startsWith('//')) {
      const end = source.indexOf('\n', index)
      const length = end < 0 ? source.length - index : end - index
      html += token('comment', source.slice(index, index + length))
      index += length
      continue
    }
    if (rest.startsWith('/*')) {
      const end = source.indexOf('*/', index + 2)
      const length = end < 0 ? source.length - index : end + 2 - index
      html += token('comment', source.slice(index, index + length))
      index += length
      continue
    }
    if (source[index] === '"' || source[index] === "'" || source[index] === '`') {
      const end = scanQuoted(source, index, source[index])
      html += token('string', source.slice(index, end))
      index = end
      continue
    }
    const number = /^(?:0[xX][\da-fA-F]+|0[bB][01]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)n?/.exec(rest)
    if (number) {
      html += token('number', number[0])
      index += number[0].length
      continue
    }
    const identifier = /^[A-Za-z_$][\w$]*/.exec(rest)
    if (identifier) {
      const word = identifier[0]
      let kind = 'plain'
      if (JS_KEYWORDS.has(word)) kind = 'keyword'
      else if (JS_LITERALS.has(word)) kind = 'literal'
      else if (JS_BUILTINS.has(word)) kind = 'builtin'
      else if (expectName) kind = 'definition'
      else if (source[index - 1] === '.') kind = 'property'
      else if (source.slice(index + word.length).trimStart().startsWith('(')) kind = 'function'
      expectName = word === 'function' || word === 'class'
      html += token(kind, word)
      index += word.length
      continue
    }
    const char = source[index]
    const kind = /[{}()[\];,.]/.test(char) ? 'punctuation' : /[+\-*/%=<>!&|^~?:]/.test(char) ? 'operator' : 'plain'
    html += token(kind, char)
    index += 1
  }
  return html
}

function highlightPython(source) {
  let html = ''
  let index = 0
  let expectName = false
  while (index < source.length) {
    const rest = source.slice(index)
    const whitespace = /^\s+/.exec(rest)
    if (whitespace) {
      html += escapeHtml(whitespace[0])
      index += whitespace[0].length
      continue
    }
    if (source[index] === '#') {
      const end = source.indexOf('\n', index)
      const length = end < 0 ? source.length - index : end - index
      html += token('comment', source.slice(index, index + length))
      index += length
      continue
    }
    if (source.startsWith('"""', index) || source.startsWith("'''", index)) {
      const quote = source[index]
      const end = scanQuoted(source, index, quote, true)
      html += token('string', source.slice(index, end))
      index = end
      continue
    }
    if (source[index] === '"' || source[index] === "'") {
      const end = scanQuoted(source, index, source[index])
      html += token('string', source.slice(index, end))
      index = end
      continue
    }
    const number = /^(?:0[xXoObB][\da-fA-F_]+|(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?j?)/.exec(rest)
    if (number) {
      html += token('number', number[0])
      index += number[0].length
      continue
    }
    const identifier = /^[A-Za-z_][\w]*/.exec(rest)
    if (identifier) {
      const word = identifier[0]
      let kind = 'plain'
      if (PY_KEYWORDS.has(word)) kind = 'keyword'
      else if (PY_BUILTINS.has(word)) kind = 'builtin'
      else if (expectName) kind = 'definition'
      else if (source.slice(index + word.length).trimStart().startsWith('(')) kind = 'function'
      expectName = word === 'def' || word === 'class'
      html += token(kind, word)
      index += word.length
      continue
    }
    const char = source[index]
    const kind = /[{}()[\];,.:]/.test(char) ? 'punctuation' : /[+\-*/%=<>!&|^~]/.test(char) ? 'operator' : 'plain'
    html += token(kind, char)
    index += 1
  }
  return html
}

export function highlightCode(source, language) {
  return language === 'python' ? highlightPython(source) : highlightJavaScript(source)
}

export function escapeCode(value) {
  return escapeHtml(value)
}

const JS_COMPLETIONS = [
  { label: 'for', kind: 'keyword', detail: '经典 for 循环', insert: 'for (let i = 0; i < |; i++) {\n    \n}' },
  { label: 'forof', kind: 'snippet', detail: '遍历数组或集合', insert: 'for (const item of |) {\n    \n}' },
  { label: 'forin', kind: 'snippet', detail: '遍历对象键', insert: 'for (const key in |) {\n    \n}' },
  { label: 'while', kind: 'snippet', detail: '条件 while 循环', insert: 'while (|) {\n    \n}' },
  { label: 'if', kind: 'keyword', detail: '条件分支', insert: 'if (|) {\n    \n}' },
  { label: 'elseif', kind: 'snippet', detail: '多条件分支', insert: 'if (|) {\n    \n} else {\n    \n}' },
  { label: 'map', kind: 'snippet', detail: '创建哈希表 Map', insert: 'const map = new Map()|' },
  { label: 'set', kind: 'snippet', detail: '创建集合 Set', insert: 'const seen = new Set()|' },
  { label: 'array', kind: 'snippet', detail: '创建定长数组', insert: 'const result = Array(|).fill(0)' },
  { label: 'function', kind: 'snippet', detail: '定义函数', insert: 'function name(|) {\n    \n}' },
  { label: 'dfs', kind: 'snippet', detail: '递归 DFS 骨架', insert: 'const dfs = (node) => {\n    if (!node) return\n    |\n}' },
  { label: 'bfs', kind: 'snippet', detail: '层序遍历 BFS', insert: 'const queue = [|]\nlet head = 0\nwhile (head < queue.length) {\n    const node = queue[head++]\n    \n}' },
  { label: 'binarySearch', kind: 'snippet', detail: '二分查找边界', insert: 'let left = 0\nlet right = |\nwhile (left < right) {\n    const mid = (left + right) >> 1\n    \n}' },
  { label: 'sortNums', kind: 'snippet', detail: '数值升序排序', insert: 'nums.sort((a, b) => a - b)|' },
  { label: 'swap', kind: 'snippet', detail: '交换两个变量', insert: '[nums[i], nums[j]] = [nums[j], nums[i]]|' }
]

const PY_COMPLETIONS = [
  { label: 'fori', kind: 'snippet', detail: '按下标循环', insert: 'for i in range(|):\n    ' },
  { label: 'forin', kind: 'snippet', detail: '遍历序列', insert: 'for item in |:\n    ' },
  { label: 'while', kind: 'snippet', detail: '条件 while 循环', insert: 'while |:\n    ' },
  { label: 'if', kind: 'keyword', detail: '条件分支', insert: 'if |:\n    ' },
  { label: 'else', kind: 'snippet', detail: '条件分支的否则分支', insert: 'if |:\n    \nelse:\n    ' },
  { label: 'def', kind: 'snippet', detail: '定义函数', insert: 'def function(|):\n    ' },
  { label: 'dict', kind: 'snippet', detail: '创建哈希表', insert: 'table = {}|' },
  { label: 'set', kind: 'snippet', detail: '创建集合', insert: 'seen = set()|' },
  { label: 'array', kind: 'snippet', detail: '创建定长数组', insert: 'dp = [0] * (|)' },
  { label: 'deque', kind: 'snippet', detail: '导入并使用双端队列', insert: 'from collections import deque\nqueue = deque([|])' },
  { label: 'dfs', kind: 'snippet', detail: '递归 DFS 骨架', insert: 'def dfs(node):\n    if not node:\n        return\n    |' },
  { label: 'bfs', kind: 'snippet', detail: '层序遍历 BFS', insert: 'from collections import deque\nqueue = deque([|])\nwhile queue:\n    node = queue.popleft()\n    ' },
  { label: 'binarySearch', kind: 'snippet', detail: '二分查找边界', insert: 'left, right = 0, |\nwhile left < right:\n    mid = (left + right) // 2\n    ' },
  { label: 'sorted', kind: 'snippet', detail: '按指定键排序', insert: 'sorted(items, key=lambda x: |)' },
  { label: 'enumerate', kind: 'snippet', detail: '同时取得下标和值', insert: 'for index, value in enumerate(|):\n    ' }
]

function currentProblemCompletions(language, detail) {
  const name = detail?.metadata?.name || detail?.metadata?.classname
  if (!name) return []
  return [
    {
      label: name,
      kind: 'problem',
      detail: `当前题目的入口：${name}`,
      insert: language === 'python' && detail.metadata?.classname ? `class ${name}:\n    def __init__(self, |):\n        ` : `${name}(|)`
    }
  ]
}

export function wordBeforeCaret(source, caret) {
  const prefix = source.slice(0, caret)
  const match = /[A-Za-z_$][\w$]*$/.exec(prefix)
  return match ? { start: caret - match[0].length, word: match[0] } : { start: caret, word: '' }
}

export function completionsFor(language, prefix, detail = null, showAll = false) {
  const entries = [...(language === 'python' ? PY_COMPLETIONS : JS_COMPLETIONS), ...currentProblemCompletions(language, detail)]
  const query = prefix.toLowerCase()
  if (!query && !showAll) return []
  return entries
    .filter((item) => !query || item.label.toLowerCase().startsWith(query) || item.detail.toLowerCase().includes(query))
    .sort((a, b) => Number(b.label.toLowerCase().startsWith(query)) - Number(a.label.toLowerCase().startsWith(query)))
    .slice(0, showAll ? 30 : 10)
}

export function insertCompletion(source, start, end, insertion) {
  const marker = insertion.indexOf('|')
  const clean = marker < 0 ? insertion : insertion.replace('|', '')
  const lineStart = lineStartAt(source, start)
  const baseIndent = /^[ \t]*/.exec(source.slice(lineStart, start))?.[0] || ''
  const indented = clean.replaceAll('\n', `\n${baseIndent}`)
  const markerOffset = marker < 0
    ? indented.length
    : marker + baseIndent.length * (clean.slice(0, marker).split('\n').length - 1)
  const text = source.slice(0, start) + indented + source.slice(end)
  return { text, caret: start + markerOffset }
}

function lineStartAt(source, position) {
  return source.lastIndexOf('\n', Math.max(0, position - 1)) + 1
}

function lineEndAt(source, position) {
  const end = source.indexOf('\n', position)
  return end < 0 ? source.length : end
}

export function transformEnter(source, selectionStart, selectionEnd, language) {
  const beforeSelection = source.slice(lineStartAt(source, selectionStart), selectionStart)
  const baseIndent = /^[ \t]*/.exec(beforeSelection)?.[0] || ''
  const next = source.slice(selectionEnd)
  const beforeCaretOnLine = source.slice(lineStartAt(source, selectionStart), selectionStart)
  const trimmed = beforeCaretOnLine.trimEnd()

  if (language === 'python' && /:[ \t]*(?:#.*)?$/.test(trimmed)) {
    const insert = `\n${baseIndent}    `
    return { text: source.slice(0, selectionStart) + insert + next, caret: selectionStart + insert.length }
  }
  if (language !== 'python' && /[{[(]$/.test(trimmed)) {
    const innerIndent = `${baseIndent}    `
    if (trimmed.endsWith('{') && next.startsWith('}')) {
      const insert = `\n${innerIndent}\n${baseIndent}`
      const text = source.slice(0, selectionStart) + insert + next
      return { text, caret: selectionStart + 1 + innerIndent.length }
    }
    const insert = `\n${innerIndent}`
    return { text: source.slice(0, selectionStart) + insert + next, caret: selectionStart + insert.length }
  }

  const indentMatch = /^[ \t]*/.exec(source.slice(lineStartAt(source, selectionStart), selectionEnd))
  const indent = indentMatch?.[0] || baseIndent
  const insert = `\n${indent}`
  return { text: source.slice(0, selectionStart) + insert + next, caret: selectionStart + insert.length }
}

function selectedLineBounds(source, start, end) {
  const lineStart = lineStartAt(source, start)
  const adjustedEnd = end > start && source[end - 1] === '\n' ? end - 1 : end
  const lineEnd = lineEndAt(source, adjustedEnd)
  return { lineStart, lineEnd }
}

export function transformTab(source, selectionStart, selectionEnd, outdent = false) {
  const multiLine = source.slice(selectionStart, selectionEnd).includes('\n')
  if (!multiLine && !outdent) {
    const spaces = '    '
    return { text: source.slice(0, selectionStart) + spaces + source.slice(selectionEnd), selectionStart: selectionStart + 4, selectionEnd: selectionStart + 4 }
  }
  if (!multiLine && outdent) {
    const before = source.slice(lineStartAt(source, selectionStart), selectionStart)
    const removable = Math.min(4, (/(?: {1,4})$/.exec(before)?.[0] || '').length)
    const start = selectionStart - removable
    return { text: source.slice(0, start) + source.slice(selectionStart), selectionStart: start, selectionEnd: start }
  }

  const { lineStart, lineEnd } = selectedLineBounds(source, selectionStart, selectionEnd)
  const block = source.slice(lineStart, lineEnd)
  const lines = block.split('\n')
  let firstDelta = 0
  let delta = 0
  const changed = lines.map((line, index) => {
    if (outdent) {
      const remove = /^ {1,4}|^\t/.exec(line)?.[0].length || 0
      if (index === 0) firstDelta = -remove
      delta -= remove
      return line.slice(remove)
    }
    if (index === 0) firstDelta = 4
    delta += 4
    return `    ${line}`
  })
  const replacement = changed.join('\n')
  const text = source.slice(0, lineStart) + replacement + source.slice(lineEnd)
  return { text, selectionStart: Math.max(lineStart, selectionStart + firstDelta), selectionEnd: Math.max(lineStart, selectionEnd + delta) }
}

const PAIRS = new Map([
  ['(', ')'], ['[', ']'], ['{', '}'], ['"', '"'], ["'", "'"], ['`', '`']
])
const CLOSERS = new Set([...PAIRS.values()])

export function transformPair(source, selectionStart, selectionEnd, character, language) {
  if (!PAIRS.has(character)) return null
  if (character === '`' && language === 'python') return null
  const closing = PAIRS.get(character)
  if (selectionStart !== selectionEnd) {
    const wrapped = character + source.slice(selectionStart, selectionEnd) + closing
    return { text: source.slice(0, selectionStart) + wrapped + source.slice(selectionEnd), selectionStart: selectionStart + 1, selectionEnd: selectionEnd + 1 }
  }
  if (CLOSERS.has(character) && source[selectionStart] === character) {
    return { text: source, selectionStart: selectionStart + 1, selectionEnd: selectionStart + 1 }
  }
  const inserted = character + closing
  return { text: source.slice(0, selectionStart) + inserted + source.slice(selectionStart), selectionStart: selectionStart + 1, selectionEnd: selectionStart + 1 }
}

export function removePairBackspace(source, selectionStart, selectionEnd) {
  if (selectionStart !== selectionEnd || selectionStart === 0) return null
  const left = source[selectionStart - 1]
  const right = source[selectionStart]
  const closing = PAIRS.get(left)
  if (!closing || closing !== right) return null
  return {
    text: source.slice(0, selectionStart - 1) + source.slice(selectionStart + 1),
    selectionStart: selectionStart - 1,
    selectionEnd: selectionStart - 1
  }
}

export function toggleComment(source, selectionStart, selectionEnd, language) {
  const marker = language === 'python' ? '# ' : '// '
  const { lineStart, lineEnd } = selectedLineBounds(source, selectionStart, selectionEnd)
  const block = source.slice(lineStart, lineEnd)
  const lines = block.split('\n')
  const nonEmpty = lines.filter((line) => line.trim())
  const uncomment = nonEmpty.length > 0 && nonEmpty.every((line) => {
    const content = line.trimStart()
    return content.startsWith(marker.trim()) || content.startsWith(marker)
  })
  let delta = 0
  let firstDelta = 0
  const changed = lines.map((line, index) => {
    const indentLength = /^[ \t]*/.exec(line)?.[0].length || 0
    const indent = line.slice(0, indentLength)
    const content = line.slice(indentLength)
    let next = line
    if (uncomment) {
      const rawMarker = marker.trim()
      const removed = content.startsWith(marker) ? marker.length : content.startsWith(rawMarker) ? rawMarker.length + Number(content[rawMarker.length] === ' ') : 0
      next = indent + content.slice(removed)
    } else if (line.trim()) {
      next = indent + marker + content
    }
    const difference = next.length - line.length
    if (index === 0) firstDelta = difference
    delta += difference
    return next
  })
  const text = source.slice(0, lineStart) + changed.join('\n') + source.slice(lineEnd)
  return {
    text,
    selectionStart: Math.max(lineStart, selectionStart + firstDelta),
    selectionEnd: Math.max(lineStart, selectionEnd + delta)
  }
}
