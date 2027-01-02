import type { Experience } from './types'

const pointer = String.raw`[\p{L}_][\p{L}\p{N}_-]*`
const item = String.raw`(?:\d+(?:-\d+)?|${pointer})`
export const segmentPattern = String.raw`stream\[(?:${item}(?:, *${item})*|-[1-9]\d*:?)\]`
export const resourcePattern = `(?:attention|stream|pointers/${pointer}|${segmentPattern})`
const resource = new RegExp(`^${resourcePattern}$`, 'u')

export function route(path: string) {
  const parts = path.split('/')
  const split = parts.findIndex(part => !part.startsWith('@'))
  const address = split < 0 ? path : parts.slice(0, split).join('/')
  const suffix = split < 0 ? '' : parts.slice(split).join('/')
  if (split >= 0 && !resource.test(suffix)) return
  return { address, resource: suffix }
}

export type Selection = (number | string | [number, number | null])[]
export type Row = Experience | string
export type AgentPage = { rows: Row[]; live?: Experience; first?: number }

// Pointer names are rows in their own right. Only submit numeric selectors
// here; /stream[...] pages, by contrast, let the runtime expand every name.
export async function selected(selection: Selection, end: number, read: (selector: string) => Promise<Experience[]>) {
  const numeric: string[] = []
  for (const part of selection) {
    if (typeof part === 'string') continue
    const [start, last] = typeof part === 'number' ? [part, part] : part
    const stop = last ?? end
    if (stop >= start) numeric.push(start === stop ? String(start) : `${start}-${stop}`)
  }
  const entries = numeric.length ? await read(numeric.join(',')) : []
  const rows: Row[] = []
  let offset = 0
  for (const part of selection) {
    if (typeof part === 'string') rows.push(part)
    else {
      const [start, last] = typeof part === 'number' ? [part, part] : part
      for (let i = start; i <= (last ?? end); i++) {
        if (entries[offset]?.index !== i) throw Error('incomplete stream selection')
        rows.push(entries[offset++])
      }
    }
  }
  return rows
}
