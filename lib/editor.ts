import { EditorState, StateEffect, StateField, Transaction } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { protectLines } from './line-rules'
import { selectCurrentLine } from './line-selection'
import { linkSpans } from '../ui/chat-format'
import { defaultTag, type draftRanges } from './compose'
import { plain, shortAddress, soft, tags } from '../ui/stream'
import type { Settings } from '../ui/types'

const refresh = StateEffect.define<void>()
const remote = [Transaction.userEvent.of('stream.remote'), Transaction.addToHistory.of(false)]
type Handlers = {
  submit(text: string): void
  draft(text: string): void
  ranges(text: string): ReturnType<typeof draftRanges>
  link(href: string): void
}

function el(tag: string, className: string, text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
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

function draftLayout(settings: Settings, handlers: Handlers) {
  function inline(state: EditorState) {
    const line = state.doc.line(1)
    const values = [Decoration.line({ class: 'draft' }).range(0)], links = []
    for (const { start, end, target } of handlers.ranges(line.text)) {
      values.push(Decoration.mark({ class: 'range-preview', attributes: { title: target ?? 'loading range…' } })
        .range(start, end))
    }
    for (const tag of tags(line.text, settings)) {
      const hidden = tag.label.length - shortAddress(tag.label, settings.viewer).length
      if (hidden) links.push(Decoration.replace({}).range(tag.start, tag.start + hidden))
      values.push(Decoration.mark({ tagName: 'a', class: 'recipient-tag', attributes: {
        href: '/' + tag.to, title: tag.to
      } }).range(tag.start + hidden, tag.end))
    }
    for (const { start, end, label, href } of linkSpans(line.text)) {
      const display = shortAddress(label, settings.viewer)
      if (display !== href) {
        links.push(Decoration.replace({ widget: new RangeLink(display, href) }).range(start, end))
      } else {
        values.push(Decoration.mark({ tagName: 'a', attributes: { href, class: 'line-link' } }).range(start, end))
      }
    }
    return { marks: Decoration.set(values, true), links: Decoration.set(links, true) }
  }
  const marks = StateField.define({
    create: inline,
    update(value, tr) {
      return tr.docChanged || tr.effects.some(e => e.is(refresh)) ? inline(tr.state) : value
    },
    provide: field => [
      EditorView.decorations.from(field, value => value.marks),
      EditorView.decorations.from(field, value => value.links),
      EditorView.atomicRanges.of(view => view.state.field(field).links)
    ]
  })
  return [
    marks, EditorView.lineWrapping,
    EditorView.clipboardOutputFilter.of(plain),
    EditorView.domEventHandlers({
      keydown(event) {
        // Block document-end navigation, including the selection variants.
        // Plain End still moves to the end of the current line.
        return (event.key === 'End' && (event.ctrlKey || event.metaKey)) ||
          (event.key === 'ArrowDown' && event.metaKey)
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

export function makeEditor(parent: HTMLElement, draft: string, settings: Settings, handlers: Handlers) {
  const view = new EditorView({ parent, state: EditorState.create({
    doc: soft(draft),
    extensions: [
      // Expand a bare @ as soon as the space is typed, including pasted text.
      EditorState.transactionFilter.of(tr => {
        if (!tr.docChanged || !tr.isUserEvent('input')) return tr
        const changes: { from: number; to: number; insert: string }[] = []
        tr.changes.iterChangedRanges((_a, _b, from, to) => {
          const line = tr.newDoc.lineAt(from)
          if (line.number !== tr.newDoc.lines || !/@[ \u00a0]/.test(line.text)) return
          for (const tag of tags(line.text, settings)) {
            if (tag.label !== '@') continue
            // Only expand if the space itself was inserted.
            const space = line.from + tag.end
            if (from <= space && space < to) changes.push({ from: space - 1, to: space, insert: defaultTag(settings) })
          }
        })
        return changes.length ? [tr, { changes, sequential: true }] : tr
      }),
      draftLayout(settings, handlers), protectLines, history(),
      EditorView.contentAttributes.of({ 'aria-label': 'draft', spellcheck: 'true', autocapitalize: 'sentences' }),
      // Leave the top fade and the space for touch controls clear.
      EditorView.scrollMargins.of(() => ({
        top: 43, bottom: Math.max(17, 2 + parseFloat(getComputedStyle(parent.closest('.writing')!).paddingBottom))
      })),
      EditorView.clipboardInputFilter.of(soft),
      keymap.of([
        { key: 'Mod-a', run: selectCurrentLine },
        { key: 'Shift-Enter', run(cm) { cm.dispatch({ ...cm.state.replaceSelection('\u2028'), scrollIntoView: true }); return true } },
        { key: 'Enter', run(cm) {
          if (cm.composing) return false
          const line = cm.state.doc.lineAt(cm.state.selection.main.head)
          if (line.text.trim()) handlers.submit(plain(line.text))
          return true
        } },
        ...defaultKeymap, ...historyKeymap
      ]),
      EditorView.updateListener.of(update => {
        if (!update.transactions.length || update.transactions.every(tr => tr.isUserEvent('stream.remote'))) return
        const doc = update.state.doc
        if (update.docChanged) handlers.draft(plain(doc.line(doc.lines).text))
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

  return { view, replaceDraft,
    refreshRanges() {
      if (view.state.doc.toString().includes('^')) view.dispatch({ effects: refresh.of(), annotations: remote })
    }
  }
}
