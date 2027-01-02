import { memo, useLayoutEffect, useRef, type Ref } from 'react'
import type { AgentPage } from './browse'
import { lineClock, useClock } from './line-clock'
import { describe, lineAddress, parseReference, project } from './stream'
import type { Experience, Settings } from './types'
import { followLink, MessageBubble } from './history'

type ReaderContext = { address: string; settings: Settings; link: (target: string) => void }

function actionArgs({ function: fn, args }: Experience['content']) {
  if (fn === 'react') return ''
  if (fn === 'listen') return args.event
  return describe(args).slice(0, 1024)
}

function observation({ metadata, content }: Experience, address: string) {
  const source = metadata.event ?? metadata.source
  const ref = parseReference(source ?? '')
  const origin = ref?.address === address ? `[${ref.first}]` : source
  const timer = metadata.function === 'emit' && source === `@time/events/${content?.timestamp}`
  const result = metadata.redacted ? '[redacted]' : timer ? '' : describe(content).slice(0, 1024)
  return [metadata.function, origin, result].filter(Boolean).join(' ')
}

const Entry = memo(function Entry({ row, address, expanded, settings, link, time }: ReaderContext & {
  row: Experience; expanded: boolean; time: string
}) {
  const { index, type, metadata, content } = row
  const error = metadata.failed || metadata.rejected
  const fn = type === 'action' ? content?.function : metadata.function
  const text = metadata.redacted ? '[redacted]' : content
  const target = lineAddress(address, index)
  // Project only this message: a selection may omit or repeat its receipt.
  const message = !expanded && !error && !metadata.redacted && fn === 'message'
    ? project([row], address, settings).lines[0] : undefined
  if (message) message.deliveries = undefined
  return <div data-line={index} data-dated={time.includes('|') || undefined} className={'entry ' + type + (error ? ' error' : message ? ' message' : '')}>
    {message ? <a className="index" href={'/' + target} target="_blank" rel="noopener">[{index}]</a>
      : <span className="index">[{index}]</span>}
    <time dateTime={metadata.timestamp}>{time}</time>
    {expanded ? <pre className="action-json">{JSON.stringify({ type, content: text, metadata }, null, 2)}</pre>
      : type === 'thought' ? <div className="text-line">{text}</div>
      : message ? <div onClick={event => {
          if (!followLink(event, link) && window.getSelection()?.isCollapsed) link(target)
        }}>
          <MessageBubble row={message} settings={settings}/>
        </div>
      : <a className="compact" href={'/' + target} target="_blank" rel="noopener">
          {type === 'action'
            ? <><span>{fn || type}(</span>{metadata.redacted ? text : actionArgs(content)}<span>)</span></>
            : <><span>observed:</span> {observation(row, address)}</>}
        </a>}
  </div>
})

export function Reader({ address, resource, page, older, host, settings, link }: ReaderContext & {
  resource: string; page?: AgentPage; older?: () => Promise<void>; host?: Ref<HTMLElement>
}) {
  const now = useClock(page?.rows, page?.live)
  const stamp = (row: Experience) => lineClock({ createdAt: row.metadata.timestamp }, now).time
  const segment = resource !== 'attention' && resource !== 'stream'
  const expanded = /^stream\[-?\d+\]$/.test(resource)
  const liveHost = useRef<HTMLElement>(null)
  const follow = useRef(!segment)
  const loading = useRef(false)
  const previous = useRef<{ first?: number; height: number }>(null)
  useLayoutEffect(() => {
    if (!older || !page) return
    const box = liveHost.current!
    const before = previous.current
    if (follow.current) box.scrollTop = box.scrollHeight
    else if (before?.first !== undefined && page.first !== undefined && page.first < before.first) {
      box.scrollTop += box.scrollHeight - before.height
    }
    previous.current = { first: page.first, height: box.scrollHeight }
    const scroll = () => {
      follow.current = !segment && box.scrollHeight - box.scrollTop - box.clientHeight < 12
      if (page.first && box.scrollTop < 80 && !loading.current) {
        loading.current = true
        void older().finally(() => { loading.current = false })
      }
    }
    const frame = requestAnimationFrame(scroll)
    box.addEventListener('scroll', scroll)
    return () => { cancelAnimationFrame(frame); box.removeEventListener('scroll', scroll) }
  }, [page, older, segment])

  return <section className={'canvas reader history' + (segment ? ' segment' : '')} ref={host ?? liveHost}
    aria-label={resource}>
    {page && <div className="history-lines">
      {page.rows.map((row, i) => {
        if (typeof row === 'string') return <a key={i} className="pointer" href={'/' + address + '/pointers/' + row}
          target="_blank" rel="noopener">{row}</a>
        return <Entry key={page.first === undefined ? i : row.index} settings={settings} link={link}
          row={row} time={stamp(row)} address={address} expanded={expanded}/>
      })}
      {page.live && <Entry settings={settings} link={link} row={page.live} time={stamp(page.live)} address={address} expanded={false}/>}
      {segment && <a className="full-stream" href={'/' + address + '/stream'}>view {address}’s {address === settings.viewer ? 'stream' : 'full stream'}</a>}
    </div>}
  </section>
}
