'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { EditorView } from '@codemirror/view'
import { Connection } from '../lib/connection'
import { makeEditor } from '../lib/editor'
import { agentAddress, lineAddress, parseReference, plain, shortAddress, submission, tags, describe, type project } from '../lib/stream'
import { Address, AgentPanes } from './agent-page'
import type { AgentPage, Experience, Settings } from '../lib/types'

const idle = { active: false, count: 0, failure: null as string | null }
const editNotice = 'edit saved. only new thoughts send messages to tagged agents.'

function draftVisible(view: EditorView, last = view.lineBlockAt(view.state.doc.length)) {
  const bounds = view.scrollDOM.getBoundingClientRect(), top = view.documentTop
  return top + last.top < bounds.bottom && top + last.bottom > bounds.top
}

// CodeMirror remeasures offscreen lines as they enter the viewport.
// Anchor to the draft position instead of an estimated scroll height.
function scrollToLatest(view: EditorView, focus = false) {
  const end = view.state.doc.length
  view.dispatch({
    selection: focus ? { anchor: end } : undefined,
    effects: EditorView.scrollIntoView(end, { y: 'start', yMargin: 48 })
  })
  if (focus) {
    // Finish the jump before focusing so the offscreen draft guard doesn't
    // release focus while the scroll target is still pending.
    view.coordsAtPos(end)
    view.focus()
  }
}

export default function Stream() {
  const [address] = useState(() => {
    try { return decodeURIComponent(location.pathname.slice(1)) }
    catch { return '' }
  })
  const [page, setPage] = useState<AgentPage>()
  const [visiting, setVisiting] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const inbox = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const editor = useRef<ReturnType<typeof makeEditor> | null>(null)
  const connection = useRef<Connection | null>(null)
  const [settings, setSettings] = useState<Settings>()
  const [status, setStatus] = useState(idle)
  const [online, setOnline] = useState(true)
  const [collecting, setCollecting] = useState(false)
  const [uploads, setUploads] = useState(0)
  const [notice, setNotice] = useState('')
  const [away, setAway] = useState(false)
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
      if (ref.address === api.config.address && editor.current?.jump(ref.first, ref.last)) return
      setPreview({ target, rows })
      dialog.current?.showModal()
    }).catch(cause => { if (connection.current === api) setNotice(cause.message) })
  }, [])

  useEffect(() => {
    let alive = true, opening = true, loading = false, frame = 0, followingDrop = false
    let api: Connection, cm: ReturnType<typeof makeEditor> | undefined
    let current: ReturnType<typeof project> = { lines: [], ...idle }
    let timer: ReturnType<typeof setTimeout> | undefined, draft: string | undefined
    const report = (cause: unknown) => { if (alive) error(cause) }
    history.scrollRestoration = 'manual'

    function writeDraft() {
      clearTimeout(timer)
      if (draft === undefined) return
      void api.saveDraft(draft).catch(report)
      draft = undefined
    }
    function changeDraft(text: string) {
      setNotice(current => current === editNotice ? '' : current)
      void api.previewDraft(text).catch(report)
      clearTimeout(timer)
      draft = text
      timer = setTimeout(writeDraft, 120)
    }
    function measure() {
      frame = 0
      if (!cm || !alive) return
      const view = cm.view, box = view.scrollDOM
      const last = view.lineBlockAt(view.state.doc.length)
      const room = Math.max(0, box.clientHeight - last.height - 48)
      view.dom.style.setProperty('--tail-room', room + 'px')
      if (followingDrop && view.state.selection.main.head === view.state.doc.length) {
        const overflow = view.documentTop + last.bottom - box.getBoundingClientRect().bottom + 40
        if (overflow > 1) box.scrollTop += overflow
      }
      const outside = !draftVisible(view, last)
      setAway(outside)
      // Typing into a focused, offscreen draft makes the browser reveal it.
      const { doc, selection } = view.state
      if (!opening && !followingDrop && outside && view.hasFocus && !view.composing && selection.main.empty &&
          selection.main.head >= doc.line(doc.lines).from) view.contentDOM.blur()
      // Start fetching before a fast scroll hits the first loaded line.
      const threshold = Math.max(120, Math.min(box.clientHeight, (box.scrollHeight - box.clientHeight) / 2))
      if (!opening && !loading && api.hasPrevious && box.scrollTop < threshold) {
        loading = true
        const height = box.scrollHeight
        void api.previous().then(() => {
          if (height === box.scrollHeight) scroll()
        }).catch(report).finally(() => { loading = false })
      }
    }
    function scroll() { if (!frame && alive) frame = requestAnimationFrame(measure) }

    function update(next: ReturnType<typeof project>, prepend: boolean) {
      if (!alive) return
      current = next
      setStatus({ active: next.active, count: next.count, failure: next.failure })
      if (cm) {
        cm.apply(next.lines, prepend)
        scroll()
      }
    }
    async function submit(text: string) {
      const { thought, recipients } = submission(text, api.config.settings)
      cm!.replaceDraft('')
      try {
        const warning = await api.submit(thought, recipients)
        if (warning) report(warning)
        writeDraft()
      } catch (cause) {
        if (!alive) return
        const doc = cm!.view.state.doc, rest = plain(doc.line(doc.lines).text)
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
      followingDrop = draftVisible(cm.view)
      cm.finishEditing()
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
      api = new Connection(update)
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
      cm = makeEditor(host.current!, current.lines, config.draft || '', config.settings, {
        scroll, draft: changeDraft,
        ranges: text => api.ranges(text),
        assetURL: name => api.assetURL(name),
        link,
        copy: (first, last) => void navigator.clipboard.writeText(lineAddress(config.address, first, last)).catch(report),
        save(id, text) {
          void api.action('editExperience', { index: id, content: text })
            .then(() => {
              if (!alive) return
              cm?.saved(id, true)
              if (tags(text, config.settings).length) setNotice(current => current || editNotice)
            }).catch(cause => { cm?.saved(id, false); report(cause) })
        },
        submit: text => void submit(text).catch(report)
      })
      editor.current = cm
      void api.previewDraft(config.draft).catch(report)
      const view = cm.view
      view.dispatch({ selection: { anchor: view.state.doc.length } })
      view.focus()
      measure()
      function settle() {
        if (!alive || !opening) return
        scrollToLatest(view)
        scroll()
      }
      settle()
      void document.fonts.ready.then(() => requestAnimationFrame(settle))
      void api.watch(setOnline).catch(report)
    }
    const shortcuts = (event: KeyboardEvent) => {
      if (!cm || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || !event.shiftKey || dialog.current?.open) return
      const button = event.key === 'P' ? inbox.current : null
      if (button && !button.disabled) { event.preventDefault(); if (!event.repeat) button.click() }
    }
    // Media can grow after the last upload response. Keep the draft in view
    // until the reader moves, including when the header reduces available room.
    function loaded(event: Event) {
      if (!(event.target instanceof HTMLElement) || !event.target.closest('.asset-block')) return
      if (followingDrop) scroll()
    }
    function interact() { opening = false; followingDrop = false; scroll() }
    const events = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const
    for (const event of events) window.addEventListener(event, interact, { capture: true, passive: true })
    const pointer = () => document.documentElement.setAttribute('data-pointer', '')
    window.addEventListener('pointermove', pointer)
    window.addEventListener('dragover', drag, true)
    window.addEventListener('drop', drop, true)
    window.addEventListener('load', loaded, true)
    window.addEventListener('loadedmetadata', loaded, true)
    window.addEventListener('keydown', shortcuts, true)
    function leave() {
      writeDraft()
      api?.close()
    }
    function restore(event: PageTransitionEvent) { if (event.persisted) location.reload() }
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', restore)
    window.addEventListener('resize', scroll)
    void start().catch(report)
    return () => {
      alive = false
      for (const event of events) window.removeEventListener(event, interact, true)
      window.removeEventListener('pointermove', pointer)
      window.removeEventListener('dragover', drag, true)
      window.removeEventListener('drop', drop, true)
      window.removeEventListener('load', loaded, true)
      window.removeEventListener('loadedmetadata', loaded, true)
      window.removeEventListener('keydown', shortcuts, true)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('resize', scroll)
      cancelAnimationFrame(frame)
      writeDraft()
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

  if (visiting) return <main>
    {referenceDialog}
    <Address address={address} />
    {page && settings ? <AgentPanes page={page} settings={settings} address={address} link={link}
      older={() => connection.current!.older(address).catch(error)} /> :
      <div className="opening">{notice || (online ? 'opening stream…' : 'offline')}</div>}
    {page && (notice || !online) && <div className="notice" role="status">{notice || 'offline'}</div>}
  </main>

  const state = !online ? 'offline' : status.failure ? 'failed' : status.active ? 'active' : 'idle'
  const label = !online ? 'offline' : status.failure ? settings?.activity + ' failed — ' + status.failure
    : settings?.activity + (status.active ? ' is working' : ' is resting')
  return <main>
    <Address address={address} />
    <div className="editor-host" ref={host} />
    {!settings && <div className="opening">{notice || 'opening your stream…'}</div>}
    {settings && <div className="pi-feed" data-state={state}>
      {settings.inbox && <button type="button" ref={inbox} className="inbox" disabled={!online || !status.count || collecting}
        aria-label={'inbox · ' + status.count + ' pending'} title="open inbox · shift+p" aria-keyshortcuts="Shift+P"
        onMouseDown={e => e.preventDefault()} onClick={() => {
          setCollecting(true)
          void connection.current!.action('call', { tool: settings.inbox!.tool, input: {} }).catch(error).finally(() => setCollecting(false))
        }}>
        {status.count > 0 && <span className="pi-count">{status.count}</span>}
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 13 6 5h12l3 8v6H3zM3 13h5l2 3h4l2-3h5"/>
        </svg>
      </button>}
      {(settings.activity || !online) && <span className="pi-dot" role="status" title={label} aria-label={label}/>}
    </div>}
    {away && <button type="button" className="return-to-latest" aria-label="return to latest line"
      onMouseDown={e => e.preventDefault()}
      onClick={() => scrollToLatest(editor.current!.view, true)}>↓</button>}
    {uploads > 0 && !notice && <div className="notice" role="status">saving {uploads === 1 ? 'file' : 'files'}…</div>}
    {notice && settings && <div className="notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="dismiss">×</button></div>}
    {referenceDialog}
  </main>
}
