import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { lineClass, linkSpans, receivedMessage, sameLine } from '../lib/chat-format'
import { codeBlock } from '../lib/action-json'
import { mediaType } from '../lib/assets.mjs'
import { lineClock } from '../lib/line-clock'
import { plain, shortAddress, tags } from '../lib/stream'
import type { Line, Settings } from '../lib/types'

export type HistoryActions = {
  settings: Settings
  assetURL(name: string): Promise<string>
  copy(first: number, last: number): void
  link(target: string): void
}

function Asset({ name, actions }: { name: string; actions: HistoryActions }) {
  const [url, setURL] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    void actions.assetURL(name).then(value => { if (alive) setURL(value) }, () => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [name, actions])
  if (url && !failed) {
    const props = { src: url, onError: () => setFailed(true) }
    switch (mediaType(name)?.split('/')[0]) {
      case 'image': return <img {...props} alt={name} draggable={false}/>
      case 'video': return <video {...props} controls preload="metadata"/>
      case 'audio': return <audio {...props} controls preload="metadata"/>
    }
  }
  return <a href={url} download={name}>{name}{failed && !url && ' (unavailable)'}</a>
}

function Message({ row, settings }: { row: Line; settings: Settings }) {
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    body.current!.replaceChildren(receivedMessage(row, settings))
  }, [row, settings])
  return <div className="block-frame"><div className="message-text" ref={body}/></div>
}

function Action({ text }: { text: string }) {
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    body.current!.replaceChildren(codeBlock(plain(text), true))
  }, [text])
  return <div ref={body}/>
}

function textLine(row: Line, settings: Settings) {
  if (row.receiptSource !== undefined) return row.text
  const text = plain(row.text)
  const spans = [...tags(text, settings), ...linkSpans(text)].sort((a, b) => a.start - b.start)
  const parts = []
  const to = row.recipient
  if (to && !spans.some(span => 'to' in span && span.to === to)) {
    const receipt = row.deliveries?.[to]
    parts.push(<a key="to" className="recipient-tag" href={'/' + to} data-receipt={receipt}
      title={to + ' · ' + receipt}>{shortAddress(to, settings.viewer)}</a>, ': ')
  }
  let end = 0
  for (const span of spans) {
    parts.push(text.slice(end, span.start))
    const label = shortAddress(span.label, settings.viewer)
    if ('to' in span) {
      const receipt = row.deliveries?.[span.to]
      parts.push(<a key={span.start} className="recipient-tag" href={'/' + span.to} data-receipt={receipt}
        title={receipt ? span.to + ' · ' + receipt : span.to}>{label}</a>)
    } else {
      parts.push(<a key={span.start} className="line-link" href={span.href}
        title={label !== span.href ? span.href : undefined}>{label}</a>)
    }
    end = span.end
  }
  parts.push(text.slice(end))
  return parts
}

const Row = memo(function Row({ row, actions, className }: { row: Line; actions: HistoryActions; className: string }) {
  const attrs = { 'data-line': row.id, 'data-start-time': lineClock(row).time }
  if (row.asset) return <section {...attrs} className="line-block asset-block">
    <Asset name={row.asset} actions={actions}/>
  </section>
  if (row.kind === 'action') return <section {...attrs} className="line-block action-block">
    <Action text={row.text}/>
  </section>
  if (row.kind === 'sent') return <section {...attrs} className="line-block sent">
    <div className="outgoing">{textLine(row, actions.settings)}</div>
  </section>
  if (row.kind === 'received') return <section {...attrs} className="line-block bubble-block assistant">
    <Message row={row} settings={actions.settings}/>
  </section>
  return <div {...attrs} className={'line-block text-line ' + className}>{textLine(row, actions.settings)}</div>
}, (a, b) => a.actions === b.actions && a.className === b.className && sameLine(a.row, b.row))

function select(first: Element, last: Element) {
  const range = document.createRange()
  range.setStart(first, 0)
  range.setEnd(last, last.childNodes.length)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

export function jump(history: HTMLElement, first: number, last: number) {
  const box = history.parentElement!
  const start = box.querySelector(`[data-line="${first}"]`), end = box.querySelector(`[data-line="${last}"]`)
  if (!start || !end) return false
  history.focus({ preventScroll: true })
  select(start, end)
  box.scrollTop += start.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 2
  return true
}

function historyKey(event: KeyboardEvent, actions: HistoryActions) {
  if (event.altKey || event.nativeEvent.isComposing) return
  if ((event.key === 'End' && (event.metaKey || event.ctrlKey)) || (event.metaKey && event.key === 'ArrowDown')) event.preventDefault()
  const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform)
  if (event.metaKey !== mac || event.ctrlKey === mac) return
  const key = event.key.toLowerCase()
  if (!(key === 'a' && !event.shiftKey || key === 'c' && event.shiftKey)) return
  event.preventDefault()
  const selection = window.getSelection()
  if (!selection?.rangeCount) return
  function row(node: Node) {
    const line = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-line]')
    return line && event.currentTarget.contains(line) ? line : null
  }
  if (key === 'a') {
    const current = row(selection.focusNode!)
    if (current) select(current, current)
  } else {
    const range = selection.getRangeAt(0)
    const start = row(range.startContainer), end = row(range.endContainer)
    if (!start || !end) return
    // A selection ending at the start of a line excludes that line.
    const before = document.createRange()
    before.setStart(end, 0)
    before.setEnd(range.endContainer, range.endOffset)
    let last = end
    if (end !== start && !before.toString()) {
      while (last.previousElementSibling) {
        last = last.previousElementSibling as HTMLElement
        if (last.dataset.line) break
      }
    }
    actions.copy(Number(start.dataset.line), Number(last.dataset.line))
  }
}

export const History = memo(function History({ host, rows, actions }: {
  host: Ref<HTMLDivElement>; rows: Line[]; actions?: HistoryActions
}) {
  let previous = ''
  return <div className="editor-host history" ref={host} tabIndex={0} role="region" aria-label="stream"
    onKeyDown={e => actions && historyKey(e, actions)}
    onClick={e => {
      const link = (e.target as Element).closest('a[href]')
      if (!link || link.matches('.recipient-tag, .message-author, [download]')) return
      e.preventDefault()
      if (window.getSelection()?.isCollapsed) actions?.link(link.getAttribute('href')!)
    }}>
    <div className="history-lines">{actions && rows.map((row, i) => {
      const { day } = lineClock(row)
      const divider = day && day !== previous
      if (day) previous = day
      return <Fragment key={row.id}>
        {divider && <div className="stream-day">{day}</div>}
        <Row row={row} actions={actions} className={lineClass(row, rows[i - 1])}/>
      </Fragment>
    })}</div>
  </div>
})
