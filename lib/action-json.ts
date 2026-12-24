// Input comes from JSON.stringify. Tokenize the serialized text directly so
// escape sequences, whitespace, key order and literal addresses stay intact.
const token = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null/g

export function actionCode(json: string) {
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
