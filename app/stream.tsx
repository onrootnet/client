'use client'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { History, jump, type HistoryActions } from './history'
import { canvas } from '../lib/canvas'
import { draftStore } from '../lib/draft'
import { Connection, type Activity } from '../lib/connection'
import { makeEditor } from '../lib/editor'
import { agentAddress, lineAddress, parseReference, plain, soft, shortAddress, submission, describe, type project } from '../lib/stream'
import { AgentPanes } from './agent-page'
import type { AgentPage, Experience, Line, Settings } from '../lib/types'

export default function Stream() {
  const [address] = useState(() => {
    try { return decodeURIComponent(location.pathname.slice(1)) }
    catch { return '' }
  })
  const [page, setPage] = useState<AgentPage>()
  const [visiting, setVisiting] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLElement>(null)
  const writer = useRef<HTMLDivElement>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [actions, setActions] = useState<HistoryActions>()
  const send = useRef<() => void>(() => {})
  const dialog = useRef<HTMLDialogElement>(null)
  const editor = useRef<ReturnType<typeof makeEditor> | null>(null)
  const connection = useRef<Connection | null>(null)
  const [settings, setSettings] = useState<Settings>()
  const [inboxCount, setInboxCount] = useState(0)
  const [activity, setActivity] = useState<Activity>({ state: 'offline' })
  const [online, setOnline] = useState(true)
  const [collecting, setCollecting] = useState(false)
  const [uploads, setUploads] = useState(0)
  const [notice, setNotice] = useState('')
  const [mode, setMode] = useState<'empty' | 'thought' | 'message'>('empty')
  const [preview, setPreview] = useState<{ target: string; rows: Experience[] }>()
  const error = (cause: unknown) => setNotice(cause instanceof Error ? cause.message : String(cause))

  const link = useCallback((target: string) => {
    const ref = parseReference(target)
    if (!ref) {
      if (/^https?:\/\//i.test(target)) window.open(target, '_blank', 'noopener,noreferrer')
      return
    }
    const api = connection.current
    if (!api) return
    void api.reference(target).then(rows => {
      if (connection.current !== api) return
      if (ref.address === api.config.address && host.current && jump(host.current, ref.first, ref.last)) return
      setPreview({ target, rows })
      dialog.current?.showModal()
    }).catch(cause => { if (connection.current === api) setNotice(cause.message) })
  }, [])

  useEffect(() => {
    let alive = true, loading = false
    let cm: ReturnType<typeof makeEditor> | undefined
    let layout: ReturnType<typeof canvas> | undefined
    let drafts: ReturnType<typeof draftStore> | undefined
    let current: ReturnType<typeof project> = { lines: [], count: 0 }
    const submitted = new Set<number>()
    const api = new Connection(update, setActivity)
    const report = (cause: unknown) => { if (alive) error(cause) }
    history.scrollRestoration = 'manual'

    function earlier() {
      if (loading || !api.hasPrevious) return
      loading = true
      void api.previous().then(() => {
        loading = false
        if (alive) layout?.position()
      }, cause => { loading = false; report(cause) })
    }
    function update(next: ReturnType<typeof project>, prepend: boolean) {
      if (!alive) return
      current = next
      setInboxCount(next.count)
      if (!layout) return
      let saved = false
      for (const line of next.lines) if (submitted.delete(line.id)) saved = true
      layout.update(() => flushSync(() => setLines(next.lines)), prepend, saved)
      cm?.refreshRanges()
    }
    async function submit(text: string) {
      const { thought, recipients } = submission(text, api.config.settings)
      cm!.replaceDraft('')
      cm!.view.focus()
      try {
        const warning = await api.submit(thought, recipients, index => submitted.add(index))
        if (warning) report(warning)
        drafts!.flush()
      } catch (cause) {
        if (!alive) return
        const rest = plain(cm!.view.state.doc.toString())
        cm!.replaceDraft(text + (rest ? '\n' + rest : ''))
        throw cause
      }
    }
    function drag(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = cm ? 'copy' : 'none'
    }
    function drop(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      if (!cm) return
      const files = Array.from(event.dataTransfer.files)
      if (!files.length) return
      layout?.followDrop()
      const doc = cm.view.state.doc, text = plain(doc.line(doc.lines).text)
      if (text && !text.trim()) cm.replaceDraft('')
      const saved = text.trim() ? submit(text).then(() => true, cause => {
        report(cause)
        return false
      }) : Promise.resolve(true)
      setUploads(n => n + files.length)
      void api.upload(files, saved).catch(report).finally(() => setUploads(n => n - files.length))
    }
    async function start() {
      connection.current = api
      if (!agentAddress.test(address)) throw Error('invalid agent address')
      const config = await api.open(address)
      if (!alive) return
      document.title = shortAddress(address, config.address) + ' · stream'
      if (config.address !== address) {
        setVisiting(true)
        setSettings(config.settings)
        await api.visit(address, setPage, setOnline)
        return
      }
      setSettings(config.settings)
      // Offline autosaves must not overwrite a warning about an uncertain send.
      drafts = draftStore(api, cause => {
        if (alive) setNotice(current => current || (cause instanceof Error ? cause.message : String(cause)))
      })
      function classify(text: string) {
        if (!text.trim()) return setMode('empty')
        setMode(submission(text, config.settings).recipients.length ? 'message' : 'thought')
      }
      const handlers: Parameters<typeof makeEditor>[3] = {
        draft(text) { drafts!.change(text); classify(text) },
        ranges: text => api.ranges(text),
        link,
        submit: text => void submit(text).catch(report)
      }
      cm = makeEditor(writer.current!, drafts.initial, config.settings, handlers)
      editor.current = cm
      flushSync(() => {
        setActions({
          settings: config.settings, link,
          assetURL: name => api.assetURL(name),
          copy: (first, last) => void navigator.clipboard.writeText(lineAddress(config.address, first, last)).catch(report)
        })
        setLines(current.lines)
        classify(drafts!.initial)
      })
      send.current = () => {
        const text = plain(cm!.view.state.doc.toString())
        if (text.trim() && !cm!.view.composing) handlers.submit(text)
      }
      const view = cm.view
      view.dispatch({ selection: { anchor: view.state.doc.length } })
      if (!matchMedia('(pointer: coarse)').matches) view.focus()
      layout = canvas(surface.current!, host.current!, view, earlier)
      void api.watch(setOnline).catch(report)
    }
    function canWrite(event: Event) {
      const target = event.target
      return cm && !cm.view.hasFocus && !dialog.current?.open && !event.defaultPrevented &&
        target instanceof HTMLElement && !target.closest('a, button, input, textarea, select, summary, audio, video, [contenteditable=true], [role=textbox]') &&
        window.getSelection()?.isCollapsed
    }
    function shortcuts(event: KeyboardEvent) {
      if (!cm || event.isComposing || event.keyCode === 229 || cm.view.composing || dialog.current?.open) return
      if (event.metaKey && event.shiftKey && !event.altKey && !event.ctrlKey && event.key.toLowerCase() === 'p') {
        const button = document.querySelector<HTMLButtonElement>('button.inbox')
        if (button && !button.disabled) { event.preventDefault(); if (!event.repeat) button.click() }
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey || !canWrite(event)) return
      if (event.key.length === 1 || event.key === 'Dead') cm.view.focus()
      else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); cm.view.focus() }
    }
    function paste(event: ClipboardEvent) {
      if (!cm || cm.view.composing || !canWrite(event)) return
      const text = event.clipboardData?.getData('text/plain')
      if (!text) return
      event.preventDefault()
      cm.view.focus()
      cm.view.dispatch({ ...cm.view.state.replaceSelection(soft(text)), userEvent: 'input.paste', scrollIntoView: true })
    }
    window.addEventListener('paste', paste, true)
    const pointer = () => document.documentElement.setAttribute('data-pointer', '')
    window.addEventListener('pointermove', pointer)
    window.addEventListener('dragover', drag, true)
    window.addEventListener('drop', drop, true)
    window.addEventListener('keydown', shortcuts, true)
    function leave() {
      drafts?.flush()
      api?.close()
    }
    function restore(event: PageTransitionEvent) { if (event.persisted) location.reload() }
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', restore)
    void start().catch(report)
    return () => {
      alive = false
      window.removeEventListener('pointermove', pointer)
      window.removeEventListener('dragover', drag, true)
      window.removeEventListener('drop', drop, true)
      window.removeEventListener('keydown', shortcuts, true)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', restore)
      layout?.destroy()
      window.removeEventListener('paste', paste, true)
      drafts?.flush()
      api?.close()
      cm?.view.destroy()
      editor.current = null
      connection.current = null
    }
  }, [address, link])

  const referenceDialog = <dialog ref={dialog} className="reference" onClose={() => { setPreview(undefined); editor.current?.view.focus() }}>
      <button onClick={() => dialog.current?.close()} aria-label="close reference">×</button>
      <small>{preview?.target}</small>
      {preview?.rows.map(row => <p key={row.index}><small>{row.index}</small> {row.metadata.redacted ? '[redacted]' : describe(row.content)}</p>)}
    </dialog>

  const parts = address.split('/')
  const label = (settings?.viewer ?? '') + '/@π ' + activity.state + (activity.error ? ' — ' + activity.error : '')
  const navigation = <>
    <nav className="address" aria-label="current address">{parts.map((name, i) =>
      <Fragment key={i}>
        {i > 0 && '/'}
        {i === parts.length - 1 ? name : <a href={'/' + parts.slice(0, i + 1).join('/')}>{name}</a>}
      </Fragment>
    )}</nav>
    <div className="pi-feed">
      {settings?.inbox && inboxCount > 0 && <button className="inbox" disabled={!online || collecting} aria-keyshortcuts="Meta+Shift+P"
        aria-label={'inbox · ' + inboxCount + ' pending'} title="collect inbox · ⌘⇧P"
        onMouseDown={e => e.preventDefault()} onClick={() => {
          setCollecting(true)
          void connection.current!.action('call', { tool: settings.inbox!.tool, input: {} }).catch(error).finally(() => setCollecting(false))
        }}>{inboxCount}</button>}
      <span className="activity" data-state={activity.state} role="img" aria-label={label} title={label}/>
    </div>
  </>
  if (visiting) return <main>
    {navigation}
    {referenceDialog}
    {page && settings ? <AgentPanes page={page} settings={settings} address={address} link={link}
      older={() => connection.current!.older(address).catch(error)} /> :
      <div className="opening">{notice || (online ? 'opening stream…' : 'offline')}</div>}
    {page && (notice || !online) && <div className="notice" role="status">{notice || 'offline'}</div>}
  </main>

  return <main>
    {navigation}
    <section className="canvas" ref={surface}>
      <History host={host} rows={lines} actions={actions} />
      <div className="writing">
        <div className="composer" data-mode={mode}
          onClick={e => { if (e.target === e.currentTarget) editor.current?.view.focus() }}>
          <div className="editor-host writer" ref={writer}/>
          {mode !== 'empty' && <button className="submit" aria-label={mode === 'message' ? 'send message' : 'save thought'}
            onMouseDown={e => e.preventDefault()} onClick={() => send.current()}>
            {mode === 'message' ?
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M10 16V4m-5 5 5-5 5 5"/></svg> :
              'save'}
          </button>}
        </div>
      </div>
    </section>
    {!settings && <div className="opening">{notice || 'opening your stream…'}</div>}
    {uploads > 0 && !notice && <div className="notice" role="status">saving {uploads === 1 ? 'file' : 'files'}…</div>}
    {notice && settings && <div className="notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="dismiss">×</button></div>}
    {referenceDialog}
  </main>
}
