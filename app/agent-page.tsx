import { Fragment, useLayoutEffect, useRef, useState } from 'react'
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
  inspect: (value: Line['experience']) => void
}

function Pane({ title, lines, settings, link, inspect, first, older }: Shared & {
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
    <div className="editor-host" ref={host}
      onClick={event => {
        const node = event.target as HTMLElement
        if (node.closest('a, button') || !window.getSelection()?.isCollapsed) return
        const item = reader.current?.inspect(node)
        if (item) inspect(item)
      }} />
    {!lines.length && <span className="empty">no {title}</span>}
  </section>
}

export function AgentPanes({ page, settings, address, older, link }: Omit<Shared, 'inspect'> & {
  address: string; page: AgentPage; older: () => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [item, setItem] = useState<Line['experience']>()
  const shared = { settings, link, inspect(value: Line['experience']) {
    setItem(value)
    dialog.current?.showModal()
  } }
  return <div className="agent-panes">
    <Pane {...shared} title="stream" first={page.stream[0].index} older={older}
      lines={agentLines(page.stream, address, settings)} />
    <Pane {...shared} title="attention" lines={agentLines(page.attention, address, settings, true)} />
    <Pane {...shared} title="conditioning" lines={conditioningLines(page.conditioning, address, settings)} />
    <dialog ref={dialog} className="reference" onClose={() => setItem(undefined)}>
      <button onClick={() => dialog.current?.close()} aria-label="close experience">×</button>
      <pre>{JSON.stringify(item, null, 2)}</pre>
    </dialog>
  </div>
}
