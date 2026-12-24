import { EditorState, StateEffect, StateField, Transaction, Text } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { search, searchKeymap } from '@codemirror/search'
import { protectLines, selectionRange } from './line-rules'
import { guardStreamSelection, selectCurrentLine } from './line-selection'
import { lineClock } from './line-clock'
import { actionCode } from './action-json'
import { linkSpans, messageBody } from './chat-format'
import { agentAddress, defaultTag, plain, shortAddress, soft, tags, type draftRanges } from './stream'
import { snapshotEdit } from './message-scroll'
import { mediaType } from './assets.mjs'
import type { Line, Settings } from './types'

const refresh = StateEffect.define<void>()
const remote = [Transaction.userEvent.of('stream.remote'), Transaction.addToHistory.of(false)]
type Handlers = {
  submit(text: string): void
  save(id: number, text: string): void
  draft(text: string): void
  ranges(text: string): ReturnType<typeof draftRanges>
  copy(first: number, last: number): void
  link(href: string): void
  assetURL(name: string): Promise<string>
  scroll(): void
}

function el(tag: string, className: string, text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}
function sameLine(a: Line, b: Line) {
  return a.id === b.id && a.kind === b.kind && a.text === b.text && a.createdAt === b.createdAt &&
    a.resolved === b.resolved && a.author === b.author && a.asset === b.asset && JSON.stringify(a.deliveries) === JSON.stringify(b.deliveries)
}
// A saved shortcut and its hidden address move and delete as one link.
class RangeLink extends WidgetType {
  constructor(readonly label: string, readonly target: string) { super() }
  eq(other: RangeLink) { return this.label === other.label && this.target === other.target }
  toDOM() {
    const link = el('a', 'line-link', this.label)
    link.setAttribute('href', this.target)
    link.title = this.target
    return link
  }
  ignoreEvent(event: Event) { return event.type !== 'click' }
}
class DayBreak extends WidgetType {
  readonly day: string
  constructor(day: string) { super(); this.day = day }
  eq(other: DayBreak) { return other.day === this.day }
  get estimatedHeight() { return 224 }
  toDOM() { return el('div', 'stream-day', this.day) }
}
class Asset extends WidgetType {
  constructor(readonly row: Line, readonly url: Handlers['assetURL']) { super() }
  eq(other: Asset) { return this.row.id === other.row.id && this.row.asset === other.row.asset }
  get estimatedHeight() { return mediaType(this.row.asset!) ? 240 : 40 }
  toDOM(view: EditorView) {
    const name = this.row.asset!
    const outer = el('section', 'line-block asset-block')
    outer.dataset.line = String(this.row.id)
    outer.dataset.startTime = lineClock(this.row).time
    const link = document.createElement('a')
    link.textContent = name
    link.download = name
    outer.append(link)
    void this.url(name).then(url => {
      if (!outer.isConnected) return
      link.href = url
      const type = mediaType(name)?.split('/')[0]
      if (!type) return
      const media = document.createElement(type === 'image' ? 'img' : type === 'video' ? 'video' : 'audio')
      if (media instanceof HTMLImageElement) {
        media.alt = name
        media.draggable = false
        media.onload = () => view.requestMeasure()
      } else {
        media.controls = true
        media.preload = 'metadata'
        media.onloadedmetadata = () => view.requestMeasure()
      }
      media.onerror = () => { outer.replaceChildren(link); view.requestMeasure() }
      media.src = url
      outer.replaceChildren(media)
      view.requestMeasure()
    }).catch(() => { link.textContent = name + ' (unavailable)' })
    return outer
  }
}
class ActionBlock extends WidgetType {
  constructor(readonly row: Line) { super() }
  eq(other: ActionBlock) { return sameLine(this.row, other.row) }
  get estimatedHeight() { return 42 + this.row.text.split('\u2028').length * 20 }
  toDOM() {
    const block = el('section', 'line-block action-block')
    if (this.row.resolved) block.classList.add('resolved')
    block.dataset.line = String(this.row.id)
    block.dataset.startTime = lineClock(this.row).time
    const pre = el('pre', 'action-json')
    pre.append(actionCode(plain(this.row.text)))
    block.append(pre)
    return block
  }
}

class Bubble extends WidgetType {
  constructor(readonly row: Line, readonly link: Handlers['link'], readonly settings: Settings) { super() }
  eq(other: Bubble) { return sameLine(this.row, other.row) }
  get estimatedHeight() {
    const lines = this.row.text.split('\u2028').reduce((n, part) => n + Math.max(1, Math.ceil(part.length / 68)), 0)
    return 32 + 17 + lines * 21 // bubble padding, standard row spacing, text
  }
  toDOM() {
    const row = this.row
    const outer = el('section', 'line-block bubble-block assistant')
    if (row.resolved) outer.classList.add('resolved')
    outer.dataset.line = String(row.id)
    outer.dataset.startTime = lineClock(row).time
    // Keep the sender and body inside one CodeMirror block and stream index.
    const frame = el('div', 'block-frame')
    outer.append(frame)
    const body = el('div', 'message-text')
    body.append(messageBody(plain(row.text), this.settings))
    if (row.author) {
      const linked = agentAddress.test(row.author)
      const name = shortAddress(row.author, this.settings.viewer)
      const author = el(linked ? 'a' : 'span', 'message-author', name)
      if (linked) author.setAttribute('href', '/' + row.author)
      author.setAttribute('aria-label', 'from ' + name)
      const first = body.firstElementChild
      if (first?.matches('p,h1,h2,h3,h4,h5,h6')) first.prepend(author, ': ')
      else body.prepend(author, ': ')
    }
    frame.append(body)
    outer.onclick = event => {
      const target = (event.target as HTMLElement).closest('a')
      if (target && !target.matches('.recipient-tag, .message-author')) { event.preventDefault(); this.link(target.getAttribute('href')!) }
    }
    return outer
  }
}

type DisplayHandlers = Pick<Handlers, 'link'> & Partial<Pick<Handlers, 'assetURL' | 'ranges'>> & { days?: boolean }

// Both the writable stream and read-only panes use these exact decorations,
// widgets, text links and search controls. Only the writer has a draft.
function streamLayout(readRows: () => Line[], settings: Settings, handlers: DisplayHandlers) {
  function blocks(state: EditorState) {
    const rows = readRows()
    const decorations = []
    let lastDay = ''
    for (const [i, row] of rows.entries()) {
      const line = state.doc.line(i + 1)
      const { day } = lineClock(row)
      const startsDay = day && day !== lastDay && !row.resolved && handlers.days !== false
      if (startsDay) {
        decorations.push(Decoration.widget({ widget: new DayBreak(day), block: true, side: -1 }).range(line.from))
        lastDay = day
      }
      const widget = row.asset && handlers.assetURL ? new Asset(row, handlers.assetURL)
        : row.kind === 'action' ? new ActionBlock(row)
        : row.kind === 'received' ? new Bubble(row, handlers.link, settings) : null
      if (widget) decorations.push(Decoration.replace({ widget, block: true, inclusive: true }).range(line.from, line.to))
    }
    return Decoration.set(decorations, true)
  }
  const widgets = StateField.define({
    create: blocks,
    update(value, tr) { return tr.effects.some(e => e.is(refresh)) ? blocks(tr.state) : value.map(tr.changes) },
    provide: field => [EditorView.decorations.from(field), EditorView.atomicRanges.of(view => view.state.field(field))]
  })
  function inline(state: EditorState) {
    const rows = readRows()
    const values = [], links = []
    const selected = state.doc.lineAt(state.selection.main.head).number
    for (let i = 1; i <= state.doc.lines; i++) {
      const row = rows[i - 1]
      if ((row?.asset && handlers.assetURL) || row?.kind === 'action' || row?.kind === 'received') continue
      const line = state.doc.line(i)
      const editing = handlers.ranges && row?.kind === 'thought' && selected === i
      values.push(Decoration.line({ attributes: {
        class: row ? row.kind + (row.resolved ? ' resolved' : '') : handlers.ranges ? 'draft' : '',
        ...(row && { 'data-line': String(row.id), 'data-start-time': lineClock(row).time }),
        ...(editing && { 'data-editing': '' })
      } }).range(line.from))
      if (!row && handlers.ranges) {
        for (const { start, end, target } of handlers.ranges(line.text)) {
          values.push(Decoration.mark({ class: 'range-preview', attributes: { title: target ?? 'loading range…' } })
            .range(line.from + start, line.from + end))
        }
      }
      for (const tag of tags(line.text, settings)) {
        const receipt = row?.deliveries?.[tag.to]
        const hidden = tag.label.length - shortAddress(tag.label, settings.viewer).length
        const from = line.from + tag.start
        if (hidden) links.push(Decoration.replace({}).range(from, from + hidden))
        values.push(Decoration.mark({ tagName: 'a', class: 'recipient-tag', attributes: {
          href: '/' + tag.to,
          title: receipt ? tag.to + ' · ' + receipt : tag.to,
          ...(receipt && { 'data-receipt': receipt })
        } }).range(from + hidden, line.from + tag.end))
      }
      for (const span of linkSpans(line.text)) {
        const from = line.from + span.start, to = line.from + span.end
        const label = shortAddress(span.label, settings.viewer)
        if (label !== span.href) {
          links.push(Decoration.replace({ widget: new RangeLink(label, span.href) }).range(from, to))
        } else {
          values.push(Decoration.mark({ tagName: 'a', attributes: { href: span.href, class: 'line-link' } }).range(from, to))
        }
      }
    }
    return { marks: Decoration.set(values, true), links: Decoration.set(links, true) }
  }
  const marks = StateField.define({
    create: inline,
    update(value, tr) {
      return tr.docChanged || tr.selection || tr.effects.some(e => e.is(refresh)) ? inline(tr.state) : value
    },
    provide: field => [
      EditorView.decorations.from(field, value => value.marks),
      EditorView.decorations.from(field, value => value.links),
      EditorView.atomicRanges.of(view => view.state.field(field).links)
    ]
  })
  return [
    widgets, marks, EditorView.lineWrapping, search({ top: true }),
    EditorView.clipboardOutputFilter.of(plain),
    EditorView.domEventHandlers({
      keydown(event) {
        // Block document-end navigation, including the selection variants.
        // Plain End still moves to the end of the current line.
        return (event.key === 'End' && (event.ctrlKey || event.metaKey)) ||
          (event.key === 'ArrowDown' && event.metaKey)
      },
      scroll(_, view) {
        // CodeMirror also measures when a virtual gap intersects the screen,
        // potentially before the native scroll event. Preserve the position
        // after user input across that synchronous layout pass only.
        const box = view.scrollDOM
        const y = box.scrollTop + box.clientHeight / 2 - view.documentPadding.top
        const block = view.viewportLineBlocks.find(b => b.top <= y && b.bottom >= y)
        if (!block) return
        const { state } = view
        const offset = block.bottom - box.scrollTop
        queueMicrotask(() => {
          if (view.state === state) restorePosition(view, block.from, offset)
        })
      },
      click(event) {
        const agent = (event.target as HTMLElement).closest('a.recipient-tag')
        if (agent && !event.metaKey && !event.ctrlKey && window.getSelection()?.isCollapsed) {
          event.preventDefault()
          location.assign(agent.getAttribute('href')!)
          return true
        }
        const link = (event.target as HTMLElement).closest('a.line-link')
        if (!link || !window.getSelection()?.isCollapsed) return false
        event.preventDefault()
        handlers.link(link.getAttribute('href')!)
        return true
      }
    })
  ]
}

// Anchor to a logical row, including when the viewport is inside a tall
// widget with no text cursor. Its bottom excludes any change in the date
// divider or spacing above it as earlier rows become available.
function readingPosition(view: EditorView) {
  const box = view.scrollDOM
  const block = view.lineBlockAtHeight(box.scrollTop + box.clientHeight / 2 - view.documentPadding.top)
  return { pos: block.from, offset: block.bottom - box.scrollTop }
}

function restorePosition(view: EditorView, pos: number, offset: number) {
  const target = view.lineBlockAt(pos).bottom - offset
  if (Math.abs(target - view.scrollDOM.scrollTop) > 1) {
    view.scrollDOM.scrollTop = target
  }
}

function restoreHistory(view: EditorView, pos: number, offset: number) {
  restorePosition(view, pos, offset)
  // Flush the new viewport's measurements before paint.
  view.lineBlockAtHeight(view.scrollDOM.scrollTop)
  restorePosition(view, pos, offset)
}

export function makeReader(parent: HTMLElement, label: string, settings: Settings, link: Handlers['link']) {
  let rows: Line[] = []
  const view = new EditorView({ parent, extensions: [
    streamLayout(() => rows, settings, { link, days: label === 'stream' }),
    EditorState.readOnly.of(true), EditorView.editable.of(false),
    EditorView.contentAttributes.of({ 'aria-label': label, tabindex: '0' }),
    keymap.of(searchKeymap)
  ] })
  function apply(next: Line[], prepend: boolean) {
    const box = view.scrollDOM
    const follow = !rows.length || box.scrollHeight - box.scrollTop - box.clientHeight < 12
    const anchor = prepend ? readingPosition(view) : undefined
    const before = view.state.doc.toString()
    const after = next.map(row => row.text || '\u200b').join('\n')
    const unchanged = rows.length === next.length && rows.every((row, i) => sameLine(row, next[i]))
    rows = next
    if (unchanged) return
    const tr = view.state.update({ changes: snapshotEdit(before, after), effects: refresh.of(), annotations: remote })
    view.update([tr])
    if (follow && !prepend && label !== 'conditioning') {
      box.scrollTop = box.scrollHeight
      view.requestMeasure({
        read: () => box.scrollHeight,
        write: height => { box.scrollTop = height }
      })
    }
    if (anchor) restoreHistory(view, tr.changes.mapPos(anchor.pos, 1), anchor.offset)
  }
  function inspect(node: HTMLElement) {
    const line = node.closest<HTMLElement>('[data-line]')
    if (!line || !view.contentDOM.contains(line)) return
    return rows[view.state.doc.lineAt(view.posAtDOM(line)).number - 1]?.experience
  }
  return { view, apply, inspect }
}

export function makeEditor(parent: HTMLElement, initial: Line[], draft: string, settings: Settings, handlers: Handlers) {
  let rows = initial
  const edits = new Map<number, string>()
  const pending = new Map<number, string>()
  const textOf = (row: Line) => edits.get(row.id) ?? (row.kind === 'received' ? row.text || '\u200b' : row.text)
  function documentText(value: string) { return rows.map(textOf).concat(value).join('\n') }
  function locked(number: number) {
    const row = rows[number - 1]
    return !!row && (row.kind !== 'thought' || !!row.asset)
  }
  function commit(id?: number) {
    if (id === undefined || !edits.has(id) || pending.has(id)) return
    const text = edits.get(id)!
    pending.set(id, text)
    handlers.save(id, plain(text))
  }
  const view = new EditorView({ parent, state: EditorState.create({
    doc: documentText(soft(draft)),
    extensions: [
      // Expand a bare @ as soon as the space is typed, including pasted text.
      EditorState.transactionFilter.of(tr => {
        if (!tr.docChanged || !tr.isUserEvent('input')) return tr
        const changes: { from: number; to: number; insert: string }[] = []
        tr.changes.iterChangedRanges((_a, _b, from, to) => {
          const line = tr.newDoc.lineAt(from)
          if (locked(line.number) || !/@[ \u00a0]/.test(line.text)) return
          for (const tag of tags(line.text, settings)) {
            if (tag.label !== '@') continue
            // Only expand if the space itself was inserted.
            const space = line.from + tag.end
            if (from <= space && space < to) changes.push({ from: space - 1, to: space, insert: defaultTag(settings) })
          }
        })
        return changes.length ? [tr, { changes, sequential: true }] : tr
      }),
      streamLayout(() => rows, settings, handlers), protectLines(locked), guardStreamSelection, history(),
      EditorView.contentAttributes.of({ 'aria-label': 'stream', spellcheck: 'true', autocapitalize: 'sentences' }),
      EditorView.clipboardInputFilter.of(soft),
      EditorView.domEventHandlers({
        scroll: handlers.scroll,
        blur() { for (const id of edits.keys()) commit(id) }
      }),
      keymap.of([
        { key: 'Mod-a', run: selectCurrentLine },
        { key: 'Mod-Enter', run(cm) {
          const line = cm.state.doc.lineAt(cm.state.selection.main.head)
          commit(rows[line.number - 1]?.id)
          return true
        } },
        { key: 'Shift-Enter', run(cm) { cm.dispatch(cm.state.replaceSelection('\u2028')); return true } },
        { key: 'Enter', run(cm) {
          if (cm.composing) return false
          const line = cm.state.doc.lineAt(cm.state.selection.main.head)
          const row = rows[line.number - 1]
          if (row) {
            commit(row.id)
            // Leave the edit ready to write a new thought, without pulling
            // someone reading history to an offscreen draft.
            const end = cm.state.doc.length
            const caret = cm.coordsAtPos(end), box = cm.scrollDOM.getBoundingClientRect()
            if (caret && caret.top >= box.top && caret.bottom <= box.bottom) {
              cm.dispatch({ selection: { anchor: end } })
            }
          } else if (line.text.trim()) handlers.submit(plain(line.text))
          return true
        } },
        { key: 'Mod-Shift-c', run(cm) {
          const { from, to } = cm.state.selection.main
          const range = selectionRange(cm.state.doc, from, to)
          if (range) handlers.copy(rows[range.first - 1].id, rows[range.last - 1].id)
          return true
        } },
        ...defaultKeymap, ...historyKeymap, ...searchKeymap
      ]),
      EditorView.updateListener.of(update => {
        if (update.geometryChanged || update.docChanged || update.viewportChanged) handlers.scroll()
        if (!update.transactions.length || update.transactions.every(tr => tr.isUserEvent('stream.remote'))) return
        const doc = update.state.doc
        if (update.docChanged) update.changes.iterChanges((_a, _b, pos) => {
          const line = doc.lineAt(pos), row = rows[line.number - 1]
          if (row) edits.set(row.id, line.text)
          else handlers.draft(plain(line.text))
        })
        const current = doc.lineAt(update.state.selection.main.head)
        if (update.selectionSet) {
          const previous = update.startState.doc.lineAt(update.startState.selection.main.head)
          if (previous.number !== current.number) commit(rows[previous.number - 1]?.id)
        }
      })
    ]
  }) })

  function replaceDraft(text: string) {
    const { doc, selection } = view.state, line = doc.line(doc.lines), insert = soft(text)
    view.dispatch({ changes: { from: line.from, to: line.to, insert },
      selection: selection.main.head >= line.from ? { anchor: line.from + insert.length } : undefined,
      annotations: remote })
    handlers.draft(text)
  }

  // Map both the selection and the reading position by permanent stream index.
  function apply(next: Line[], prepend: boolean) {
    // A history read also arrives on the live feed as a look and its result.
    if (rows.length === next.length && rows.every((row, i) => sameLine(row, next[i]))) {
      // Hidden entries move the endpoint even when no visible row changes.
      const { doc } = view.state
      if (doc.line(doc.lines).text.includes('^')) view.dispatch({ effects: refresh.of(), annotations: remote })
      return
    }
    const anchor = prepend ? readingPosition(view) : undefined
    const { doc, selection } = view.state, old = rows
    rows = next
    const value = documentText(doc.line(doc.lines).text)
    const text = Text.of(value.split('\n'))
    const positions = new Map(rows.map((row, i) => [row.id, i + 1]))
    function map(pos: number) {
      const prev = doc.lineAt(pos), row = old[prev.number - 1]
      const line = text.line(row ? positions.get(row.id) ?? text.lines : text.lines)
      return Math.min(line.to, line.from + pos - prev.from)
    }
    const before = doc.toString()
    view.dispatch({ changes: value === before ? undefined : snapshotEdit(before, value),
      selection: { anchor: map(selection.main.anchor), head: map(selection.main.head) },
      effects: refresh.of(), annotations: remote })
    if (anchor) restoreHistory(view, map(anchor.pos), anchor.offset)
  }
  return {
    view, apply, replaceDraft,
    finishEditing() { for (const id of edits.keys()) commit(id) },
    saved(id: number, success: boolean) {
      const saved = pending.get(id)
      pending.delete(id)
      if (!success) return
      if (edits.get(id) === saved) edits.delete(id)
      else if (rows[view.state.doc.lineAt(view.state.selection.main.head).number - 1]?.id !== id) commit(id)
    },
    jump(first: number, last: number) {
      const a = rows.findIndex(row => row.id === first), b = rows.findIndex(row => row.id === last)
      if (a < 0 || b < 0) return false
      const doc = view.state.doc, start = doc.line(a + 1), finish = doc.line(b + 1)
      view.dispatch({ selection: { anchor: finish.to, head: start.from },
        effects: EditorView.scrollIntoView(start.from, { y: 'center' }) })
      view.focus()
      return true
    }
  }
}
