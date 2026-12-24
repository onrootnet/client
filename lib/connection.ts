import type { AgentPage, Conditioning, ClientConfig, Experience, Line } from './types'
import { draftRanges, expandRanges, lineAddress, project } from './stream'

const headers = { 'x-rootnet-client': '1' }

// A denied read or subscription cannot be fixed by reconnecting.
class AccessError extends Error {}

type ThoughtDelta = { index: number; timestamp: string; delta: string }

export class Connection {
  private entries = new Map<number, Experience>()
  private lines: Line[] = []
  private preview = ''
  private cursor = -1
  private first = 0
  private completed = -1
  private queue = Promise.resolve()
  private controller = new AbortController()
  private draftQueue = Promise.resolve()
  private change: (data: ReturnType<typeof project>, prepend: boolean) => void
  config!: ClientConfig

  constructor(change: Connection['change']) {
    this.change = change
  }

  get hasPrevious() { return this.first > 0 }
  close() { this.controller.abort() }

  private async request(path: string, body?: string | File) {
    const res = await fetch('/api/' + path, {
      method: path === 'draft' ? 'PUT' : body === undefined ? 'GET' : 'POST',
      headers, body, cache: 'no-store',
      ...(path === 'draft' ? { keepalive: true } : { signal: this.controller.signal })
    })
    const result = await res.json()
    if (!res.ok) throw Error(result.error)
    return result
  }

  saveDraft(draft: string) {
    const work = this.draftQueue.then(async () => { await this.request('draft', draft) })
    this.draftQueue = work.catch(() => {})
    return work
  }

  // Serialize stream reads and writes. A browser retry may repeat a read, never a send.
  private run<T>(task: () => Promise<T>) {
    const work = this.queue.then(task)
    this.queue = work.then(() => {}, () => {})
    return work
  }

  private render(prepend = false) {
    const { address, settings } = this.config
    const rows = [...this.entries.values()].sort((a, b) => a.index - b.index)
    const data = project(rows, address, settings, this.completed)
    this.lines = data.lines
    this.change(data, prepend)
  }

  private async lookup<T = Experience>(target: string) {
    const { index } = await this.request('action', JSON.stringify({ function: 'look', args: { target } }))
    return { index, rows: await this.resolve<T>(index) }
  }

  private async resolve<T = Experience>(index: number): Promise<T[]> {
    // A look always appends its observation synchronously, before any queued events.
    const obs = await this.request('resolve?index=' + (index + 1))
    if (obs.metadata.source !== lineAddress(this.config.address, index) || !Array.isArray(obs.resolved)) {
      throw new AccessError(obs.content?.error || obs.resolved?.error || 'reference unavailable')
    }
    return obs.resolved
  }

  private async session() {
    const { address, settings } = this.config
    const session = await this.request('session')
    if (session.address !== address) throw Error('agent identity changed')
    settings.viewer = address
    settings.subagents = session.subagents
    return session
  }

  async open(viewing: string) {
    this.config = await this.request('config')
    const { address, settings } = this.config
    const page = viewing === address ? await this.lookup(address + '/stream[-' + settings.pageSize + ':]') : null
    const session = await this.session()
    if (!page) return this.config
    for (const entry of page.rows) this.entries.set(entry.index, entry)
    this.first = page.rows[0].index
    // Recover a badge or activity change outside the opening window by its
    // exact index. This leaves the pagination boundary and read history intact.
    const { latestEvents, completedCalls } = session
    const { inbox, activity } = settings
    if (inbox) this.completed = completedCalls[inbox.tool] ?? -1
    const status = [
      inbox && latestEvents[inbox.event],
      activity && Math.max(latestEvents[activity + '/events/react/start'] ?? -1,
                           latestEvents[activity + '/events/react/end'] ?? -1)
    ]
    for (const index of status) {
      if (typeof index === 'number' && index >= 0 && index < this.first) {
        this.entries.set(index, await this.request('resolve?index=' + index))
      }
    }
    this.cursor = page.index - 1
    await this.catchUp()
    // Browsing other agents can fill a whole page with hidden look records.
    // Find the latest visible row before the editor positions its draft.
    while (!this.lines.length && this.hasPrevious) await this.loadPrevious()
    return this.config
  }

  previous() {
    return this.run(() => this.loadPrevious())
  }

  private async loadPrevious() {
    if (!this.first) return
    const { settings, address } = this.config
    const start = Math.max(0, this.first - settings.pageSize)
    const { rows } = await this.lookup(lineAddress(address, start, this.first - 1))
    for (const entry of rows) this.entries.set(entry.index, entry)
    this.first = start
    // The look and its observation also advance the draft's stream index.
    await this.catchUp(true)
  }

  ranges(text: string, index = this.cursor + 1) {
    const lines = index > this.cursor ? this.lines : this.lines.filter(line => line.id < index)
    return draftRanges(text, this.config.address, lines, index, this.hasPrevious)
  }

  async previewDraft(text: string) {
    this.preview = text
    if (this.ranges(text).some(range => !range.target)) {
      await this.run(() => this.loadRanges(text, true))
    }
  }

  private async loadRanges(text: string, preview = false) {
    let ranges = this.ranges(text)
    while ((!preview || this.preview === text) && ranges.some(range => !range.target)) {
      await this.loadPrevious()
      ranges = this.ranges(text)
    }
    return ranges
  }

  reference(target: string) {
    return this.run(async () => (await this.lookup(target)).rows)
  }

  private async catchUp(prepend = false) {
    const changed = new Set<number>()
    let created = false
    let last = this.cursor
    for (;;) {
      const page = await this.request('stream?after=' + last)
      if (page.address !== this.config.address) throw Error('agent identity changed')
      for (const entry of page.entries as Experience[]) {
        this.entries.set(entry.index, entry)
        if (entry.type !== 'action' || entry.metadata.rejected) continue
        const { function: fn, args } = entry.content
        if (fn === 'create') created = true
        if (fn === 'editExperience' || fn === 'redactExperience') {
          if (this.entries.has(args.index)) changed.add(args.index)
          if (fn === 'redactExperience') {
            for (const previous of this.entries.values()) {
              if (previous.type === 'action' && previous.content.function === 'editExperience' &&
                  previous.content.args.index === args.index) changed.add(previous.index)
            }
          }
        }
      }
      last = page.last
      if (last >= page.end) break
    }
    if (created) await this.session()
    for (const index of changed) {
      const { resolved, ...entry } = await this.request('resolve?index=' + index)
      this.entries.set(index, entry)
    }
    this.cursor = last
    this.render(prepend)
  }

  submit(text: string, recipients: string[]) {
    return this.run(async () => {
      let thought = text
      const relative = this.ranges(text).length > 0
      if (relative) {
        await this.catchUp()
        thought = expandRanges(text, await this.loadRanges(text))
      }
      const { index } = await this.request('thought', thought)
      // Once saved, never restore the draft or retry a possibly successful
      // delivery. Runtime rejections arrive as observations in the live feed.
      if (relative && index !== this.cursor + 1) {
        // Another entry landed between the read and the append. Anchor the
        // saved reference to the actual thought before sharing it.
        try {
          await this.catchUp()
          thought = expandRanges(text, this.ranges(text, index))
          await this.performAction('editExperience', { index, content: thought })
        } catch (cause) {
          return 'thought saved. could not update the range, skipped delivery. ' + (cause as Error).message
        }
      }
      const uncertain: string[] = []
      for (const to of recipients) {
        try {
          await this.request('action', JSON.stringify({
            function: 'message', args: { to, message: thought }, reactToResult: false
          }))
        } catch { uncertain.push(to) }
      }
      return uncertain.length ? 'thought saved. could not confirm delivery to ' + uncertain.join(', ') : ''
    })
  }

  async assetURL(name: string): Promise<string> {
    return (await this.request('asset-url?' + new URLSearchParams({ name }))).url
  }

  // Reserve the whole drop in the write queue before another keystroke can submit.
  upload(files: File[], saved: Promise<boolean>) {
    return this.run(async () => {
      if (!await saved) return
      for (const file of files) {
        try { await this.request('asset?' + new URLSearchParams({ name: file.name }), file) }
        catch (cause) { throw Error(file.name + ' — ' + (cause as Error).message) }
        await this.catchUp()
      }
    })
  }

  action(fn: string, args: object) {
    return this.run(() => this.performAction(fn, args))
  }

  private async performAction(fn: string, args: object) {
    const body = JSON.stringify({ function: fn, args, reactToResult: false })
    const { index } = await this.request('action', body)
    await this.catchUp()
    if (this.entries.get(index)?.metadata.rejected) {
      throw Error(this.entries.get(index + 1)?.content?.error || 'action rejected')
    }
  }

  private visitPage?: AgentPage
  private visitor?: (data: AgentPage) => void
  private live?: Experience
  private frame?: number

  // Only committed rows participate in history, attention and the catch-up cursor.
  private renderVisit() {
    const page = this.visitPage
    if (!page || this.controller.signal.aborted) return
    const last = page.stream.at(-1)!.index
    if (this.live && this.live.index <= last) this.live = undefined
    this.visitor?.(this.live?.index === last + 1
      ? { ...page, live: this.live } : page)
  }

  private extendThought({ index, timestamp, delta }: ThoughtDelta) {
    if (index <= (this.visitPage?.stream.at(-1)?.index ?? -1)) return
    const prefix = this.live?.index === index ? this.live.content : ''
    this.live = { index, type: 'thought', content: prefix + delta, metadata: { timestamp } }
    if (this.frame === undefined) this.frame = requestAnimationFrame(() => {
      this.frame = undefined
      this.renderVisit()
    })
  }

  older(address: string) {
    return this.run(async () => {
      const page = this.visitPage
      const first = page?.stream[0]?.index
      if (!page || !first) return
      const start = Math.max(0, first - this.config.settings.pageSize)
      const { rows } = await this.lookup(lineAddress(address, start, first - 1))
      this.visitPage = { ...page, stream: rows.concat(page.stream) }
      this.renderVisit()
    })
  }

  visit(address: string, change: (data: AgentPage) => void, status: (online: boolean) => void) {
    this.visitor = change
    let attention: number | undefined, conditioning: number | undefined
    const refresh = async (last: number | null) => {
      let stream = this.visitPage?.stream ?? []
      const next = (stream.at(-1)?.index ?? -1) + 1
      if (last === null) {
        // Subscribe before taking the snapshot so appends during opening are queued.
        const size = Math.max(stream.length, this.config.settings.pageSize)
        stream = (await this.lookup(address + '/stream[-' + size + ':]')).rows
      } else if (last >= next) {
        const { rows } = await this.lookup(lineAddress(address, next, last))
        stream = stream.concat(rows)
        if (rows.some(row => row.type === 'action' && !row.metadata.rejected &&
            ['editExperience', 'redactExperience'].includes(row.content.function))) {
          // A redaction also rewrites earlier edit records.
          stream = (await this.lookup(lineAddress(address, stream[0].index, last))).rows
        }
      } else return

      // Keep the original look observations. Resolving them again is passive.
      if (attention === undefined || conditioning === undefined) {
        const a = await this.lookup(address + '/attention')
        const c = await this.lookup<Conditioning>(address + '/conditioning')
        attention = a.index
        conditioning = c.index
        this.visitPage = { stream, attention: a.rows, conditioning: c.rows }
      } else {
        const [a, c] = await Promise.all([this.resolve(attention), this.resolve<Conditioning>(conditioning)])
        this.visitPage = { stream, attention: a, conditioning: c }
      }
      this.renderVisit()
    }
    return this.watch(status, {
      event: address + '/events/experience/end',
      refresh: last => this.run(() => refresh(last))
    })
  }

  async watch(status: (online: boolean) => void, visit?: {
    event: string
    refresh: (last: number | null) => Promise<void>
  }) {
    const signal = this.controller.signal
    while (!signal.aborted) {
      try {
        const response = await fetch(visit ? '/api/events?thoughts=1' : '/api/events', {
          headers, signal,
          ...(visit && { method: 'POST', body: JSON.stringify({ function: 'listen', args: { event: visit.event } }) })
        })
        if (response.status >= 400 && response.status < 500) {
          const { error } = await response.json()
          // Look and listen are independent. A denied subscription may still
          // permit a single snapshot, including the ordinary look actions.
          if (visit && response.status === 403) await visit.refresh(null)
          throw new AccessError(error || 'unable to subscribe')
        }
        if (!response.ok || !response.body) throw Error('offline')
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let pending = '', initial = true
        try {
          while (!signal.aborted) {
            const { value, done } = await reader.read()
            if (done) break
            pending += value
            const frames = pending.split('\n\n')
            pending = frames.pop()!
            if (!frames.length) continue
            if (visit && initial) {
              this.cursor = Number(frames.shift()!.slice(6))
              this.live = undefined
              await visit.refresh(null)
              initial = false
            }
            let end = this.cursor
            for (const frame of frames) {
              const event: number | ThoughtDelta = JSON.parse(frame.slice(6))
              if (typeof event === 'number') end = Math.max(end, event)
              else if (visit) this.extendThought(event)
            }
            if (visit) {
              let latest = -1
              while (this.cursor < end) {
                const page = await this.request('stream?after=' + this.cursor)
                if (page.address !== this.config.address) throw Error('agent identity changed')
                for (const entry of page.entries as Experience[]) {
                  if (entry.metadata.function === 'emit' && entry.metadata.source === visit.event &&
                      Number.isSafeInteger(entry.content?.index)) latest = Math.max(latest, entry.content.index)
                  if (entry.metadata.function === 'revoke' && entry.content?.event === visit.event) {
                    throw new AccessError('permission revoked')
                  }
                }
                this.cursor = page.last
              }
              if (latest >= 0) await visit.refresh(latest)
            } else if (end > this.cursor) {
              await this.run(() => this.catchUp())
            }
            status(true)
          }
        } finally { await reader.cancel() }
      } catch (error) {
        if (error instanceof AccessError) throw error
        // Reopen from the same cursor after a runtime restart.
      }
      if (signal.aborted) return
      if (this.live) {
        this.live = undefined
        this.renderVisit()
      }
      status(false)
      await new Promise(resolve => setTimeout(resolve, 1200))
    }
  }
}
