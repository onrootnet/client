import { useLayoutEffect, useMemo, useRef } from 'react'
import { makeReader } from '../lib/editor'
import { agentLines } from '../lib/stream'
import type { AgentPage, Line, Settings } from '../lib/types'

type Shared = {
  settings: Settings
  link: (target: string) => void
}

function Pane({ title, lines, settings, link, first, older, natural }: Shared & {
  title: string; lines: Line[]; first?: number; natural?: boolean; older?: () => Promise<void>
}) {
  const host = useRef<HTMLDivElement>(null)
  const reader = useRef<ReturnType<typeof makeReader> | null>(null)
  const previous = useRef(first)
  const loading = useRef(false)
  useLayoutEffect(() => {
    const cm = makeReader(host.current!, title, settings, link)
    reader.current = cm
    return () => { cm.view.destroy(); reader.current = null }
  }, [settings, title, link])
  useLayoutEffect(() => {
    const prepend = first !== undefined && previous.current !== undefined && first < previous.current
    reader.current!.apply(lines, prepend)
    previous.current = first
  }, [lines, first])

  function earlier() {
    if (!older || !first || loading.current) return
    loading.current = true
    void older().finally(() => { loading.current = false })
  }

  useLayoutEffect(() => {
    const box = reader.current!.view.scrollDOM
    function scroll() { if (box.scrollTop < 80) earlier() }
    function wheel(event: WheelEvent) { if (event.deltaY < 0 && box.scrollTop === 0) earlier() }
    // A fully hidden page produces no scroll event. Keep fetching while
    // the viewport still reaches the top, including on touch screens.
    const frame = natural && first ? requestAnimationFrame(scroll) : undefined
    box.addEventListener('scroll', scroll)
    box.addEventListener('wheel', wheel, { passive: true })
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      box.removeEventListener('scroll', scroll)
      box.removeEventListener('wheel', wheel)
    }
  }, [first, older, settings, title, link, natural])

  return <section className={'pane ' + title} aria-label={title}>
    <header className="pane-bar"><h2>{title}</h2></header>
    <div className="editor-host" ref={host} />
    {!lines.length && <span className="empty">no {title}</span>}
  </section>
}

export function AgentPanes({ page, settings, address, older, link }: Shared & {
  address: string; page: AgentPage; older: () => Promise<void>
}) {
  const shared = { settings, link }
  // Reuse the committed lines while a single live thought is growing.
  const stream = useMemo(() => agentLines(page.stream, address, settings, page.type), [page.stream, page.type, address, settings])
  const attention = useMemo(() => agentLines(page.attention, address, settings, 'attention'), [page.attention, address, settings])
  return <div className="agent-panes">
    <Pane {...shared} title="stream" natural={page.type === 'natural'} first={page.stream[0].index} older={older}
      lines={page.live ? stream.concat(agentLines([page.live], address, settings)) : stream} />
    <Pane {...shared} title="attention" lines={attention} />
  </div>
}
