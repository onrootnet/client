// Keep the scroll range independent of the floating composer's travel. The
// reserved space at the end always matches its resting position, even when
// the reader is a thousand rows away from the end.
export function canvas(box: HTMLElement, bubble: HTMLElement, earlier: () => void) {
  const lines = box.firstElementChild!, host = bubble.parentElement!
  let following = true, pinnedTop = 0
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
  function resize() {
    // Center the writer on the reading area, excluding classic scrollbars.
    host.style.setProperty('--scrollbar', (box.offsetWidth - box.clientWidth) + 'px')
    host.style.setProperty('--draft-height', bubble.offsetHeight + 'px')
    if (following) pin()
    else position()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(box)
  observer.observe(lines)
  // Tagging adds top padding without changing the text's content box.
  observer.observe(bubble, { box: 'border-box' })
  box.addEventListener('scroll', position)
  function wheel(e: WheelEvent) { if (e.deltaY < 0 && box.scrollTop === 0) earlier() }
  box.addEventListener('wheel', wheel, { passive: true })
  resize()
  return {
    latest: pin, position,
    update(apply: () => void, prepend: boolean, animate: boolean) {
      // Read immediately before React commits: the user may still have
      // been scrolling while the previous page was in flight.
      const top = box.scrollTop, height = box.scrollHeight
      const follow = distance() < 2
      apply()
      if (!follow) {
        if (prepend) box.scrollTop = top + box.scrollHeight - height
        position()
        return
      }
      pin()
      const shift = box.scrollHeight - height
      if (animate && shift > 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const from = { transform: `translateY(${Math.min(shift, 100)}px)` }
        lines.animate([from, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.7,.3,1)' })
      }
    },
    destroy() {
      observer.disconnect()
      box.removeEventListener('scroll', position)
      box.removeEventListener('wheel', wheel)
    }
  }
}
