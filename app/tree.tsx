import { useEffect, useState } from 'react'
import type { Settings } from '../lib/types'
import { Address } from './agent-page'

type Agent = { address: string; active: boolean; reacting: boolean; failed: boolean }
type Props = {
  address: string; settings?: Settings; online: boolean; collecting: boolean
  status: { active: boolean; count: number; failure: string | null }; collect(): void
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

const preference = 'stream.tree'
export function Tree({ address, settings, online, status, collecting, collect }: Props) {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(preference) === 'open' } catch { return false } })
  const [expanded, setExpanded] = useState(new Set([address]))
  const { agents, available } = useTree(address)
  const inbox = settings?.inbox?.tool.split('/tools/')[0]
  const pending = inbox && status.count > 0
  useEffect(() => {
    try { localStorage.setItem(preference, open ? 'open' : 'closed') } catch {}
    function shortcut(e: KeyboardEvent) {
      if (e.isComposing || e.altKey || e.ctrlKey || document.querySelector('dialog[open]')) return
      if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        if (!e.repeat) setOpen(value => !value)
      } else if (e.key === 'Escape' && open && matchMedia('(max-width: 860px)').matches) setOpen(false)
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [open])

  const children = new Map<string, string[]>()
  const nodes = new Map(agents.map(a => [a.address, a]))
  const busy = new Set<string>(), failed = new Set<string>()
  for (const a of agents) {
    if (a.address === address) continue
    let parent = a.address.slice(0, a.address.lastIndexOf('/'))
    const group = children.get(parent) ?? []
    group.push(a.address)
    children.set(parent, group)
    while (parent.length >= address.length) {
      if (a.active && a.reacting) busy.add(parent)
      else if (a.active && a.failed) failed.add(parent)
      if (parent === address) break
      parent = parent.slice(0, parent.lastIndexOf('/'))
    }
  }
  function dot(id: string, summary = false) {
    const agent = nodes.get(id)
    const fallback = !available && id === settings?.activity && settings.viewer === address
    const state = !online ? 'offline' : fallback ? status.active ? 'active' : status.failure ? 'failed' : 'offline'
      : !available || !agent?.active ? 'offline' : agent.reacting || (summary && busy.has(id)) ? 'active'
      : agent.failed || (summary && failed.has(id)) ? 'failed' : 'idle'
    const label = id + ' ' + state + (state === 'failed' && id === settings?.activity && status.failure ? ' — ' + status.failure : '')
    return <span className="activity" data-state={state} role="img" aria-label={label} title={label}/>
  }
  const badge = pending && <button className="inbox" disabled={!online || collecting} aria-keyshortcuts="Meta+Shift+P"
    aria-label={'inbox · ' + status.count + ' pending'} title="collect inbox · ⌘⇧P"
    onMouseDown={e => e.preventDefault()} onClick={collect}>{status.count}</button>
  function row(id: string): React.ReactNode {
    const group = children.get(id), show = expanded.has(id)
    const name = id.split('/').at(-1)
    const hiddenActivity = !show && (busy.has(id) || failed.has(id)) && available && online
    return <li key={id}>
      <div className="agent-row" aria-current={id === address ? 'page' : undefined}>
        {group ? <button aria-expanded={show} aria-label={'children of ' + name} onClick={() => {
          const next = new Set(expanded)
          if (show) next.delete(id); else next.add(id)
          setExpanded(next)
        }}><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M5 3.5 8.5 7 5 10.5"/></svg></button> : <span/>}
        {dot(id)}<a title={id} href={'/' + id}>{name}</a>
        {hiddenActivity && <span className="activity" data-state={busy.has(id) ? 'active' : 'failed'} title="descendant activity"/>}
        {id === inbox && badge}
      </div>
      {group && show && <ul>{group.map(row)}</ul>}
    </li>
  }
  const visibleInbox = inbox && nodes.has(inbox) && ![...nodes.keys()].some(id => inbox.startsWith(id + '/') && !expanded.has(id))
  return <>
    <div className="corner">
      <button className="tree-toggle" aria-label="agent tree" aria-expanded={open} aria-keyshortcuts="Meta+B" title="agent tree · ⌘B"
        onMouseDown={e => e.preventDefault()} onClick={() => setOpen(!open)}>
        <svg width="19" height="19" viewBox="0 0 20 20" stroke="currentColor" fill="none" strokeWidth="1.4"><rect x="2" y="3" width="16" height="14" rx="3"/><path d="M7.5 3v14"/></svg>
        {!open && dot(!available && settings?.activity && address === settings.viewer ? settings.activity : address, true)}
      </button>
      {(!open || !visibleInbox) && badge}
      <Address address={address}/>
    </div>
    {open && <>
      <div className="scrim" onClick={() => setOpen(false)}/>
      <nav className="tree" aria-label="agents"><ul>{row(address)}</ul></nav>
    </>}
  </>
}
