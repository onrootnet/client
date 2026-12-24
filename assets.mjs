import { createHmac } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { assetThought, mediaType, validName } from './lib/assets.mjs'

async function assetFolder(directory, create) {
  const stream = join(directory, 'stream')
  const folder = join(stream, 'assets')
  if (!(await lstat(stream)).isDirectory()) throw Error('invalid stream directory')
  if (create) await mkdir(folder, { recursive: true, mode: 0o700 })
  if (!(await lstat(folder)).isDirectory()) throw Error('invalid asset directory')
  return folder
}

export async function saveAsset(directory, name, input, append) {
  if (!validName(name)) throw Error('invalid filename')
  const folder = await assetFolder(directory, true)
  const ext = extname(name), stem = name.slice(0, name.length - ext.length)
  for (let i = 1; ; i++) {
    const file = i === 1 ? name : stem + ' (' + i + ')' + ext
    const path = join(folder, file)
    let handle
    try { handle = await open(path, 'wx', 0o600) }
    catch (error) {
      if (error.code === 'EEXIST') continue
      throw Error('cannot create asset file')
    }
    try {
      await pipeline(input, handle.createWriteStream())
    } catch (error) {
      await unlink(path)
      throw error
    }
    // A lost response may mean the thought was recorded. Only remove the
    // completed file when the runtime explicitly rejected the write.
    const response = await append(assetThought(file))
    if (!response.ok) await unlink(path)
    return response
  }
}

// Media elements need a seekable URL. Scope it to one filename and client session.
export function assetURL(key, name) {
  if (!validName(name)) throw Error('invalid filename')
  const ticket = createHmac('sha256', key).update(name).digest('base64url')
  return '/api/asset?' + new URLSearchParams({ name, ticket })
}

export async function serveAsset(directory, name, req, res) {
  if (!validName(name)) throw Error('invalid filename')
  const folder = await assetFolder(directory, false)
  const path = join(folder, name)
  if (!(await lstat(path)).isFile()) throw Error('asset unavailable')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const { size } = await file.stat()
    const type = mediaType(name)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Type', type ?? 'application/octet-stream')
    res.setHeader('Accept-Ranges', 'bytes')
    if (!type || type === 'image/svg+xml') res.setHeader('Content-Disposition', 'attachment')
    let start = 0, end = size - 1
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    if (range && (range[1] || range[2])) {
      if (!range[1]) start = Math.max(0, size - Number(range[2]))
      else {
        start = Number(range[1])
        if (range[2]) end = Math.min(end, Number(range[2]))
      }
      if (start > end) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + size })
        return res.end()
      }
      res.statusCode = 206
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
    }
    res.setHeader('Content-Length', end - start + 1)
    if (!size) return res.end()
    await pipeline(file.createReadStream({ start, end }), res)
  } finally { await file.close() }
}
