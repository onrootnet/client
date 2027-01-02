import { selected, type AgentPage, type Selection } from '../ui/browse'
import type { Experience, Line, Settings } from '../ui/types'
import { draftRanges, expandRanges } from './compose'
import { lineAddress, project } from '../ui/stream'

type ClientConfig = { address: string; settings: Settings & { pageSize: number }; draft: string }

const headers = { 'x-rootnet-client': '1' }

// A denied read or subscription cannot be fixed by reconnecting.
class AccessError extends Error {}
class IndexConflict extends Error {}
class Refused extends Error {}

type ThoughtDelta = { index: number; timestamp: string; delta: string }

type Snapshot = { activity: 'active' | 'idle' | 'offline' }
export type Activity = { state: Snapshot['activity'] | 'failed'; error?: string }

// Wait for the next tab switch or close, with a timeout only for network retries.
function waitForVisibilityChange(signal: AbortSignal, retry?: number) {
  return new Promise<void>(resolve => {
    const timer = retry === undefined ? undefined : setTimeout(done, retry)
    function done() {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', done)
      signal.removeEventListener('abort', done)
      resolve()
    }
    document.addEventListener('visibilitychange', done)
    signal.addEventListener('abort', done)
  })
}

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
    if (res.ok) return res.json()
    const reason = (await res.json().catch(() => null))?.error || `request failed (${res.status})`
    if (res.status === 409 && path.includes('?expectedIndex=') && reason === 'stream advanced') {
      throw new IndexConflict(reason)
    }
    if (res.status < 500 && path.startsWith('read?')) throw new AccessError(reason)
    if (res.status < 500) throw new Refused(reason)
    throw Error(reason)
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

  // The selection budget includes hidden snapshots. Split only budget
  // failures; even one observation may exceed the limit with its envelope.
  private async own(first: number, last: number, writing = false): Promise<Experience[]> {
    const target = lineAddress(this.config.address, first, last)
    let rows: Experience[]
    try {
      rows = await this.request('read?' + new URLSearchParams({ target }))
    } catch (error) {
      if (!(error instanceof AccessError) || error.message !== 'selection too large') throw error
      if (first < last) {
        const middle = Math.floor((first + last) / 2)
        const left = await this.own(first, middle, writing)
        return left.concat(await this.own(middle + 1, last, writing))
      }
      const page = await this.request('stream?after=' + (first - 1))
      if (page.address !== this.config.address || page.entries[0]?.index !== first) throw error
      rows = [page.entries[0]]
    }
    // Do not retain large hidden payloads in the writer's history cache.
    if (writing) for (const row of rows) {
      if (row.type === 'observation' && row.metadata.function === 'look' && !row.metadata.failed) row.content = null
    }
    return rows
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
    if (viewing !== address + '/stream') return { config: this.config, writing: false }
    this.first = Math.max(0, end + 1 - settings.pageSize)
    const rows = await this.own(this.first, end, true)
    for (const entry of rows) this.entries.set(entry.index, entry)
    await this.restoreInbox(rows)
    this.cursor = end
    this.render()
    return { config: this.config, writing: true }
  }

  async profile(address: string): Promise<'natural' | 'artificial'> {
    if (address === this.config.address) return 'natural'
    const profile = await this.look(address)
    if (profile.address !== address || !['natural', 'artificial'].includes(profile.type)) throw Error('invalid profile')
    return profile.type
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
      rows = await this.own(Math.max(0, end - 100), end - 1, true)
    }
  }

  previous() {
    return this.run(() => this.loadPrevious())
  }

  private async loadPrevious() {
    if (!this.first) return
    const { settings } = this.config
    const start = Math.max(0, this.first - settings.pageSize)
    const rows = await this.own(start, this.first - 1, true)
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

  private async catchUp() {
    const { end } = await this.session()
    if (end <= this.cursor) return
    for (const entry of await this.own(this.cursor + 1, end, true)) this.entries.set(entry.index, entry)
    this.cursor = end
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

  // Native look completes synchronously. Read its immutable observation, not
  // the target again, and check the source even when other tabs are active.
  private async look(target: string) {
    const body = JSON.stringify({ function: 'look', args: { target }, reactToResult: false })
    const { index } = await this.request('action', body)
    const [result] = await this.own(index + 1, index + 1)
    if (result?.type !== 'observation' || result.metadata.function !== 'look' ||
        result.metadata.source !== lineAddress(this.config.address, index) || result.metadata.redacted) {
      throw new AccessError('look result unavailable')
    }
    if (result.metadata.failed) throw new AccessError(result.content?.error || 'look failed')
    if (result.content === null) throw new AccessError('unknown pointer')
    return result.content
  }

  private visitPage?: AgentPage
  private visitor?: (data: AgentPage) => void
  private last = -1
  private live?: Experience
  private frame?: number

  private renderVisit() {
    const page = this.visitPage
    if (!page || this.controller.signal.aborted) return
    if (this.live && this.live.index <= this.last) this.live = undefined
    this.visitor?.(this.live?.index === this.last + 1 ? { ...page, live: this.live } : page)
  }

  private extendThought({ index, timestamp, delta }: ThoughtDelta) {
    if (index <= this.last) return
    const prefix = this.live?.index === index ? this.live.content : ''
    this.live = { index, type: 'thought', content: prefix + delta, metadata: { timestamp } }
    if (this.frame === undefined) this.frame = requestAnimationFrame(() => {
      this.frame = undefined
      this.renderVisit()
    })
  }

  private range(address: string, first: number, end: number): Promise<Experience[]> {
    return this.look(lineAddress(address, first, end))
  }

  older(address: string) {
    return this.run(async () => {
      const page = this.visitPage
      if (!page?.first) return
      const first = Math.max(0, page.first - this.config.settings.pageSize)
      const earlier = await this.range(address, first, page.first - 1)
      this.visitPage = { first, rows: [...earlier, ...page.rows] }
      this.renderVisit()
    })
  }

  async visit(address: string, resource: string, change: (data: AgentPage) => void, status: (online: boolean) => void) {
    this.visitor = change
    const full = resource === 'stream'
    const read = (selector: string) => this.look(address + '/stream[' + selector + ']')
    if (resource !== 'attention' && !full) {
      // A segment is one snapshot, including when the look itself appends
      // to the stream being viewed. Only the activity dot stays subscribed.
      const result = await this.look(address + '/' + resource.replace(/, +/g, ','))
      const rows = resource.startsWith('pointers/') ? await selected(result, -1, read) : result
      change({ rows })
      return this.watch(status, {})
    }

    if (address === this.config.address) throw Error('attention is only available for artificial agents')

    const refresh = async (latest?: number) => {
      // Bound the open tail before looking at attention. A concurrent
      // updateAttention at or beyond that boundary will also arrive live.
      const end = latest ?? (await this.look(address + '/stream')).length - 1
      const page = this.visitPage
      if (page && end <= this.last && (full || latest !== undefined)) return
      if (full && !page) {
        const first = Math.max(0, end + 1 - this.config.settings.pageSize)
        this.visitPage = { first, rows: await this.range(address, first, end) }
      } else {
        const added = full || (page && latest !== undefined)
          ? await this.range(address, this.last + 1, end) : []
        if (!full && (latest === undefined || added.some(row => row.type === 'action' &&
            !row.metadata.rejected && row.content?.function === 'updateAttention'))) {
          const selection: Selection = await this.look(address + '/attention')
          this.visitPage = { rows: await selected(selection, end, read) }
        } else if (page) this.visitPage = { ...page, rows: page.rows.concat(added) }
      }
      this.last = end
      this.renderVisit()
    }
    return this.watch(status, {
      event: address + '/events/experience/end',
      refresh: latest => this.run(() => refresh(latest))
    })
  }

  async watch(status: (online: boolean) => void, visit?: {
    event?: string
    refresh?: (latest?: number) => Promise<void>
  }): Promise<void> {
    const closed = this.controller.signal
    const pi = this.config.address + '/@π'
    const query = new URLSearchParams({ activity: pi })
    if (visit?.event) query.set('thoughts', '1')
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
    while (!closed.aborted) {
      if (document.hidden) {
        await waitForVisibilityChange(closed)
        continue
      }
      // Release only the long-lived request. Reads and pending writes keep
      // their original lifetime; the next handshake catches up from our cursor.
      const pause = new AbortController()
      const signal = AbortSignal.any([closed, pause.signal])
      const visibility = () => { if (document.hidden) pause.abort() }
      document.addEventListener('visibilitychange', visibility)
      try {
        const response = await fetch('/api/events?' + query, {
          headers, signal,
          ...(visit?.event && { method: 'POST', body: JSON.stringify({ function: 'listen', args: { event: visit.event } }) })
        })
        if (response.status >= 400 && response.status < 500) {
          const error = (await response.json().catch(() => null))?.error
          signal.throwIfAborted()
          // Look and listen are independent. A denied subscription may still
          // permit a single snapshot.
          if (visit?.event && response.status === 403) {
            await visit.refresh?.()
            return this.watch(status, {})
          }
          throw new AccessError(error || 'unable to subscribe')
        }
        if (!response.ok || !response.body) throw Error('offline')
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let pending = '', activityCursor = -1, initialized = false
        try {
          while (!signal.aborted) {
            const { value, done } = await reader.read()
            if (done || signal.aborted) break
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
                await visit.refresh?.()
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
              if (this.cursor < end) {
                for (const entry of await this.own(this.cursor + 1, end, true)) {
                  reaction(entry)
                  if (!visit.event) continue
                  if (entry.metadata.function === 'emit' && entry.metadata.source === visit.event &&
                      Number.isSafeInteger(entry.content?.index)) latest = Math.max(latest, entry.content.index)
                  if (entry.metadata.function === 'revoke' && entry.content?.event === visit.event) {
                    throw new AccessError('permission revoked')
                  }
                }
                this.cursor = end
              }
              if (latest >= 0) await visit.refresh?.(latest)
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
        if (error instanceof AccessError || error instanceof Refused) { this.activity({ state: 'offline' }); throw error }
        // Reopen from the same cursor after a runtime restart.
      } finally {
        document.removeEventListener('visibilitychange', visibility)
      }
      if (closed.aborted) return
      if (this.live) {
        this.live = undefined
        this.renderVisit()
      }
      if (pause.signal.aborted) continue
      this.activity({ state: 'offline' })
      status(false)
      await waitForVisibilityChange(closed, 1200)
    }
  }
}
