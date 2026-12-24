import { Fragment, useLayoutEffect, useMemo, useRef } from 'react'
import { makeReader } from '../lib/editor'
import { agentLines, conditioningLines } from '../lib/stream'
import type { AgentPage, Line, Settings } from '../lib/types'

export function Address({ address }: { address: string }) {
  const parts = address.split('/')
  return <header className="address">{parts.map((name, i) =>
    <Fragment key={i}>{i > 0 && '/'}{i === parts.length - 1 ? name :
      <a href={'/' + parts.slice(0, i + 1).join('/')}>{name}</a>}</Fragment>
  )}</header>
}

type Shared = {
  settings: Settings
  link: (target: string) => void
}

function Pane({ title, lines, settings, link, first, older }: Shared & {
  title: string; lines: Line[]; first?: number; older?: () => Promise<void>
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
    box.addEventListener('scroll', scroll)
    box.addEventListener('wheel', wheel, { passive: true })
    return () => {
      box.removeEventListener('scroll', scroll)
      box.removeEventListener('wheel', wheel)
    }
  }, [first, older, settings, title, link])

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
  const stream = useMemo(() => agentLines(page.stream, address, settings), [page.stream, address, settings])
  const attention = useMemo(() => agentLines(page.attention, address, settings, true), [page.attention, address, settings])
  const conditioning = useMemo(() => conditioningLines(page.conditioning, address, settings), [page.conditioning, address, settings])
  return <div className="agent-panes">
    <Pane {...shared} title="stream" first={page.stream[0].index} older={older}
      lines={page.live ? stream.concat(agentLines([page.live], address, settings)) : stream} />
    <Pane {...shared} title="attention" lines={attention} />
    <Pane {...shared} title="conditioning" lines={conditioning} />
  </div>
}
