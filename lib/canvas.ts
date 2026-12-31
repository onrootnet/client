import { EditorView } from '@codemirror/view'

// Keep the scroll range independent of the floating composer's travel. The
// reserved space at the end always matches its resting position, even when
// the reader is a thousand rows away from the end.
export function canvas(view: EditorView, bubble: HTMLElement, earlier: () => void) {
  const box = view.scrollDOM, host = bubble.parentElement!
  let following = true, frame = 0, pinnedTop = 0
  function distance() { return box.scrollHeight - box.clientHeight - box.scrollTop }
  function position() {
    // A pending scroll event can run after a widget grows but before the
    // resize observer. A larger range isn't a scroll into history.
    if (following && box.scrollTop >= pinnedTop && distance() >= 2) {
      pin()
      return
    }
    const gap = Math.max(0, distance())
    following = gap < 2
    if (following) pinnedTop = box.scrollTop
    host.style.setProperty('--travel', (following ? 0 : gap) + 'px')
    const threshold = Math.min(box.clientHeight, (box.scrollHeight - box.clientHeight) / 2)
    if (!following && box.scrollTop < Math.max(120, threshold)) earlier()
  }
  function pin() {
    box.scrollTop = box.scrollHeight
    pinnedTop = box.scrollTop
    following = true
    host.style.setProperty('--travel', '0px')
  }
  function latest() {
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.length, { y: 'end', yMargin: 0 }) })
    pin()
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => { if (following) pin() })
  }
  function resize() {
    // Center the writer on the reading area, excluding classic scrollbars.
    host.style.setProperty('--scrollbar', (box.offsetWidth - box.clientWidth) + 'px')
    host.style.setProperty('--draft-height', bubble.offsetHeight + 'px')
    if (following) pin()
    else position()
  }
  const observer = new ResizeObserver(resize)
  for (const el of [box, view.contentDOM, bubble]) observer.observe(el)
  box.addEventListener('scroll', position)
  function wheel(e: WheelEvent) { if (e.deltaY < 0 && box.scrollTop === 0) earlier() }
  box.addEventListener('wheel', wheel, { passive: true })
  resize()
  return {
    latest, position,
    update(apply: () => void, animate: boolean) {
      const follow = following
      const height = box.scrollHeight
      apply()
      if (!follow) return
      pin()
      const shift = box.scrollHeight - height
      if (animate && shift > 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        // Transforming the padded content would extend the scroll range.
        // Move only the rendered rows, within the reserved space.
        const from = { transform: `translateY(${Math.min(shift, 100)}px)` }
        for (const row of view.contentDOM.querySelectorAll(':scope > [data-line]')) {
          row.animate([from, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.7,.3,1)' })
        }
      }
    },
    destroy() {
      cancelAnimationFrame(frame)
      observer.disconnect()
      box.removeEventListener('scroll', position)
      box.removeEventListener('wheel', wheel)
    }
  }
}
