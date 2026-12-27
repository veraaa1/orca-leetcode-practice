import { escapeCode, highlightCode } from './editor.js'

function safeUrl(url) {
  return /^https?:\/\//i.test(url) || /^mailto:/i.test(url) ? url.replaceAll('"', '%22') : '#'
}

const MATH_SYMBOLS = new Map([
  ['le', '≤'], ['leq', '≤'], ['ge', '≥'], ['geq', '≥'], ['lt', '<'], ['gt', '>'], ['neq', '≠'],
  ['times', '×'], ['cdot', '·'], ['cdots', '⋯'], ['ldots', '…'], ['dots', '…'], ['to', '→'],
  ['rightarrow', '→'], ['leftarrow', '←'], ['in', '∈'], ['notin', '∉'], ['oplus', '⊕'],
  ['land', '∧'], ['lor', '∨'], ['circ', '∘'], ['infty', '∞'], ['sum', '∑'], ['prod', '∏'],
  ['lfloor', '⌊'], ['rfloor', '⌋'], ['lceil', '⌈'], ['rceil', '⌉'], ['langle', '⟨'], ['rangle', '⟩'],
  ['Sigma', 'Σ'], ['Delta', 'Δ'], ['Theta', 'Θ'], ['alpha', 'α'], ['beta', 'β'], ['gamma', 'γ'],
  ['lambda', 'λ'], ['mu', 'μ'], ['pi', 'π'], ['theta', 'θ']
])

const MATH_OPERATORS = new Map([
  ['log', 'log'], ['max', 'max'], ['min', 'min'], ['sin', 'sin'], ['cos', 'cos'], ['tan', 'tan'],
  ['lim', 'lim'], ['gcd', 'gcd'], ['bmod', 'mod'], ['mod', 'mod'], ['operatorname', '']
])

const FORMAT_COMMANDS = new Map([
  ['textit', 'em'], ['emph', 'em'], ['textbf', 'strong'], ['mathbf', 'strong'],
  ['boldsymbol', 'strong'], ['text', 'span'], ['textrm', 'span'], ['mathrm', 'span'],
  ['mathsf', 'span'], ['mathcal', 'span'], ['mathscr', 'span'], ['texttt', 'code'], ['mathtt', 'code'],
  ['operatorname', 'span']
])

function readLatexGroup(source, from) {
  let index = from
  while (/\s/.test(source[index] || '')) index += 1
  if (source[index] !== '{') return null
  let depth = 1
  index += 1
  const start = index
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2
      continue
    }
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) return { content: source.slice(start, index), end: index + 1 }
    }
    index += 1
  }
  return { content: source.slice(start), end: source.length }
}

function mathFormatClass(command) {
  if (command === 'mathcal' || command === 'mathscr') return 'math-script'
  if (command === 'texttt' || command === 'mathtt') return 'math-code'
  if (command === 'operatorname') return 'math-operator'
  if (command === 'text' || command === 'textrm' || command === 'mathrm' || command === 'mathsf') return 'math-text'
  return 'math-variable'
}

function renderMathEnvironment(environment, body) {
  const rows = body
    .split(/\\\\/)
    .map((row) => row.trim())
    .filter(Boolean)
    .map((row) => row.split('&').map((cell) => renderLatex(cell.trim())))
  const rowsHtml = rows
    .map((cells) => `<span class="math-case-row"><span class="math-case-expr">${cells[0] || ''}</span>${cells.length > 1 ? `<span class="math-case-condition">${cells.slice(1).join(' & ')}</span>` : ''}</span>`)
    .join('')
  if (environment === 'cases') {
    return `<span class="math-cases"><span class="math-case-brace" aria-hidden="true">{</span><span class="math-case-rows">${rowsHtml}</span></span>`
  }
  return `<span class="math-cases math-aligned"><span class="math-case-rows">${rowsHtml}</span></span>`
}

function parseMathSegment(source, start = 0, stopAtBrace = false) {
  let html = ''
  let index = start
  while (index < source.length) {
    const character = source[index]
    if (character === '}' && stopAtBrace) return { html, index: index + 1 }

    if (character === '$' || character === '&') {
      html += character === '&' ? '&nbsp; ' : '$'
      index += 1
      continue
    }

    if (character === '^' || character === '_') {
      const tag = character === '^' ? 'sup' : 'sub'
      index += 1
      const group = readLatexGroup(source, index)
      if (group) {
        html += `<${tag}>${renderLatex(group.content)}</${tag}>`
        index = group.end
      } else if (index < source.length) {
        const atom = source[index]
        html += `<${tag}>${escapeCode(atom)}</${tag}>`
        index += 1
      }
      continue
    }

    if (character !== '\\') {
      html += escapeCode(character)
      index += 1
      continue
    }

    const commandStart = index + 1
    const word = /^[A-Za-z]+/.exec(source.slice(commandStart))
    if (!word) {
      const symbol = source[commandStart] || ''
      if (symbol === '\\') html += '<br />'
      else if (symbol === ',' || symbol === ';' || symbol === ':' || symbol === '!') html += '<span class="math-space"></span>'
      else if (symbol === ' ') html += '&nbsp;'
      else if ('{}%$#&_'.includes(symbol)) html += escapeCode(symbol)
      else html += escapeCode(symbol)
      index = commandStart + 1
      continue
    }

    const command = word[0]
    index = commandStart + command.length
    while (/\s/.test(source[index] || '')) index += 1

    if (FORMAT_COMMANDS.has(command)) {
      const group = readLatexGroup(source, index)
      if (!group) {
        html += escapeCode(command)
        continue
      }
      const tag = FORMAT_COMMANDS.get(command)
      const className = mathFormatClass(command)
      html += `<${tag} class="${className}">${renderLatex(group.content)}</${tag}>`
      index = group.end
      continue
    }

    if (command === 'frac' || command === 'dfrac' || command === 'tfrac') {
      const numerator = readLatexGroup(source, index)
      const denominator = numerator ? readLatexGroup(source, numerator.end) : null
      if (numerator && denominator) {
        html += `<span class="math-fraction"><span class="math-numerator">${renderLatex(numerator.content)}</span><span class="math-denominator">${renderLatex(denominator.content)}</span></span>`
        index = denominator.end
      }
      continue
    }

    if (command === 'binom') {
      const top = readLatexGroup(source, index)
      const bottom = top ? readLatexGroup(source, top.end) : null
      if (top && bottom) {
        html += `<span class="math-binomial"><span>${renderLatex(top.content)}</span><span>${renderLatex(bottom.content)}</span></span>`
        index = bottom.end
      }
      continue
    }

    if (command === 'sqrt') {
      let degree = ''
      if (source[index] === '[') {
        const close = source.indexOf(']', index + 1)
        if (close >= 0) {
          degree = renderLatex(source.slice(index + 1, close))
          index = close + 1
        }
      }
      const group = readLatexGroup(source, index)
      if (group) {
        html += `<span class="math-sqrt">${degree ? `<sup class="math-root-degree">${degree}</sup>` : ''}√<span class="math-radicand">${renderLatex(group.content)}</span></span>`
        index = group.end
      }
      continue
    }

    if (command === 'overline' || command === 'bar' || command === 'underline') {
      const group = readLatexGroup(source, index)
      if (group) {
        const className = command === 'underline' ? 'math-underline' : 'math-overline'
        html += `<span class="${className}">${renderLatex(group.content)}</span>`
        index = group.end
      }
      continue
    }

    if (command === 'begin') {
      const environment = readLatexGroup(source, index)
      if (environment) {
        const ending = `\\end{${environment.content}}`
        const close = source.indexOf(ending, environment.end)
        if (close >= 0) {
          html += renderMathEnvironment(environment.content, source.slice(environment.end, close))
          index = close + ending.length
          continue
        }
      }
    }

    if (command === 'end' || command === 'limits' || command === 'left' || command === 'right') {
      if ((command === 'left' || command === 'right') && source[index] === '.') index += 1
      continue
    }

    if (command === 'quad' || command === 'qquad') {
      html += command === 'qquad' ? '&emsp;&emsp;' : '&emsp;'
      continue
    }
    if (MATH_SYMBOLS.has(command)) {
      html += MATH_SYMBOLS.get(command)
      continue
    }
    if (MATH_OPERATORS.has(command)) {
      html += `<span class="math-operator">${escapeCode(MATH_OPERATORS.get(command) || command)}</span>`
      continue
    }

    html += `<span class="math-command">${escapeCode(command)}</span>`
  }
  return { html, index }
}

export function renderLatex(source) {
  return parseMathSegment(String(source || '')).html
}

export function renderMath(source, display = false) {
  const body = renderLatex(source)
  return display ? `<span class="math-expression math-display-inner">${body}</span>` : `<span class="math-expression">${body}</span>`
}

function inlineMarkdown(value) {
  const codeTokens = []
  const mathTokens = []
  let text = String(value).replace(/`([^`\n]+)`/g, (_, code) => {
    const key = `@@CODE${codeTokens.length}@@`
    codeTokens.push(`<code>${escapeCode(code)}</code>`)
    return key
  })

  text = text
    .replace(/\$\$([^$]+?)\$\$/g, (_, math) => {
      const key = `@@MATH${mathTokens.length}@@`
      mathTokens.push(renderMath(math, true))
      return key
    })
    .replace(/\$([^$\n]+?)\$/g, (_, math) => {
      const key = `@@MATH${mathTokens.length}@@`
      mathTokens.push(renderMath(math))
      return key
    })
  text = escapeCode(text)

  text = text
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => `<img src="${safeUrl(url)}" alt="${alt}" loading="lazy" />`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => `<a href="${safeUrl(url)}" target="_blank" rel="noreferrer">${label}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')

  codeTokens.forEach((html, index) => {
    text = text.replace(`@@CODE${index}@@`, html)
  })
  mathTokens.forEach((html, index) => {
    text = text.replace(`@@MATH${index}@@`, html)
  })
  return text.replace(/ {2}\n/g, '<br />\n')
}

function isBlockStart(line) {
  return !line.trim() || /^(#{1,6})\s/.test(line) || /^```/.test(line) || /^\s*\$\$/.test(line) || /^>\s?/.test(line) || /^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line) || /^---+$/.test(line)
}

export function renderMarkdown(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n')
  const output = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]
    if (!line.trim()) {
      index += 1
      continue
    }
    const displayMath = /^\s*\$\$([\s\S]*?)\$\$\s*$/.exec(line)
    if (displayMath) {
      output.push(`<div class="math-display">${renderMath(displayMath[1], true)}</div>`)
      index += 1
      continue
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      const body = []
      index += 1
      while (index < lines.length && !/^\s*\$\$\s*$/.test(lines[index])) {
        body.push(lines[index])
        index += 1
      }
      index += 1
      output.push(`<div class="math-display">${renderMath(body.join('\n'), true)}</div>`)
      continue
    }
    const fence = /^```\s*([\w-]*)/.exec(line)
    if (fence) {
      const language = fence[1] || 'text'
      const body = []
      index += 1
      while (index < lines.length && !lines[index].startsWith('```')) {
        body.push(lines[index])
        index += 1
      }
      index += 1
      output.push(`<pre class="markdown-code"><code>${highlightCode(body.join('\n'), language)}</code></pre>`)
      continue
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      const level = Math.min(6, heading[1].length + 1)
      output.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`)
      index += 1
      continue
    }
    if (/^---+$/.test(line.trim())) {
      output.push('<hr />')
      index += 1
      continue
    }
    if (/^>\s?/.test(line)) {
      const body = []
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        body.push(lines[index].replace(/^>\s?/, ''))
        index += 1
      }
      if (body.join('\n').trim()) output.push(`<blockquote>${renderMarkdown(body.join('\n'))}</blockquote>`)
      continue
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = []
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ''))
        index += 1
      }
      output.push(`<ul>${items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join('')}</ul>`)
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = []
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+[.)]\s+/, ''))
        index += 1
      }
      output.push(`<ol>${items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join('')}</ol>`)
      continue
    }
    if (/^\|.*\|$/.test(line) && index + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[index + 1])) {
      const headers = line.slice(1, -1).split('|').map((cell) => inlineMarkdown(cell.trim()))
      index += 2
      const rows = []
      while (index < lines.length && /^\|.*\|$/.test(lines[index])) {
        rows.push(lines[index].slice(1, -1).split('|').map((cell) => inlineMarkdown(cell.trim())))
        index += 1
      }
      output.push(`<div class="table-scroll"><table><thead><tr>${headers.map((cell) => `<th>${cell}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`)
      continue
    }

    const paragraph = [line]
    index += 1
    while (index < lines.length && !isBlockStart(lines[index])) {
      paragraph.push(lines[index])
      index += 1
    }
    output.push(`<p>${inlineMarkdown(paragraph.join('\n'))}</p>`)
  }
  return output.join('\n')
}

export function inlineCodePreview(value) {
  return highlightCode(value, 'javascript')
}
