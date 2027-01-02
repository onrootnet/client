import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type Ref } from 'react'
import { linkSpans, messageLink, receivedMessage, sameLine } from './chat-format'
import { ExperienceIndex } from './navigation'
import { codeBlock } from './action-json'
import { mediaType } from './assets.mjs'
import { lineClock, useClock } from './line-clock'
import { plain, shortAddress, tagPattern } from './stream'
import type { Line, Settings } from './types'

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
  const external = url && new URL(url, location.href).origin !== location.origin
  return <a href={url} download={name} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}>
    {name}{failed && (!url || external) && ' (unavailable)'}
  </a>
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
  const text = plain(row.text)
  const to = row.kind === 'sent' ? row.recipient : undefined
  const links = linkSpans(text)
  // A saved message records its destination, not the sender’s alias table.
  const recipients = []
  if (to) {
    for (const match of text.matchAll(tagPattern)) {
      const label = match[1]
      if (label && (label === to || to.endsWith('/' + label))) {
        recipients.push({ start: match.index, end: match.index + label.length, label, to })
      }
    }
  }
  const parts = []
  function destination(target: string, label: string, key: string | number) {
    const receipt = row.deliveries?.[target]
    return <a key={key} {...messageLink('/' + target)} data-receipt={receipt} data-destination
      title={receipt ? target + ' · ' + receipt : target}>{shortAddress(label, settings.viewer)}</a>
  }
  if (to && !recipients.length) parts.push(destination(to, to, 'to'), ': ')
  let end = 0
  for (const span of [...links, ...recipients].sort((a, b) => a.start - b.start)) {
    parts.push(text.slice(end, span.start))
    if ('to' in span) parts.push(destination(span.to, span.label, span.start))
    else {
      const label = shortAddress(span.label, settings.viewer)
      parts.push(<a key={span.start} className="line-link" {...messageLink(span.href)}
        title={label !== span.href ? span.href : undefined}>{label}</a>)
    }
    end = span.end
  }
  parts.push(text.slice(end))
  return parts
}

export function MessageBubble({ row, settings, ...attrs }: { row: Line; settings: Settings }) {
  if (row.kind === 'sent') return <section {...attrs} className="line-block sent">
    <div className="outgoing">{textLine(row, settings)}</div>
  </section>
  return <section {...attrs} className="line-block bubble-block assistant">
    <Message row={row} settings={settings}/>
  </section>
}

export function followLink(event: MouseEvent, open: (target: string) => void) {
  const link = (event.target as Element).closest('a[href]')
  if (!link) return
  if (link.matches('[target="_blank"]')) {
    if (!window.getSelection()?.isCollapsed) event.preventDefault()
  } else if (!link.matches('[href^="/@"], [download]')) {
    event.preventDefault()
    if (window.getSelection()?.isCollapsed) open(link.getAttribute('href')!)
  }
}

const Row = memo(function Row({ row, actions, time }: { row: Line; actions: HistoryActions; time: string }) {
  const attrs = { 'data-line': row.id, 'data-start-time': time }
  if (row.asset) return <section {...attrs} className="line-block asset-block">
    <Asset name={row.asset} actions={actions}/>
  </section>
  if (row.kind === 'action') return <section {...attrs} className="line-block action-block">
    <Action text={row.text}/>
  </section>
  if (row.kind === 'sent' || row.kind === 'received') return <MessageBubble {...attrs} row={row} settings={actions.settings}/>
  return <div {...attrs} className={'line-block text-line ' + row.kind}>{textLine(row, actions.settings)}</div>
}, (a, b) => a.time === b.time && a.actions === b.actions && sameLine(a.row, b.row))

function select(first: Element, last: Element) {
  const range = document.createRange()
  range.setStart(first, 0)
  range.setEnd(last, last.childNodes.length)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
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
    const line = (node instanceof Element ? node : node.parentElement)?.closest('.history-row')?.querySelector<HTMLElement>('[data-line]')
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
      const previous = end.parentElement!.previousElementSibling
      last = (previous?.matches('.stream-day') ? previous.previousElementSibling : previous)
        ?.querySelector<HTMLElement>('[data-line]') ?? end
    }
    actions.copy(Number(start.dataset.line), Number(last.dataset.line))
  }
}

export const History = memo(function History({ host, rows, actions }: {
  host?: Ref<HTMLDivElement>; rows: Line[]; actions?: HistoryActions
}) {
  const now = useClock(rows)
  let previous = ''
  return <div className="editor-host history" ref={host} tabIndex={0} role="region" aria-label="stream"
    onKeyDown={e => actions && historyKey(e, actions)}
    onClick={e => { if (actions) followLink(e, actions.link) }}>
    <div className="history-lines">{actions && rows.map(row => {
      const { day, time } = lineClock(row, now)
      const divider = day && day !== previous
      if (day) previous = day
      return <Fragment key={row.id}>
        {divider && <div className="stream-day">{day}</div>}
        <div className="history-row">
          {actions.settings.viewer && <ExperienceIndex address={actions.settings.viewer} index={row.id}/>}
          <Row row={row} actions={actions} time={time}/>
        </div>
      </Fragment>
    })}</div>
  </div>
})
