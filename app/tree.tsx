import { Fragment, useEffect, useState } from 'react'
import type { Settings } from '../lib/types'

type Agent = { address: string; active: boolean; reacting: boolean; failed: boolean }
type Props = {
  address: string; settings?: Settings; online: boolean; collecting: boolean
  inboxCount: number; collect(): void
}

// Never queue a tree read behind stream traffic or create an activity subscription.
function useTree(root: string) {
  const [agents, setAgents] = useState<Agent[]>([])
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let timer: number, pending = false
    const controller = new AbortController()
    async function poll() {
      clearTimeout(timer)
      if (document.hidden || pending || controller.signal.aborted) return
      pending = true
      try {
        const response = await fetch('/api/tree', { headers: { 'x-rootnet-client': '1' }, cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) })
        if (!response.ok) throw Error('tree unavailable')
        const data: Agent[] = await response.json()
        setAgents(data.filter(a => a.address === root || a.address.startsWith(root + '/@')))
        setAvailable(true)
      } catch { if (!controller.signal.aborted) setAvailable(false) }
      finally {
        pending = false
        if (!controller.signal.aborted && !document.hidden) timer = window.setTimeout(poll, 1500)
      }
    }
    void poll()
    document.addEventListener('visibilitychange', poll)
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', poll) }
  }, [root])
  return { agents, available }
}

function Address({ address }: { address: string }) {
  const parts = address.split('/')
  return <span className="address">{parts.map((name, i) =>
    <Fragment key={i}>/<a href={'/' + parts.slice(0, i + 1).join('/')}>{name}</a></Fragment>
  )}</span>
}

export function Tree({ address, settings, online, inboxCount, collecting, collect }: Props) {
  const [expanded, setExpanded] = useState(new Set([address]))
  const { agents, available } = useTree(address)
  const children = new Map<string, string[]>()
  const nodes = new Map(agents.map(a => [a.address, a]))
  for (const a of agents) {
    if (a.address === address) continue
    const parent = a.address.slice(0, a.address.lastIndexOf('/'))
    const group = children.get(parent) ?? []
    group.push(a.address)
    children.set(parent, group)
  }
  function dot(id: string, summary = false) {
    const agent = nodes.get(id)
    const state = !available || !agent?.active ? 'offline'
      : agent.reacting ? 'active' : agent.failed ? 'failed' : 'idle'
    if (summary && (state === 'idle' || state === 'offline')) return null
    const label = id + ' ' + state
    return <span key={id} className="activity" data-state={state} role="img" aria-label={label} title={label}/>
  }
  function summary(id: string): React.ReactNode {
    return <Fragment key={id}>{dot(id, true)}{children.get(id)?.map(summary)}</Fragment>
  }
  function row(id: string): React.ReactNode {
    const group = children.get(id), show = expanded.has(id)
    const name = id.split('/').at(-1)
    return <li key={id}>
      <div className="agent-row" aria-current={id === address ? 'page' : undefined}>
        {group && <button aria-expanded={show} aria-label={'children of ' + name} onMouseDown={e => e.preventDefault()} onClick={() => {
          const next = new Set(expanded)
          if (show) next.delete(id); else next.add(id)
          setExpanded(next)
        }}><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M5 3.5 8.5 7 5 10.5"/></svg></button>}
        {dot(id)}
        {id === address ? <Address address={address}/> : <a title={id} href={'/' + id}>{name}</a>}
        {!show && group?.map(summary)}
      </div>
      {group && show && <ul>{group.map(row)}</ul>}
    </li>
  }
  return <nav className="tree" aria-label="agents">
    <ul>{row(address)}</ul>
    {settings?.inbox && inboxCount > 0 && <button className="inbox" disabled={!online || collecting} aria-keyshortcuts="Meta+Shift+P"
      aria-label={'inbox · ' + inboxCount + ' pending'} title="collect inbox · ⌘⇧P"
      onMouseDown={e => e.preventDefault()} onClick={collect}>{inboxCount}</button>}
  </nav>
}
