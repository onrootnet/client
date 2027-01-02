#!/usr/bin/env node
import { createServer } from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { connect } from './server.mjs'

async function main() {
  const { values } = parseArgs({ options: { port: { type: 'string', short: 'p' }, help: { type: 'boolean', short: 'h' } } })
  if (values.help) return console.log('run rootnet-client [--port 3000] inside a running natural agent directory')
  const port = Number(values.port ?? 3000)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('invalid port')
  const client = await connect(process.cwd())
  const stream = '/' + client.address + '/stream'
  const dir = fileURLToPath(new URL('.', import.meta.url))
  process.chdir(dir)
  process.env.NEXT_TELEMETRY_DISABLED = '1'
  const hostname = '127.0.0.1'
  let nextHandler
  const server = createServer((req, res) => {
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) {
      res.writeHead(403).end()
      return
    }
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    if (req.url === '/') {
      res.writeHead(307, { location: encodeURI(stream), 'cache-control': 'no-store' }).end()
      return
    }
    if (req.url.startsWith('/api/')) return client.handle(req, res)
    if (!nextHandler) return res.writeHead(503).end()
    return nextHandler(req, res)
  })
  server.listen(port, hostname)
  await once(server, 'listening')
  const host = hostname + ':' + server.address().port, origin = 'http://' + host
  const { default: next } = await import('next')
  const app = next({ dev: true, webpack: true, dir, hostname, port: server.address().port, httpServer: server })
  await app.prepare()
  nextHandler = app.getRequestHandler()
  console.log('\n  connected to ' + client.address + '\n  ' + origin + stream + '\n')
  async function stop() {
    server.close()
    server.closeAllConnections()
    const timeout = setTimeout(() => process.exit(1), 4000).unref()
    await app.close()
    clearTimeout(timeout)
    process.exit(0)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

main().catch(error => {
  console.error('rootnet-client: ' + (error.code === 'EADDRINUSE' ? 'port in use. try --port 0' : error.message))
  process.exit(1)
})
