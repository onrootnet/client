import { Fragment, memo, useLayoutEffect, useRef } from 'react'
import type { AgentPage } from '../lib/browse'
import { lineClock } from '../lib/line-clock'
import { describe, lineAddress } from '../lib/stream'
import type { Experience } from '../lib/types'

const Entry = memo(function Entry({ row, address, expanded }: {
  row: Experience; address: string; expanded: boolean
}) {
  const { index, type, metadata, content } = row
  const error = metadata.failed || metadata.rejected
  const fn = type === 'action' ? content?.function : metadata.function
  const { time } = lineClock({ createdAt: metadata.timestamp })
  const text = metadata.redacted ? '[redacted]' : content
  return <div data-line={index} className={'entry ' + type + (error ? ' error' : '')}>
    <span className="index">[{index}]</span>
    <time dateTime={metadata.timestamp}>{time}</time>
    {expanded ? <pre className="action-json">{JSON.stringify({ type, content: text, metadata }, null, 2)}</pre>
      : type === 'thought' ? <div className="text-line">{text}</div>
      : <a className="compact" href={'/' + lineAddress(address, index)} target="_blank" rel="noopener">
          <strong>{fn || type}</strong> {describe(type === 'action' && !metadata.redacted ? content.args : text).slice(0, 1024)}
        </a>}
  </div>
})

export function Reader({ address, resource, page, older }: {
  address: string; resource: string; page: AgentPage; older: () => Promise<void>
}) {
  const segment = !!resource && resource !== 'stream'
  const expanded = /^stream\[-?\d+\]$/.test(resource)
  const host = useRef<HTMLElement>(null)
  const follow = useRef(!segment)
  const loading = useRef(false)
  const previous = useRef<{ first?: number; height: number }>(null)
  useLayoutEffect(() => {
    const box = host.current!
    const before = previous.current
    if (follow.current) box.scrollTop = box.scrollHeight
    else if (before?.first !== undefined && page.first !== undefined && page.first < before.first) {
      box.scrollTop += box.scrollHeight - before.height
    }
    previous.current = { first: page.first, height: box.scrollHeight }
    function scroll() {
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

  return <section className={'canvas reader history' + (segment ? ' segment' : '')} ref={host}
    aria-label={resource || 'attention'}>
    <div className="history-lines">
      {page.rows.map((row, i) => {
        if (typeof row === 'string') return <a key={i} className="pointer" href={'/' + address + '/pointers/' + row}
          target="_blank" rel="noopener">{row}</a>
        const prior = page.rows[i - 1]
        const gap = segment && prior && typeof prior !== 'string' && prior.index + 1 !== row.index
        return <Fragment key={page.first === undefined ? i : row.index}>
          {gap && <div className="gap">...</div>}
          <Entry row={row} address={address} expanded={expanded}/>
        </Fragment>
      })}
      {page.live && <Entry row={page.live} address={address} expanded={false}/>}
      {segment && <a className="full-stream" href={'/' + address + '/stream'}>view {address}’s full stream</a>}
    </div>
  </section>
}
