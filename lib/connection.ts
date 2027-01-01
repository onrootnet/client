import type { AgentPage, ClientConfig, Experience, Line } from './types'
import { draftRanges, expandRanges, lineAddress, project } from './stream'

const headers = { 'x-rootnet-client': '1' }

// A denied read or subscription cannot be fixed by reconnecting.
class AccessError extends Error {}
class IndexConflict extends Error {}
class Refused extends Error {}

type ThoughtDelta = { index: number; timestamp: string; delta: string }

type Snapshot = { activity: 'active' | 'idle' | 'offline' }
export type Activity = { state: Snapshot['activity'] | 'failed'; error?: string }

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

  private activity: (value: Activity) => void

  constructor(change: Connection['change'], activity: Connection['activity']) {
    this.activity = activity
    this.change = change
  }

  get hasPrevious() { return this.first > 0 }
  close() { this.controller.abort() }

  private async request(path: string, body?: string | File) {
    const res = await fetch('/api/' + path, {
      method: path === 'draft' ? 'PUT' : body === undefined ? 'GET' : 'POST',
      headers, body, cache: 'no-store',
      ...(path === 'draft' ? { keepalive: typeof body === 'string' && new Blob([body]).size <= 65536 } : { signal: this.controller.signal })
    })
    const result = await res.json()
    if (res.status === 409 && result.error === 'stream advanced') throw new IndexConflict(result.error)
    if (!res.ok && path.startsWith('read?') && res.status < 500) throw new AccessError(result.error)
    if (!res.ok && res.status < 500) throw new Refused(result.error)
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
    // A restored inbox event may predate the contiguous history window.
    data.lines = data.lines.filter(line => line.id >= this.first)
    this.lines = data.lines
    this.change(data, prepend)
  }

  private read(target: string): Promise<Experience[]> {
    return this.request('read?' + new URLSearchParams({ target }))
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
    const { end } = await this.session()
    if (viewing !== address) return this.config
    this.first = Math.max(0, end + 1 - settings.pageSize)
    const rows = await this.read(lineAddress(address, this.first, end))
    for (const entry of rows) this.entries.set(entry.index, entry)
    await this.restoreInbox(rows)
    this.cursor = end
    this.render()
    return this.config
  }

  // Stop at the latest inbox notification or successfully collected batch.
  private async restoreInbox(rows: Experience[]) {
    const { settings: { inbox }, address } = this.config
    if (!inbox) return
    const successes = new Set<string>()
    for (;;) {
      for (const row of rows.slice().reverse()) {
        const { metadata: m, content, index, type } = row
        if (m.failed || m.rejected || m.redacted) continue
        if (type === 'observation' && m.function === 'emit' && (m.event ?? m.source) === inbox.event) {
          this.entries.set(index, row)
          return
        }
        if (m.function === 'call' && m.source) successes.add(m.source)
        if (type === 'action' && content.function === 'call' &&
            content.args.tool === inbox.tool && successes.has(lineAddress(address, index))) {
          this.completed = index
          return
        }
      }
      const end = rows[0]?.index
      if (!end) return
      const page = await this.request('stream?after=' + Math.max(-1, end - 101))
      rows = page.entries.filter((row: Experience) => row.index < end)
    }
  }

  previous() {
    return this.run(() => this.loadPrevious())
  }

  private async loadPrevious() {
    if (!this.first) return
    const { settings, address } = this.config
    const start = Math.max(0, this.first - settings.pageSize)
    const rows = await this.read(lineAddress(address, start, this.first - 1))
    for (const entry of rows) this.entries.set(entry.index, entry)
    this.first = start
    this.render(true)
  }

  ranges(text: string) {
    return draftRanges(text, this.config.address, this.lines, this.cursor + 1, this.hasPrevious)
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
    return this.run(() => this.read(target))
  }

  private async catchUp() {
    let end: number | undefined
    let created = false
    let last = this.cursor
    for (;;) {
      const page = await this.request('stream?after=' + last)
      if (page.address !== this.config.address) throw Error('agent identity changed')
      for (const entry of page.entries as Experience[]) {
        this.entries.set(entry.index, entry)
        if (entry.type !== 'action' || entry.metadata.rejected) continue
        if (entry.content.function === 'createSubagent') created = true
      }
      // Stop at the first snapshot even on a continuously growing stream.
      end ??= Number(page.end)
      last = page.last
      if (last >= end) break
    }
    if (created) await this.session()
    this.cursor = last
    this.render()
  }

  submit(text: string, recipients: string[], saved: (index: number) => void) {
    return this.run(async () => {
      const guarded = this.ranges(text).length > 0
      const uncertain: string[] = []
      const checkHistory = 'delivery is uncertain. check history before resending.'
      let body = text
      // The first append fixes the range for every recipient. A lost response
      // may already have sent the message, so only retry a confirmed conflict.
      for (const [i, to] of (recipients.length ? recipients : [null]).entries()) {
        for (let attempt = 1; ; attempt++) {
          let expected: number | undefined
          if (guarded && i === 0) {
            await this.catchUp()
            body = expandRanges(text, await this.loadRanges(text))
            expected = this.cursor + 1
          }
          const query = expected === undefined ? '' : '?expectedIndex=' + expected
          try {
            const { index } = to === null
              ? await this.request('thought' + query, body)
              : await this.request('action' + query, JSON.stringify({
                  function: 'message', args: { to, message: body }, reactToResult: false
                }))
            saved(index)
            if (expected !== undefined && index !== expected) {
              return 'saved with a stale range. stopped here. update the agent runtime.'
            }
          } catch (cause) {
            if (expected !== undefined && cause instanceof IndexConflict) {
              if (attempt === 3) throw Error('stream busy. draft not saved or sent. try again.')
              continue
            }
            if (to === null || (i === 0 && cause instanceof Refused)) throw cause
            uncertain.push(to)
            if (expected !== undefined && recipients.length > 1) {
              throw Error(checkHistory + ' skipped remaining recipients because the range is unconfirmed.')
            }
          }
          break
        }
      }
      if (!uncertain.length) return ''
      if (uncertain.length === recipients.length) throw Error(checkHistory)
      return 'could not confirm delivery to ' + uncertain.join(', ')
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
      const rows = await this.read(lineAddress(address, start, first - 1))
      this.visitPage = { ...page, stream: rows.concat(page.stream) }
      this.renderVisit()
    })
  }

  visit(address: string, change: (data: AgentPage) => void, status: (online: boolean) => void) {
    this.visitor = change
    const refresh = async (last: number | null) => {
      let stream = this.visitPage?.stream ?? []
      const next = (stream.at(-1)?.index ?? -1) + 1
      if (last === null) {
        // Subscribe before taking the snapshot so appends during opening are queued.
        const size = Math.max(stream.length, this.config.settings.pageSize)
        stream = await this.read(address + '/stream[-' + size + ':]')
      } else if (last >= next) {
        const rows = await this.read(lineAddress(address, next, last))
        stream = stream.concat(rows)
      } else return

      // The tail may not include the creation observation. Keep the type
      // separate so row zero doesn't become a false pagination boundary.
      const type = this.visitPage?.type ?? (stream[0].index === 0
        ? stream[0] : (await this.read(lineAddress(address, 0)))[0]).content.type
      this.visitPage = { type, stream, attention: await this.read(address + '/attention') }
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
    const pi = this.config.address + '/@π'
    const query = new URLSearchParams({ activity: pi })
    if (visit) query.set('thoughts', '1')
    const reaction = (entry: Experience) => {
      const { metadata, content } = entry
      if (entry.type !== 'observation' || metadata.function !== 'emit' || metadata.redacted) return
      if (metadata.source === pi + '/events/react/start') this.activity({ state: 'active' })
      if (metadata.source === pi + '/events/react/end') {
        // react/end carries the runtime's sanitized public error summary.
        const error = typeof content?.error === 'string' ? content.error.trim() : ''
        this.activity(content?.failed === true && !content.interrupted
          ? { state: 'failed', error: error || 'reaction failed' } : { state: 'idle' })
      }
    }
    while (!signal.aborted) {
      try {
        const response = await fetch('/api/events?' + query, {
          headers, signal,
          ...(visit && { method: 'POST', body: JSON.stringify({ function: 'listen', args: { event: visit.event } }) })
        })
        if (response.status >= 400 && response.status < 500) {
          const { error } = await response.json()
          // Look and listen are independent. A denied subscription may still
          // permit a single snapshot.
          if (visit && response.status === 403) await visit.refresh(null)
          throw new AccessError(error || 'unable to subscribe')
        }
        if (!response.ok || !response.body) throw Error('offline')
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let pending = '', activityCursor = -1, initialized = false
        try {
          while (!signal.aborted) {
            const { value, done } = await reader.read()
            if (done) break
            pending += value
            const frames = pending.split('\n\n')
            pending = frames.pop()!
            if (!frames.length) continue
            // The snapshot describes the first numeric cursor, not the last
            // local read. A concurrent save may already have read past it.
            if (activityCursor < 0) {
              activityCursor = Number(frames.shift()!.slice(6))
              if (visit) {
                this.cursor = activityCursor
                this.live = undefined
                await visit.refresh(null)
              }
            }
            let end = Math.max(this.cursor, activityCursor)
            for (const frame of frames) {
              const event: number | ThoughtDelta | Snapshot = JSON.parse(frame.slice(6))
              if (typeof event === 'number') end = Math.max(end, event)
              else if ('activity' in event) {
                initialized = true
                this.activity({ state: event.activity })
              } else if (visit) this.extendThought(event)
            }
            if (visit) {
              let latest = -1
              while (this.cursor < end) {
                const page = await this.request('stream?after=' + this.cursor)
                if (page.address !== this.config.address) throw Error('agent identity changed')
                for (const entry of page.entries as Experience[]) {
                  reaction(entry)
                  if (entry.metadata.function === 'emit' && entry.metadata.source === visit.event &&
                      Number.isSafeInteger(entry.content?.index)) latest = Math.max(latest, entry.content.index)
                  if (entry.metadata.function === 'revoke' && entry.content?.event === visit.event) {
                    throw new AccessError('permission revoked')
                  }
                }
                this.cursor = page.last
              }
              if (latest >= 0) await visit.refresh(latest)
            } else {
              if (end > this.cursor) await this.run(() => this.catchUp())
              if (initialized) {
                while (activityCursor < this.cursor) reaction(this.entries.get(++activityCursor)!)
              }
            }
            status(true)
          }
        } finally { await reader.cancel() }
      } catch (error) {
        if (error instanceof AccessError) { this.activity({ state: 'offline' }); throw error }
        // Reopen from the same cursor after a runtime restart.
      }
      if (signal.aborted) return
      if (this.live) {
        this.live = undefined
        this.renderVisit()
      }
      this.activity({ state: 'offline' })
      status(false)
      await new Promise(resolve => setTimeout(resolve, 1200))
    }
  }
}
