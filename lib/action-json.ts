import { classHighlighter, highlightCode } from '@lezer/highlight'
import { parser } from '@lezer/javascript'

// Input comes from JSON.stringify. Tokenize the serialized text directly so
// escape sequences, whitespace, key order and literal addresses stay intact.
const token = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null/g

function actionCode(json: string) {
  const code = document.createElement('code')
  let end = 0
  for (const match of json.matchAll(token)) {
    const value = match[0]
    code.append(json.slice(end, match.index))
    end = match.index + value.length
    const kind = value.startsWith('"') ? (json[end] === ':' ? 'key' : 'string')
      : /[-0-9]/.test(value[0]) ? 'number' : 'literal'
    const span = document.createElement('span')
    span.className = 'json-' + kind
    span.textContent = value
    code.append(span)
  }
  code.append(json.slice(end))
  return code
}

export function codeBlock(text: string, json: boolean) {
  const pre = document.createElement('pre')
  pre.className = 'action-json'
  if (json) pre.append(actionCode(text))
  else {
    const code = document.createElement('code')
    code.textContent = text
    pre.append(code)
  }
  return pre
}

export function messageCodeBlock(text: string) {
  if (/^\s*[[{]/.test(text)) {
    try {
      const pretty = JSON.stringify(JSON.parse(text), null, 2)
      // Don't silently round numbers, drop duplicate keys or reorder example data.
      const compact = (s: string) => s.replace(/"(?:[^"\\]|\\.)*"|\s+/g, part => part.startsWith('"') ? part : '')
      if (compact(pretty) === compact(text)) return codeBlock(pretty, true)
    } catch { /* Incomplete JSON and other languages stay literal. */ }
  }
  return codeBlock(text, false)
}

// Keep the original action available for inspection and copying. Never run it.
export function actionBlock(text: string) {
  const raw = codeBlock(text, true)
  if (!text.includes('"execute"')) return raw
  let action
  try { action = JSON.parse(text) } catch { return raw }
  if (!['createTool', 'updateTool'].includes(action?.function)) return raw
  const { id, execute } = action.args ?? {}
  if (typeof id !== 'string' || typeof execute !== 'string') return raw
  const view = document.createElement('div')
  view.className = 'tool-definition'
  const title = document.createElement('div')
  title.textContent = action.function + ' · ' + id
  const pre = codeBlock('', false)
  const code = pre.firstElementChild!
  if (execute.length > 65536) code.textContent = execute
  else highlightCode(execute, parser.parse(execute), classHighlighter, (part, classes) => {
    if (!classes) return code.append(part)
    const span = document.createElement('span')
    span.className = classes
    span.textContent = part
    code.append(span)
  }, () => code.append('\n'))
  const details = document.createElement('details')
  const summary = document.createElement('summary')
  summary.textContent = 'full action'
  details.append(summary, raw)
  view.append(title, pre, details)
  return view
}
