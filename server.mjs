import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { assetURL, saveAsset, serveAsset } from './assets.mjs'

const agent = /^@[\p{L}\p{N}_-]+(?:\/@[\p{L}\p{N}_-]+)*$/u
const resource = (address, kind) => {
  const [owner, id, extra] = String(address).split('/' + kind + '/')
  return !extra && agent.test(owner) && !!id && /^[\p{L}\p{N}_-]+$/u.test(id)
}

export function defaults(address) {
  const pi = address + '/@π'
  return {
    pageSize: 100,
    messaging: { default: pi, aliases: { 'π': pi, memory: address + '/@memory' } },
    activity: pi,
    inbox: null,
  }
}

function loadJSON(path, fallback) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat && fallback !== undefined) return fallback
  if (!stat?.isFile()) throw Error('missing or invalid file ' + path)
  return JSON.parse(readFileSync(path, 'utf8'))
}

function settings(path, address) {
  const base = defaults(address)
  const config = loadJSON(path)
  const messaging = { ...base.messaging, ...config.messaging }
  const { pageSize, activity, inbox } = { ...base, ...config }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000 ||
      !agent.test(messaging.default) || !messaging.aliases || Array.isArray(messaging.aliases) ||
      typeof messaging.aliases !== 'object' || Object.entries(messaging.aliases).some(
        ([name, target]) => !agent.test('@' + name) || name.includes('/') || !agent.test(target)) ||
      (activity !== null && !agent.test(activity)) ||
      (inbox !== null && (!resource(inbox.event, 'events') || !resource(inbox.tool, 'tools')))) {
    throw Error('check pageSize (1–1000), messaging, activity and inbox in .client/settings.json')
  }
  return { pageSize, messaging, activity, inbox }
}

function descriptor(directory) {
  const file = join(directory, '.rootnet.json')
  if (!lstatSync(file, { throwIfNoEntry: false })) throw Error('start rootnet first, then run rootnet-client from the natural agent directory')
  const { pid, port, token, address } = loadJSON(file)
  if (!Number.isSafeInteger(pid) || pid < 1 || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !agent.test(address) || !/^[\w-]{43}$/.test(token)) throw Error('invalid .rootnet.json')
  try { process.kill(pid, 0) } catch { throw Error('stale .rootnet.json — restart rootnet') }
  return { address, token, origin: 'http://127.0.0.1:' + port }
}

async function verify(connection) {
  const res = await fetch(connection.origin + '/api/session', {
    headers: { authorization: 'Bearer ' + connection.token }, redirect: 'error', signal: AbortSignal.timeout(3000)
  })
  if (!res.ok) throw Error('runtime rejected this connection — restart rootnet')
  const info = await res.json()
  if (info.address !== connection.address || info.type !== 'natural') throw Error('runtime identity mismatch')
  return info
}

export async function connect(directory) {
  let connection = descriptor(directory)
  await verify(connection)
  const { address } = connection
  const folder = join(directory, '.client')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (!lstatSync(folder).isDirectory()) throw Error('expected a local .client directory')
  const config = join(folder, 'settings.json'), drafts = join(folder, 'drafts.json')
  if (!lstatSync(config, { throwIfNoEntry: false })) {
    writeFileSync(config, JSON.stringify(defaults(address), null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  }
  const assetKey = randomBytes(32).toString('base64url')
  const routes = new Set(['GET /api/tree', 'GET /api/session', 'GET /api/stream', 'GET /api/read', 'GET /api/events', 'POST /api/events', 'GET /api/resolve',
    'POST /api/action', 'POST /api/thought', 'POST /api/asset'])
  async function handle(req, res) {
    res.setHeader('cache-control', 'no-store')
    res.setHeader('content-type', 'application/json')
    function json(status, data) {
      res.writeHead(status)
      res.end(JSON.stringify(data))
    }
    const url = new URL(req.url, 'http://localhost')
    const route = req.method + ' ' + url.pathname
    try {
      const name = url.searchParams.get('name')
      if (route === 'GET /api/asset' && name && req.url === assetURL(assetKey, name)) {
        try { await serveAsset(directory, name, req, res) }
        catch { if (!res.headersSent && !res.destroyed) json(404, { error: 'asset unavailable' }) }
        return
      }
      if (route === 'GET /api/asset') return json(401, { error: 'invalid asset link' })
      // This is a request marker, not a secret. Cross-origin browser requests
      // with a custom header require a preflight, which the client rejects.
      if (req.headers['x-rootnet-client'] !== '1' ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
        return json(403, { error: 'expected a same-origin client request' })
      }
      if (route === 'GET /api/asset-url') return json(200, { url: assetURL(assetKey, name) })
      if (route === 'GET /api/config') {
        return json(200, { address, settings: settings(config, address), draft: loadJSON(drafts, { draft: '' }).draft })
      }
      if (route === 'PUT /api/draft') {
        const parts = []
        let size = 0
        for await (const part of req) {
          if ((size += part.length) > 1048576) throw Error('draft exceeds 1 mb')
          parts.push(part)
        }
        const temp = drafts + '.' + randomBytes(12).toString('hex')
        writeFileSync(temp, JSON.stringify({ draft: Buffer.concat(parts).toString() }), { flag: 'wx', mode: 0o600 })
        renameSync(temp, drafts)
        return json(200, { saved: true })
      }
      if (!routes.has(route)) return json(404, { error: 'unknown route' })
      const current = descriptor(directory)
      if (current.address !== address) throw Error('agent changed — restart rootnet-client')
      if (current.token !== connection.token || current.origin !== connection.origin) {
        await verify(current)
        connection = current
      }
      const abort = new AbortController()
      res.once('close', () => abort.abort())
      const headers = { authorization: 'Bearer ' + connection.token }
      const response = route === 'POST /api/asset'
        ? await saveAsset(directory, name, req, body => fetch(current.origin + '/api/thought', {
            method: 'POST', headers, body, redirect: 'error'
          }))
        : await fetch(current.origin + url.pathname + url.search, {
            headers, redirect: 'error', method: req.method,
            ...(req.method === 'POST' && { body: req, duplex: 'half' }), signal: abort.signal
          })
      res.writeHead(response.status, { 'content-type': response.headers.get('content-type') })
      await pipeline(Readable.fromWeb(response.body), res)
    } catch (error) {
      if (!res.headersSent && !res.destroyed) json(503, { error: error.message })
      else res.destroy()
    }
  }
  return { address, handle }
}
