import type { Connection } from './connection'

// A page can disappear before a debounced PUT even starts. Keep an unsaved
// copy in this tab only, and never let an old acknowledgment erase newer text.
export function draftStore(api: Connection, report: (cause: unknown) => void) {
  const key = 'draft:' + api.config.address
  let revision = 0, pending: string | null = null, timer: ReturnType<typeof setTimeout>
  let initial = api.config.draft || ''
  try { initial = sessionStorage.getItem(key) ?? initial } catch {}
  function flush() {
    clearTimeout(timer)
    if (pending === null) return
    const text = pending, version = revision
    pending = null
    void api.saveDraft(text).then(() => {
      if (version !== revision) return
      try { if (sessionStorage.getItem(key) === text) sessionStorage.removeItem(key) } catch {}
    }, cause => {
      if (version !== revision) return
      pending = text
      report('draft not saved: ' + cause.message)
    })
  }
  function change(text: string) {
    void api.previewDraft(text).catch(report)
    try { sessionStorage.setItem(key, text) } catch {}
    clearTimeout(timer)
    revision++
    pending = text
    timer = setTimeout(flush, 120)
  }
  if (initial !== api.config.draft) change(initial)
  else {
    // A successful pagehide save may outlive the document that sent it.
    try { if (sessionStorage.getItem(key) === initial) sessionStorage.removeItem(key) } catch {}
    void api.previewDraft(initial).catch(report)
  }
  return { initial, change, flush }
}
