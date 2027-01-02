import { lineAddress, shortAddress, shortcutStart, streamPattern, tagPattern, tags } from '../ui/stream.ts'
import type { Line, Settings } from '../ui/types'

const shortcut = new RegExp(shortcutStart + String.raw`\^(\d*)(?![\p{L}\p{N}_^]|\s+\(` + streamPattern + '\\))', 'gu')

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

export function defaultTag(settings: Settings) {
  const { default: to, aliases } = settings.messaging
  const name = Object.keys(aliases).find(key => aliases[key] === to)
  return name ? '@' + name : shortAddress(to, settings.viewer)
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
