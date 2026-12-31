import { EditorState } from '@codemirror/state'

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
