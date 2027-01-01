import type { EditorView } from '@codemirror/view'

export function canvas(box: HTMLElement, history: HTMLElement, view: EditorView, earlier: () => void) {
  function position() {
    const threshold = Math.min(box.clientHeight, (box.scrollHeight - box.clientHeight) / 2)
    if (box.scrollTop < Math.max(120, threshold)) earlier()
  }
  function reveal() {
    view.dispatch({ scrollIntoView: true })
  }
  // Fonts and media can finish loading after opening or dropping files.
  // Stop following them as soon as the reader moves.
  let opening = true, dropping = false
  function release() { opening = dropping = false }
  const events = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const
  for (const event of events) box.addEventListener(event, release, { capture: true, passive: true })
  const observer = new ResizeObserver(() => {
    if (opening) box.scrollTop = box.scrollHeight
    else if (dropping) reveal()
    position()
  })
  observer.observe(history)
  box.scrollTop = box.scrollHeight
  box.addEventListener('scroll', position)
  return {
    position,
    followDrop() {
      opening = false
      const rect = view.dom.getBoundingClientRect()
      const viewport = box.getBoundingClientRect()
      dropping = rect.top < viewport.bottom && rect.bottom > viewport.top
    },
    update(apply: () => void, prepend: boolean, submitted: boolean) {
      // Sample immediately before the commit, not when the request started.
      const top = box.scrollTop, height = history.offsetHeight
      if (!prepend) opening = false
      apply()
      if (prepend) box.scrollTop = top + history.offsetHeight - height
      if (submitted) reveal()
    },
    destroy() {
      observer.disconnect()
      box.removeEventListener('scroll', position)
      for (const event of events) box.removeEventListener(event, release, true)
    }
  }
}
