import type { Conditioning, Experience, Line, Settings } from './types'
import { assetName, validName } from './assets.mjs'

const address = /@[\p{L}\p{N}_-]+(?:\/@[\p{L}\p{N}_-]+)*/u
export const agentAddress = new RegExp('^' + address.source + '$', 'u')
export const streamPattern = address.source + String.raw`/stream\[\d+(?:-\d+)?\]`
const reference = new RegExp('^(' + address.source + ')' + String.raw`/stream\[(\d+)(?:-(\d+))?\]$`, 'u')

export function parseReference(text: string) {
  const match = reference.exec(text)
  if (!match) return
  const first = Number(match[2]), last = Number(match[3] ?? first)
  if (Number.isSafeInteger(first) && Number.isSafeInteger(last) && first <= last) return { address: match[1], first, last }
}

export function lineAddress(owner: string, first: number, last = first) {
  return owner + '/stream[' + first + (last === first ? '' : '-' + last) + ']'
}

// Leave powers, escaped carets and already expanded references alone.
const shortcutStart = String.raw`(?<![^\s([{\x22'])`
const shortcut = new RegExp(shortcutStart + String.raw`\^(\d*)(?![\p{L}\p{N}_^]|\s+\(` + streamPattern + '\\))', 'gu')
export const expandedPattern = shortcutStart + String.raw`(\^\d*) \((` + streamPattern + ')\\)'

export function draftRanges(text: string, owner: string, lines: Line[], current: number, hasPrevious: boolean) {
  const ranges = []
  for (const match of text.matchAll(shortcut)) {
    const count = match[1] === '' ? 1 : Number(match[1])
    if (!Number.isSafeInteger(count)) continue
    const start = lines.length - count
    const first = lines[Math.max(0, start)]?.id ?? current
    const target = start < 0 && hasPrevious ? null : lineAddress(owner, first, current)
    ranges.push({ start: match.index, end: match.index + match[0].length, target })
  }
  return ranges
}

export function expandRanges(text: string, ranges: ReturnType<typeof draftRanges>) {
  let result = '', from = 0
  for (const { end, target } of ranges) {
    if (!target) throw Error('stream history unavailable')
    result += text.slice(from, end) + ' (' + target + ')'
    from = end
  }
  return result + text.slice(from)
}

// Only standalone agent addresses are tags. Consume links as a whole so a
// nested address, a URL query or a stream reference never shares a thought.
const tagStart = String.raw`(?<![\p{L}\p{N}\p{M}_@/\\])`
const tagPattern = new RegExp(/https?:\/\/[^\s<>"\x60]+/.source + '|' +
  tagStart + '(' + address.source + String.raw`|@(?=[ \u00a0]))(?![\p{L}\p{N}\p{M}_@/\-]|\.[\p{L}\p{N}])`, 'giu')

// Short forms are relative to the signed-in agent, never the page being read.
export function shortAddress(target: string, viewer?: string) {
  return viewer && target.startsWith(viewer + '/@') ? target.slice(viewer.length + 1) : target
}

function recipient(label: string, settings: Settings) {
  const { viewer, subagents, messaging } = settings
  if (label === '@') return messaging.default
  if (label === viewer || shortAddress(label, viewer) !== label) return label
  const [head, ...rest] = label.split('/')
  const alias = head.slice(1)
  if (Object.hasOwn(messaging.aliases, alias)) return [messaging.aliases[alias], ...rest].join('/')
  if (viewer && subagents?.includes(viewer + '/' + head)) return viewer + '/' + label
  return label
}

export function defaultTag(settings: Settings) {
  const { default: to, aliases } = settings.messaging
  const name = Object.keys(aliases).find(key => aliases[key] === to)
  return name ? '@' + name : shortAddress(to, settings.viewer)
}

export function tags(text: string, settings: Settings) {
  const result = []
  for (const match of text.matchAll(tagPattern)) {
    const label = match[1]
    if (!label) continue
    const to = recipient(label, settings)
    result.push({ start: match.index, end: match.index + label.length, label, to })
  }
  return result
}

export function expandDefault(text: string, settings: Settings) {
  if (!/@[ \u00a0]/.test(text)) return text
  return text.replace(tagPattern, (full, label) => label === '@' ? defaultTag(settings) : full)
}

export function submission(text: string, settings: Settings) {
  if (!text.trim()) throw Error('empty thought')
  const thought = expandDefault(text, settings)
  const recipients = [...new Set(tags(thought, settings).map(tag => tag.to))]
  return { thought, recipients }
}

export const soft = (text: string) => text.replace(/\r\n?|\n|\u2029/g, '\u2028')
export const plain = (text: string) => text.replaceAll('\u2028', '\n')
export const describe = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value) ?? ''

// Keep structured results readable on a stream line. The inspector retains
// the original value, including keys and metadata.
function detail(value: unknown): string {
  if (Array.isArray(value)) return value.map(v => Array.isArray(v) && v.length === 2 &&
    Number.isInteger(v[0]) && (Number.isInteger(v[1]) || v[1] === null)
    ? v[0] + '–' + (v[1] ?? '') : detail(v)).join(', ') || '[]'
  if (!value || typeof value !== 'object') return describe(value)
  return Object.entries(value).map(([key, item]) => key + ' ' + detail(item)).join(' · ') || '{}'
}

// The client's own stream uses actions for receipts and inbox state only.
// Model context always includes actions, even when it references that stream.
export function project(entries: Experience[], owner: string, settings: Settings, completed = -1, context = false) {
  const ownStream = !context && owner === settings.viewer
  const lines: Line[] = []
  const sent = new Map<number, { deliveries: Line['deliveries']; to: string }>()
  const edited = new Set(entries.filter(e => e.type === 'action' && !e.metadata.rejected &&
    e.content.function === 'editExperience').map(e => e.content.args.index))
  let thought: Line | undefined
  const calls = new Map<number, number>()
  let count = 0, ready = -1, active = false
  let failure: string | null = null
  for (const { index: id, type, content, metadata: m } of entries) {
    const row = (kind: Line['kind'], text: string, author?: string): Line => ({
      id, kind, text: soft(text), createdAt: m.timestamp, author
    })
    if (m.redacted) {
      if (type === 'thought') thought = undefined
      if (type !== 'action' || !ownStream) lines.push(row('detail', '[redacted]'))
      continue
    }
    if (type === 'thought') {
      thought = row('thought', content)
      const file = assetName(content)
      if (file) thought.asset = file
      lines.push(thought)
      continue
    }
    if (type === 'action') {
      const { function: fn, args } = content
      const action = !ownStream ? row('action',
        JSON.stringify(content, null, 2).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')) : undefined
      if (action) lines.push(action)
      if (fn === 'message') {
        const { message, to } = args
        const matches = thought && !thought.asset && !thought.deliveries?.[to] &&
          (thought.text === soft(message) || edited.has(thought.id)) &&
          tags(message, settings).some(tag => tag.to === to)
        const line = matches && thought ? thought : action
        if (line) {
          line.deliveries ??= {}
          line.deliveries[to] = m.rejected ? 'failed' : 'saved'
        }
        sent.set(id, { deliveries: line?.deliveries, to })
      } else if (fn === 'call' && args.tool === settings.inbox?.tool) {
        calls.set(id, ready)
      }
      continue
    }
    const ref = parseReference(m.source ?? '')
    const source = ref?.address === owner ? ref.first : undefined
    if (m.failed) {
      const message = sent.get(source ?? -1)
      if (message?.deliveries) message.deliveries[message.to] = 'failed'
      const error = content?.error || describe(content)
      lines.push(row('error', message && !error.includes(message.to) ? message.to + ' — ' + error : error))
    } else if (m.function === 'message') {
      if (source !== undefined && !m.to && content === 'delivered') {
        const message = sent.get(source)
        if (message?.deliveries) message.deliveries[message.to] = 'delivered'
      } else {
        // Imported messages may have only a local author name. The sender
        // recorded by the runtime always takes precedence over an alias.
        const name = m.author?.replace(/^@/, '')
        const aliases = settings.messaging.aliases
        const author = name && Object.hasOwn(aliases, name) ? aliases[name] : m.author
        lines.push(row('received', m.message ?? describe(content), ref?.address ?? author ?? m.source))
      }
    } else if (m.function === 'emit' && settings.inbox && m.source === settings.inbox.event) {
      if (id <= completed) continue
      ready = id
      count = Number.isSafeInteger(content?.count) && content.count >= 0 ? content.count : count + 1
    } else if (m.function === 'call' && source !== undefined && calls.has(source)) {
      if (calls.get(source) === ready) count = 0
    } else if (m.function === 'emit' && settings.activity && m.source === settings.activity + '/events/react/start') {
      active = true
      failure = null
    } else if (m.function === 'emit' && settings.activity && m.source === settings.activity + '/events/react/end') {
      active = false
      failure = content?.failed === true
        ? (typeof content.error === 'string' && content.error.trim()) || 'reaction failed'
        : null
    } else if (id !== 0 && !(m.function === 'look' && content?.reference)) {
      // The live agent page consumes these notifications directly from the stream.
      if (ownStream && m.function === 'emit' && m.source?.endsWith('/events/experience/end') &&
          Number.isSafeInteger(content?.index) && Object.keys(content).length === 1) continue
      const result = row('detail', m.asset?.name ?? detail(content))
      const file = m.asset?.path?.match(/^stream\/assets\/(.+)$/)?.[1]
      if (file && validName(file)) result.asset = file
      lines.push(result)
    }
  }
  return { lines, count, active, failure }
}

// An agent stream follows the same folding rules as the writer. Model inputs
// keep one row per experience, even for receipts and bookkeeping actions.
export function agentLines(entries: Experience[], owner: string, settings: Settings, complete = false): Line[] {
  if (!complete) {
    const byIndex = new Map(entries.map(entry => [entry.index, entry]))
    return project(entries, owner, settings).lines.map(line => ({ ...line, experience: byIndex.get(line.id) }))
  }
  const lines: Line[] = []
  for (const entry of entries) {
    const { index, content, metadata, resolved } = entry
    const line = project([entry], owner, settings, -1, true).lines[0]
    const reference: string | undefined = typeof content?.reference === 'string' ? content.reference : undefined
    lines.push(line ? { ...line, experience: entry } : {
      kind: 'detail', id: index, createdAt: metadata.timestamp, text: soft(reference ?? detail(content)), experience: entry
    })
    if (resolved === undefined || metadata.redacted) continue
    const target = reference?.split('/').filter(part => part.startsWith('@')).join('/') || owner
    const values = Array.isArray(resolved) ? resolved : [resolved]
    let nested: Line[]
    if (values.length && values.every(item => item?.metadata && item?.type)) {
      nested = agentLines(values, target, settings, true)
    } else if (values.length && values.every(item => Array.isArray(item?.experiences))) {
      nested = conditioningLines(values, target, settings)
    } else {
      nested = [{ id: index, createdAt: metadata.timestamp, kind: 'detail', text: soft(detail(resolved)), experience: entry }]
    }
    for (const child of nested) lines.push({ ...child, resolved: true })
  }
  return lines
}

export function conditioningLines(items: Conditioning[], owner: string, settings: Settings): Line[] {
  return items.flatMap(item => {
    const reward: Line = { id: item.index, createdAt: '', kind: 'reward', text: soft(item.reward), experience: item }
    return [reward, ...agentLines(item.experiences, owner, settings, true)]
  })
}
