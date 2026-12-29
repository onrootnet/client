import { EditorState, type Text } from '@codemirror/state'

// Each experience occupies one logical editor line. Soft breaks stay inside it.
export const protectLines = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || tr.isUserEvent('stream.remote')) return tr
  const doc = tr.startState.doc, draft = doc.line(doc.lines)
  let ok = true
  tr.changes.iterChanges((from, _to, _a, _b, inserted) => {
    if (from < draft.from || inserted.lines > 1) ok = false
  })
  return ok ? tr : []
})

export function selectionRange(doc: Text, from: number, to: number) {
  const first = doc.lineAt(from).number, end = doc.lineAt(to)
  const last = Math.min(doc.lines - 1, end.number - Number(to > from && end.from === to))
  return first > last ? null : { first, last }
}
