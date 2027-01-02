import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { AgentRuntime, creation } from '../../agent/src/index.ts'
import { serve } from '../../agent/src/host.ts'
import { defaults } from '../server.mjs'
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const silent = { async *streamModel() {} }
const artificial = id => creation({ id, type: 'artificial', model: { provider: 'test', name: 'silent' } })
test('browser writes, paginates, protects history and receives live messages through a real rootnet host', {timeout: 150000}, async t => {
  const temp = mkdtempSync(join(tmpdir(), 'stream-e2e-'))
  const dir = join(temp, '@root', '@koopuluri')
  const setup = new AgentRuntime(silent)
  const me = setup.create(dir, [creation({id:'koopuluri',type:'natural',model:null})])
  me.act({function:'createSubagent',args:[artificial('π')]})
  const pi = setup.get(me.address + '/@π')
  me.act({function:'createSubagent',args:[artificial('memory')]})
  const memory = setup.get(me.address+'/@memory')
  for (const agent of [pi, memory]) {
    agent.act({function:'grant',args:{to:me.address,permission:'message',target:agent.address}})
  }
  me.act({function:'grant',args:{to:pi.address,permission:'message',target:me.address}})
  memory.act({function:'createSubagent',args:[artificial('inbox')]})
  const inboxAddress = memory.address+'/@inbox'
  const inbox = setup.get(inboxAddress)
  const inboxConfig = {event:inboxAddress+'/events/ready',tool:inboxAddress+'/tools/deliver'}
  inbox.act({function:'createTool',args:{id:'deliver',description:'collect',input:{},output:{},execute:'async () => true'}})
  inbox.act({function:'grant',args:{to:me.address,permission:'call',target:inboxConfig.tool}})
  // A separate root with explicit grants for live browsing.
  const reader = setup.create(join(temp,'@root','@reader'),[creation({id:'reader',type:'artificial',model:null})])
  reader.act({function:'grant',args:{to:me.address,permission:'look',target:reader.address+'/stream'}})
  reader.act({function:'grant',args:{to:me.address,permission:'listen',target:reader.address+'/events/experience/end'}})
  const settings = defaults(me.address)
  delete settings.messaging.aliases.memory // resolve this child through the session
  assert(!('activity' in settings))
  settings.activity = memory.address // legacy setting must not change the target
  settings.pageSize = 24
  mkdirSync(join(dir,'.client'))
  writeFileSync(join(dir,'.client','settings.json'), JSON.stringify(settings))
  await setup.idle()
  for (let i=0;i<56;i++) me.thought(i===8 ? '![earlier.svg](assets/earlier.svg)' : 'thought ' + i)
  const savedIndex = me.thought('saved thought')
  await setup.stop()
  const release = Promise.withResolvers()
  const more = Promise.withResolvers(), commit = Promise.withResolvers()
  const failures = []
  const host = await serve(join(temp,'@root'), 0, {
    onError(error) { failures.push(error.message) },
    async *streamModel(request) {
      if (request.attention.at(-1)?.content === 'stream test') {
        yield { type: 'thoughtDelta', text: 'checking' }
        await more.promise
        yield { type: 'thoughtDelta', text: ' the logs' }
        await commit.promise
        yield { type: 'thoughtEnd' }
        return
      }
      if (request.attention.at(-1)?.content === 'simulate failure') throw Error('invalid json in model action')
      if (request.attention[0]?.content?.id === 'π') await release.promise
    }
  })
  const owner = host.agents.find(a => a.address === me.address)
  const peer = host.agents.find(a => a.address === pi.address)
  const second = host.agents.find(a => a.address === memory.address)
  let browser
  const child = spawn(process.execPath,[fileURLToPath(new URL('../cli.mjs',import.meta.url)), '--port','0'],{cwd:dir,env:{...process.env,ROOTNET_BROWSER_TEST:'1'}})
  let stderr = ''
  child.stderr.on('data',chunk=>{stderr+=chunk; process.stderr.write(chunk)})
  t.after(async () => {
    release.resolve()
    more.resolve()
    commit.resolve()
    await browser?.close()
    if (child.exitCode === null && !child.signalCode) {
      const done = once(child,'exit')
      child.kill('SIGTERM')
      await done
    }
    await host.close()
    rmSync(temp,{recursive:true,force:true})
  })
  const link = await new Promise((resolve,reject)=>{
    child.stdout.on('data',chunk=>{
      const found = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+\/@\S+/)
      if(found) resolve(new URL(found[0]))
    })
    child.once('exit',()=>reject(Error(stderr)))
  })
  assert.equal(link.hash,'')
  assert.equal(link.pathname,'/'+me.address+'/stream')
  const redirect = await fetch(link.origin,{redirect:'manual'})
  assert.equal(redirect.status,307)
  assert.equal(redirect.headers.get('location'),link.pathname)
  const headers = {'x-rootnet-client':'1'}
  assert.equal((await fetch(link.origin+'/api/config')).status,403)
  const config = await fetch(link.origin+'/api/config',{headers})
  assert.equal(config.status,200)
  assert(!('activity' in (await config.json()).settings))
  assert.equal((await fetch(link.origin+'/api/draft',{method:'PUT',headers:{...headers,origin:'https://example.org'}})).status,403)
  assert.equal((await fetch(link.origin+'/api/unknown',{headers})).status,404)
  assert.equal((await fetch(link.origin+'/api/tree',{headers})).status,404)
  browser = await chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROME_PATH || (existsSync(chrome)?chrome:undefined),headless:true})
  const context = await browser.newContext({viewport:{width:1080,height:740}})
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error=>{errors.push(error.message);console.error(error.message)})
  page.on('console', msg=>{ if(msg.type()==='error') console.error(msg.text().slice(0,300)) })
  try {
    const eventRequests = [], treeRequests = []
    page.on('request',req=>{
      const url = new URL(req.url())
      if (url.pathname==='/api/events') eventRequests.push([req.method(),url.searchParams.get('activity'),url.searchParams.get('thoughts')])
      if (url.pathname==='/api/tree') treeRequests.push(req.url())
    })
    await page.goto(link.origin, {waitUntil:'domcontentloaded',timeout:40000})
    const cm=page.locator('.history'), draft=page.locator('.writer .draft')
    const writer=page.locator('.writer .cm-content'), bubble=page.locator('.composer')
    const send=page.getByRole('button',{name:'send message'})
    async function aligned(current=page) {
      const bounds=el=>{const {left,right}=el.getBoundingClientRect();return [left,right]}
      const line=current.locator('.history .thought').last()
      await expect(line).toBeAttached()
      await expect.poll(()=>current.locator('.writer .draft').evaluate(bounds)).toEqual(await line.evaluate(bounds))
    }
    async function centered(current) {
      const composer=current.locator('.composer')
      await expect(composer).toHaveCSS('padding','16px')
      const {x,y,width,height}=await composer.boundingBox()
      const line=await current.locator('.history [data-line]').last().boundingBox()
      assert.deepEqual([x,width],[line.x,line.width])
      const text=await current.locator('.writer .draft').boundingBox()
      assert.equal(text.x-x,16)
      assert.equal(text.y-y,16)
      assert.equal(height-text.height,32)
      const arrow=await composer.locator('svg').boundingBox()
      // The send arrow centers on the last visual line, even when the draft wraps.
      const lineHeight = await current.locator('.writer .draft').evaluate(el=>parseFloat(getComputedStyle(el).lineHeight))
      assert(Math.abs(arrow.y+arrow.height/2-(text.y+text.height-lineHeight/2))<1)
    }
    const root=page.locator('.address'), dot=page.locator('.activity')
    const activitySubscriptions=()=>owner.subscriptions.filter(s=>s.event.startsWith(pi.address+'/events/react/'))
    async function layout(current=page) {
      const menu=await current.locator('.address').boundingBox()
      assert.deepEqual([menu.x,menu.y],[0,0])
      const canvas=await current.locator('.canvas').boundingBox()
      const width=current.viewportSize().width
      for (const column of [current.locator('.history [data-line]').last(),current.locator('.composer')]) {
        const rect=await column.boundingBox()
        assert(Math.abs(rect.x+rect.width/2-width/2)<1,'centered on the viewport at '+width)
        assert(menu.height<=canvas.y,'address clear of the scroll surface at '+width)
      }
    }
    const box=page.locator('.canvas')
    const draftY=async()=>(await draft.boundingBox()).y
    const scrollTop=()=>box.evaluate(el=>el.scrollTop)
    const atY=y=>expect.poll(async()=>Math.abs(await draftY()-y)).toBeLessThan(1)
    async function placeDraft(y) {
      await box.evaluate((el,y)=>{el.scrollTop+=el.querySelector('.draft').getBoundingClientRect().top-y},y)
      await atY(y)
    }
    async function paste(text) {
      await page.evaluate(value=>{
        const data=new DataTransfer()
        data.setData('text/plain',value)
        document.activeElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
      },text)
    }
    await expect(cm).toBeVisible({timeout:20000})
    async function checkAddress(tab,path) {
      const address = tab.locator('.address')
      await expect(address).toHaveText(path)
      assert.equal(await address.textContent(),decodeURIComponent(new URL(tab.url()).pathname.slice(1)))
      const parts = path.split('/')
      const links = parts.slice(0,-1).filter(part=>part.startsWith('@'))
      await expect(address.locator('a')).toHaveText(links)
      for (const [i,name] of links.entries()) {
        await expect(address.getByRole('link',{name,exact:true})).toHaveAttribute('href','/'+parts.slice(0,i+1).join('/'))
      }
    }
    const profileLink = name => page.locator('.profile').getByRole('link',{name,exact:true})
    async function checkProfile(address,artificial) {
      await checkAddress(page,address)
      const resources = artificial ? ['attention','stream'] : ['stream']
      await expect(page.locator('.profile a')).toHaveText(resources)
      await expect(page.locator('.canvas, .writer, .pi-feed')).toHaveCount(0)
      const nav = await root.boundingBox()
      let y = nav.y + nav.height
      for (const resource of resources) {
        const item = profileLink(resource)
        await expect(item).toHaveAttribute('href','/'+address+'/'+resource)
        const bounds = await item.boundingBox()
        assert.equal(bounds.x,18)
        assert(Math.abs(bounds.y-y)<1)
        y += bounds.height
      }
    }
    await checkAddress(page,me.address+'/stream')
    assert.equal(page.url(),link.href)
    await expect(cm).toContainText('saved thought')
    await expect(dot).toHaveAttribute('title',pi.address+' idle')
    assert.deepEqual(eventRequests.at(-1),['GET',pi.address,null])
    assert.deepEqual(activitySubscriptions().map(s=>s.event).sort(),['end','start'].map(n=>pi.address+'/events/react/'+n))
    await expect(cm.locator('.thought').filter({hasText:/^thought 3$/})).toHaveCount(0)
    await expect(page.locator('.tree,.agent-row')).toHaveCount(0)
    await expect(root).toHaveCSS('font-weight','400')
    await expect(root).toHaveCSS('color','rgba(0, 0, 0, 0.5)')
    await root.hover()
    await expect(root).toHaveCSS('text-decoration-line','none')
    const corner=await dot.boundingBox()
    assert(corner.x>1030 && corner.y>690)
    await layout()
    const restingY=(await box.boundingBox()).y+48
    await atY(restingY)
    const savedThought=cm.locator('[data-line="'+savedIndex+'"]')
    await expect(bubble).toHaveAttribute('data-mode','empty')
    await expect(bubble.locator('button')).toHaveCount(0)
    await expect(cm.locator('.cm-editor')).toHaveCount(0)
    await expect(bubble).toHaveCSS('background-color','rgba(0, 0, 0, 0)')
    await expect(bubble).toHaveCSS('box-shadow','none')
    await page.evaluate(()=>document.fonts.ready)
    await aligned()
    const origin=async()=>{const {x,y}=await draft.boundingBox(); return [x,y]}
    await box.hover()
    await page.mouse.wheel(0,-260)
    await atY(restingY+260)
    const emptyOrigin=await origin()
    async function checkSpacing() {
      await expect.poll(async()=>{
        const {y,height}=await savedThought.boundingBox()
        return Math.abs(await draftY()-y-height)
      }).toBeLessThan(1)
    }
    await checkSpacing()
    await writer.focus()
    await page.keyboard.insertText(String.raw`mail@example.org \@π https://example.org/@π @π/stream[2] @@π @π/`)
    await expect(bubble).toHaveAttribute('data-mode','thought')
    await expect(bubble.locator('button')).toBeHidden()
    await expect(draft.locator('.recipient-tag')).toHaveCount(0)
    await expect(bubble).toHaveCSS('background-color','rgba(0, 0, 0, 0)')
    await expect(draft).toHaveCSS('color','rgb(48, 49, 46)')
    await aligned()
    assert.deepEqual(await origin(),emptyOrigin)
    await page.keyboard.insertText(' @π')
    await expect(send).toBeVisible()
    await expect(bubble).toHaveCSS('background-color','rgb(239, 246, 255)')
    await expect(bubble).toHaveCSS('box-shadow','none')
    await expect(draft).toHaveCSS('color','rgb(32, 81, 131)')
    await centered(page)
    assert.deepEqual(await origin(),emptyOrigin.map(n=>n+16))
    await expect(writer).toBeFocused()
    await page.keyboard.insertText(' @memory')
    await expect(draft.locator('.recipient-tag')).toHaveCount(2)
    for(let i=0;i<' @memory'.length;i++) await page.keyboard.press('Backspace')
    await expect(draft.locator('.recipient-tag')).toHaveCount(1)
    await expect(send).toBeVisible()
    await page.keyboard.press('Backspace')
    await expect(bubble).toHaveAttribute('data-mode','thought')
    await expect(bubble.locator('svg')).toHaveCount(0)
    await aligned()
    await checkSpacing()
    assert.deepEqual(await origin(),emptyOrigin)
    await expect(writer).toBeFocused()
    await expect(bubble).toHaveCSS('box-shadow','none')
    await expect(bubble).toHaveCSS('background-color','rgba(0, 0, 0, 0)')
    await aligned()
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    await savedThought.click()
    await page.keyboard.type('hello')
    await expect(writer).toBeFocused()
    await expect(draft).toHaveText('hello')
    await savedThought.click()
    await paste(' pasted')
    await expect(writer).toBeFocused()
    await expect(draft).toHaveText('hello pasted')
    await savedThought.click()
    await page.keyboard.press('Meta+a')
    await expect.poll(()=>page.evaluate(()=>getSelection().toString())).toContain('saved thought')
    // Capture reference writes without modifying the machine's clipboard.
    await page.evaluate(()=>{navigator.clipboard.writeText=async text=>{window.copied=text}})
    const copied=()=>page.evaluate(()=>window.copied)
    await page.keyboard.press('Meta+Shift+c')
    await expect.poll(copied).toBe(me.address+'/stream['+savedIndex+']')
    await paste('not inserted')
    await expect(draft).toHaveText('hello pasted')
    await expect.poll(()=>page.evaluate(()=>getSelection().toString())).toContain('saved thought')
    const previous=await cm.locator('[data-line="'+(savedIndex-1)+'"]').boundingBox()
    const last=await savedThought.boundingBox()
    await page.mouse.move(previous.x+2,previous.y+8)
    await page.mouse.down()
    await page.mouse.move(last.x+120,last.y+8,{steps:6})
    await page.mouse.up()
    await expect.poll(()=>page.evaluate(()=>getSelection().toString())).toMatch(/thought 55\s+saved thought/)
    await page.keyboard.press('Meta+Shift+c')
    await expect.poll(copied).toBe(me.address+'/stream['+(savedIndex-1)+'-'+savedIndex+']')
    for (const surface of [cm,writer]) {
      await surface.focus()
      await expect(surface).toBeFocused()
      for (const shortcut of ['Meta+f','Control+f']) {
        await page.keyboard.press(shortcut)
        await expect(page.locator('.cm-search, .cm-panels')).toHaveCount(0)
        await expect(draft).toHaveText('hello pasted')
      }
    }
    await writer.focus()
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    await expect(draft).toHaveText('')
    // Separate the preceding deletion from the typing undo group (CodeMirror: 500ms).
    await page.waitForTimeout(550)
    const beforeActivity = await origin()
    const beforeRows = await cm.locator('[data-line]').count()
    peer.observe('start')
    await expect(dot).toHaveAttribute('data-state','active')
    await expect(dot).toHaveCSS('animation-name','breathe')
    release.resolve()
    await expect(dot).toHaveAttribute('data-state','idle')
    peer.observe('simulate failure')
    await expect(dot).toHaveCSS('background-color','rgb(212, 60, 50)')
    await expect(dot).toHaveAttribute('title',pi.address+' failed — invalid json in model action')
    assert.deepEqual(await origin(),beforeActivity)
    assert.equal(await cm.locator('[data-line]').count(),beforeRows)
    for (const width of [1440,800,799,390,1080]) {
      await page.setViewportSize({width,height:740})
      await layout()
    }
    await expect(dot).toHaveAttribute('data-state','failed')
    await expect(writer).toBeFocused()
    await page.keyboard.insertText('a draft')
    await expect(draft).toHaveText('a draft')
    await aligned()
    await expect.poll(()=>{ try{return JSON.parse(readFileSync(join(dir,'.client/drafts.json'))).draft}catch{return null} }).toBe('a draft')
    // Undo must not change a newly arrived row that shares the draft's prefix.
    const readingTop=await scrollTop()
    const matching = owner.thought('a draft copy')
    const copy = cm.locator('[data-line="'+matching+'"]')
    await expect(copy).toHaveText('a draft copy')
    assert.equal(await scrollTop(),readingTop)
    await page.keyboard.press('Meta+z')
    await expect(draft).toHaveText('')
    await expect(copy).toHaveText('a draft copy')
    await page.keyboard.press('Meta+Shift+z')
    await expect(draft).toHaveText('a draft')
    await expect(copy).toHaveText('a draft copy')
    for(let i=0;i<26;i++) owner.thought('intervening entry ' + i)
    await expect(cm).toContainText('intervening entry 25')
    assert.equal(await scrollTop(),readingTop)
    await expect(draft).not.toBeInViewport()
    await page.keyboard.type('x')
    await expect(draft).toBeInViewport({ratio:1})
    await expect.poll(draftY).toBeGreaterThan(680)
    await page.keyboard.press('Backspace')
    await expect(draft).toHaveText('a draft')
    await page.reload({waitUntil:'domcontentloaded'})
    await expect(draft).toHaveText('a draft')
    await expect(dot).toHaveAttribute('title',pi.address+' idle')
    assert.deepEqual(failures,['invalid json in model action'])
    peer.observe('new reaction')
    await expect(dot).toHaveAttribute('data-state','idle')
    await expect(page.locator('.inbox')).toHaveCount(0)
    peer.act({function:'message',args:{to:me.address,message:['a longer reply', '', 'try `example` here.', '', '```js','const paper = 1','```'].join('\n')},reactToResult:false})
    await expect(cm.locator('.message-text').last()).toContainText('const paper')
    await expect(draft).toBeInViewport()
    peer.act({function:'message',args:{to:me.address,message:'direct reply'},reactToResult:false})
    await expect(cm).toContainText('direct reply')
    const incoming = cm.locator('.bubble-block.assistant').filter({hasText:'direct reply'})
    await expect(incoming.locator('.message-text')).toHaveText('@π: direct reply')
    await expect(incoming.locator('.message-author')).toHaveText('@π')
    await expect(incoming.locator('.message-author')).toHaveAttribute('href','/'+pi.address)
    await expect(incoming.locator('.block-frame')).toHaveCSS('margin-block','0px')
    await expect(incoming.locator('.block-frame')).toHaveCSS('background-color','rgb(244, 243, 243)')
    await expect(incoming.locator('.block-frame')).toHaveCSS('padding','16px')
    await expect(incoming.locator('.message-author')).toHaveCSS('font-size','15px')
    const sender = incoming.locator('.block-frame .message-author')
    await expect(sender).toHaveCSS('font-weight','480')
    await sender.hover()
    await expect(sender).toHaveCSS('font-weight','540')
    await expect(sender).toHaveCSS('text-decoration-line','none')
    await expect(sender).toHaveCSS('cursor','pointer')
    async function messageMetadata(row, frame) {
      await expect(frame).toHaveCSS('box-shadow','none')
      await expect(frame).toHaveCSS('border-width','0px')
      // Settle scrolling after a pane resize before measuring hover alone.
      await frame.hover({trial:true})
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      await page.mouse.move(0,0)
      const before = await row.boundingBox()
      await page.mouse.move(before.x+10,before.y+20)
      assert.deepEqual(await row.boundingBox(),before)
      const {stamps, start, end, time} = await row.evaluate(el=>{
        const area = el.closest('.cm-scroller, .canvas').getBoundingClientRect()
        const start = area.left
        const line = el.dataset.line
        el.dataset.line = '18701'
        const stamps = ['::before','::after'].map(pseudo=>{
          const style = getComputedStyle(el,pseudo)
          const left = el.getBoundingClientRect().left + parseFloat(style.left)
          return {left,right:left+parseFloat(style.width),size:style.fontSize,color:style.color,
            font:style.fontFamily,top:style.top,content:style.content,transform:style.transform}
        })
        el.dataset.line = line
        return {stamps,start,end:area.right,time:el.dataset.startTime}
      })
      assert.match(time,/^\d{2}:\d{2}:\d{2}$/)
      assert(stamps[0].left >= start && stamps[0].right < before.x, 'index in left margin')
      assert(stamps[1].left > before.x+before.width && stamps[1].right <= end, 'time in right margin')
      for (const [i,{size,color,font,top,content,transform}] of stamps.entries()) {
        assert.deepEqual([size,color,top,transform],['13px','rgba(17, 17, 17, 0.4)','16px','none'])
        assert.equal(content,JSON.stringify(i ? time : '[18701]'))
        assert.match(font,/Geist Mono/)
      }
    }
    await messageMetadata(incoming,incoming.locator('.block-frame'))
    await page.mouse.move(0,0)
    await expect(incoming).toHaveCSS('padding-bottom',await cm.locator('.thought').last().evaluate(el=>getComputedStyle(el).paddingBottom))
    await expect(page.locator('.inbox')).toHaveCount(0)
    await expect(draft).toHaveText('a draft')
    await aligned()
    const beforeCommit=await draft.boundingBox()
    await page.keyboard.press('Enter')
    await expect(cm.locator('.thought').filter({hasText:'a draft'})).toHaveCount(1)
    await expect(cm.locator('.thought').last()).toHaveText('a draft')
    const committed=await cm.locator('.thought').last().boundingBox()
    assert.equal(committed.y,beforeCommit.y)
    await expect.poll(draftY).toBeCloseTo(committed.y+committed.height,0)
    await expect(writer).toBeFocused()
    assert.equal((await cm.locator('.thought').last().boundingBox()).x,beforeCommit.x)
    await page.keyboard.insertText('ask @')
    await expect(send).toHaveCount(0)
    await expect(page.getByRole('listbox')).toHaveCount(0)
    await page.keyboard.press('Space')
    await expect(draft).toHaveText('ask @π ')
    await page.keyboard.insertText('hello')
    await expect(draft.locator('.recipient-tag')).toHaveCSS('color','rgb(18, 93, 166)')
    await expect(draft.locator('.recipient-tag')).toHaveCSS('font-weight','480')
    await expect(draft).toHaveCSS('color','rgb(32, 81, 131)')
    await expect(send.locator('svg')).toBeVisible()
    await send.click()
    await expect(bubble).toHaveAttribute('data-mode','empty')
    await expect(writer).toBeFocused()
    await expect(page.locator('[data-receipt="delivered"]')).toHaveCount(1)
    const sent=cm.locator('.sent .outgoing')
    await expect(sent).toHaveText('ask @π hello')
    await expect(cm.locator('.receipt')).toHaveCount(0)
    await expect(sent).toHaveCSS('background-color','rgb(239, 246, 255)')
    await expect(sent).toHaveCSS('padding','16px')
    for (const width of [1440,800,390,1080]) {
      await page.setViewportSize({width,height:740})
      await layout()
      await messageMetadata(cm.locator('.sent'),sent)
      await messageMetadata(incoming,incoming.locator('.block-frame'))
    }
    await expect(sent.locator('button')).toHaveCount(0)
    await expect(cm.locator('.thought').filter({hasText:'ask @π hello'})).toHaveCount(0)
    const latestMessage = agent => agent.resolve([[0,null]]).findLast(row => row.metadata.function === 'message' && row.metadata.to)
    const received = latestMessage(peer)
    assert.equal(received.content,'ask @π hello')
    assert.equal(received.metadata.to,pi.address)
    // Let CodeMirror finish measuring the new caret before scrolling away.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    await box.evaluate(el=>{el.scrollTop=0})
    const target = cm.locator('[data-line="'+savedIndex+'"]')
    await expect(target).toHaveCount(1)
    await target.click()
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Enter')
    await expect(target).toHaveText('saved thought')
    await expect(target).toBeInViewport()
    await box.evaluate(el=>{el.scrollTop=850})
    await target.click()
    await page.keyboard.insertText('replacement')
    await page.keyboard.press('Meta+Enter')
    await expect(target).toHaveText('saved thought')
    assert.equal(owner.stream.read(savedIndex).content,'saved thought')
    await expect(target).toBeInViewport()
    for (const key of ['Meta+ArrowDown','Meta+End','Control+End','Shift+Meta+ArrowDown']) {
      await page.keyboard.press(key)
      await expect(target).toBeInViewport()
    }
    // Keep scrolling while the history read is in flight. The first day's divider moves
    // to the earlier entries, but the text on screen should stay in place.
    const imageReady=Promise.withResolvers()
    await page.route('**/api/asset?*earlier.svg*',async route=>{
      await imageReady.promise
      await route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"/>'})
    })
    const resume = Promise.withResolvers()
    await page.route('**/api/read?*', async route => {
      await resume.promise
      await route.continue()
    }, {times:1})
    const pending = page.waitForRequest('**/api/read?*',{timeout:5000})
    await box.evaluate(el=>{el.scrollTop=100})
    await pending
    const anchor = await box.evaluate(async el=>{
      el.scrollTop=20
      await new Promise(requestAnimationFrame)
      const row = Array.from(el.querySelectorAll('[data-line]')).find(n=>n.getBoundingClientRect().top>=300)
      return {id:row.dataset.line,top:row.getBoundingClientRect().top}
    })
    resume.resolve()
    await expect.poll(()=>box.evaluate(el=>el.scrollTop)).toBeGreaterThan(120)
    const displacement = () => cm.locator('[data-line="'+anchor.id+'"]').evaluate(
      (el,top)=>Math.abs(el.getBoundingClientRect().top-top),anchor.top)
    await expect.poll(displacement).toBeLessThan(1)
    const earlierImage=cm.locator('img[alt="earlier.svg"]')
    await expect(earlierImage).toBeAttached()
    await expect(earlierImage).not.toBeInViewport()
    await expect.poll(displacement).toBeLessThan(1)
    imageReady.resolve()
    await expect.poll(()=>earlierImage.evaluate(img=>img.naturalHeight)).toBe(400)
    await expect.poll(displacement).toBeLessThan(1)
    const height = await box.evaluate(el=>el.scrollHeight)
    peer.act({function:'message',args:{to:me.address,message:'@koopuluri/@π\n\nwhile reading'}})
    await expect.poll(()=>box.evaluate(el=>el.scrollHeight)).toBeGreaterThan(height)
    await expect.poll(displacement).toBeLessThan(1)
    await expect(draft).not.toBeInViewport()
    await box.evaluate(el=>{el.scrollTop=el.scrollHeight})
    await atY(restingY)
    const relay = cm.locator('.bubble-block.assistant').filter({hasText:'while reading'})
    await expect(relay.locator('.message-text p')).toHaveText(['@π: @koopuluri/@π', 'while reading'])
    await expect(relay.locator('.message-author')).toHaveText('@π')
    await expect(relay.locator('a:not(.message-author)')).toHaveCount(0)
    await box.evaluate(el=>{el.scrollTop=250})
    await expect(draft).not.toBeInViewport()
    await placeDraft(690)
    await draft.click()
    await page.keyboard.press('Shift+U')
    await expect(draft).toHaveText('U')
    await atY(690)
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText('@koopuluri/stream[0]')
    await page.keyboard.press('Enter')
    await expect(cm.locator('a.line-link').last()).toBeAttached()
    await expect(draft).toBeInViewport({ratio:1})
    await expect.poll(draftY).toBeGreaterThan(680)
    async function checkLinkStyle(anchor) {
      await page.mouse.move(0,0)
      await expect(anchor).toHaveCSS('color','rgb(41, 105, 201)')
      await expect(anchor).toHaveCSS('text-decoration-color','rgba(0, 0, 0, 0)')
      await anchor.hover()
      await expect(anchor).toHaveCSS('color','rgb(32, 88, 175)')
      await expect(anchor).toHaveCSS('text-decoration-line','underline')
      await expect(anchor).toHaveCSS('text-decoration-color','rgb(32, 88, 175)')
    }
    async function openTab(anchor,content='.reader') {
      const original = page.url()
      const [tab] = await Promise.all([context.waitForEvent('page',{timeout:5000}),anchor.click()])
      await expect(tab.locator(content)).toBeVisible()
      assert.equal(await tab.evaluate(()=>window.opener),null)
      assert.equal(page.url(),original)
      return tab
    }
    async function checkProfileTab(anchor,address) {
      const tab = await openTab(anchor,'.profile')
      await checkAddress(tab,address)
      await tab.close()
    }
    async function checkExternalTab(anchor) {
      const url = 'https://example.org/'
      await context.route(url,route=>route.fulfill({contentType:'text/html',body:'<main>website</main>'}),{times:1})
      const tab = await openTab(anchor,'main')
      assert.equal(tab.url(),url)
      assert.equal(await tab.evaluate(()=>document.referrer),'')
      await tab.close()
    }
    const creationTab = await openTab(cm.locator('a.line-link').last())
    await expect(creationTab.locator('pre')).toContainText('natural')
    await creationTab.close()
    // A failure does not restore the draft or prevent delivery to the other tags.
    await draft.click()
    await page.keyboard.insertText('ask  later')
    for(let i=0;i<6;i++) await page.keyboard.press('ArrowLeft')
    await page.keyboard.type('@me')
    await expect(page.getByRole('listbox')).toHaveCount(0)
    await page.keyboard.type('mory')
    await expect(draft).toHaveText('ask @memory later')
    await page.keyboard.press('End')
    await page.keyboard.insertText(' @missing @π @koopuluri/@π')
    const shared = 'ask @memory later @missing @π @koopuluri/@π'
    const start=owner.stream.length
    await page.keyboard.press('Enter')
    await expect(cm.locator('[data-receipt="failed"]')).toHaveCount(1)
    await expect(cm.locator('.error')).toHaveText('unknown agent @missing')
    await expect(cm.locator('.error')).toHaveCSS('font-size','15px')
    await expect(cm.locator('.error')).toHaveCSS('color','rgb(174, 64, 50)')
    await expect(cm.locator('.error a')).toHaveCount(0)
    await expect(cm.locator('.sent:has(+ .error)')).toHaveCSS('padding-bottom',await cm.locator('.thought').last().evaluate(el=>getComputedStyle(el).paddingBottom))
    await expect(draft).toHaveText('')
    const sharedLines=sent.filter({hasText:'ask @memory later @missing @π'})
    await expect(sharedLines).toHaveCount(3)
    const sharedLine=sharedLines.first()
    for (const [i,to] of [memory.address,'@missing',pi.address].entries()) {
      const anchors=sharedLines.nth(i).locator('a')
      await expect(anchors).toHaveCount(i===2?2:1)
      const target=anchors.first()
      await expect(target).toHaveAttribute('href','/'+to)
      await expect(target).toHaveAttribute('data-receipt',i===1?'failed':'delivered')
      await expect(target).toHaveCSS('font-weight','440')
      await expect(target).toHaveCSS('color','rgb(41, 105, 201)')
      await expect(anchors.last()).toHaveAttribute('href','/'+to)
    }
    const recorded=()=>Array.from({length:owner.stream.length-start},(_,i)=>owner.stream.read(start+i))
    const actions=()=>recorded().filter(e=>e.type==='action' && e.content.function==='message')
    assert.deepEqual(recorded().filter(e=>e.type==='thought').map(e=>e.content),[])
    assert.deepEqual(actions().map(e=>e.content.args.to),[memory.address,'@missing',pi.address])
    assert(actions().every(e=>e.content.args.message===shared))
    assert.equal(latestMessage(second).content,shared)
    assert.equal(latestMessage(peer).content,shared)
    await expect(page.locator('.notice')).toHaveCount(0)
    await page.reload({waitUntil:'domcontentloaded'})
    await expect(draft).toBeInViewport()
    await expect(sharedLines).toHaveCount(3)
    await expect(cm.locator('[data-receipt="failed"]')).toHaveCount(1)
    // Sent messages remain selectable, but typing cannot replace or resend one.
    await placeDraft(610)
    await sharedLine.click({position:{x:8,y:8}})
    await atY(610)
    await page.keyboard.press('Meta+a')
    await page.keyboard.type('replacement @ - @memory')
    await expect(sharedLines).toHaveCount(3)
    await page.keyboard.press('Enter')
    assert.equal(owner.stream.read(start).content.args.message,shared)
    assert.equal(actions().length,3)
    await expect(draft).toHaveText('')
    await draft.click()
    await page.keyboard.insertText('checking @ and @memory')
    await expect(draft).toHaveText('checking @π and @memory')
    await expect(page.locator('.notice')).toHaveCount(0)
    // A lost response after a successful send must not requeue the thought.
    await page.route('**/api/action', async route => {
      const action = route.request().postDataJSON()
      if (action.function !== 'message' || action.args.to !== pi.address) return route.continue()
      await route.fetch()
      await route.abort()
    })
    await page.keyboard.press('Enter')
    await expect(page.locator('.notice')).toContainText('could not confirm delivery to ' + pi.address)
    await expect(draft).toHaveText('')
    await expect(sent.filter({hasText:'checking @π and @memory'})).toHaveCount(2)
    assert.deepEqual(actions().slice(3).map(e=>e.content.args.to),[pi.address,memory.address])
    await page.unroute('**/api/action')
    await page.getByRole('button',{name:'dismiss'}).click()
    // No confirmed append: restore the draft even if its autosave also fails.
    let offlinePosts = 0
    await page.route('**/api/action',route=>{ offlinePosts++; return route.abort('internetdisconnected') })
    await page.route('**/api/draft',route=>route.abort('internetdisconnected'))
    await draft.click()
    await page.keyboard.insertText('offline @π')
    const failedSave = page.waitForEvent('requestfailed',req=>req.url().endsWith('/api/draft') && req.postData()==='offline @π')
    await page.keyboard.press('Enter')
    await failedSave
    await expect(page.locator('.notice')).toContainText('delivery is uncertain. check history before resending.')
    await expect(draft).toHaveText('offline @π')
    assert.equal(await page.evaluate(key=>sessionStorage.getItem(key),'draft:'+me.address),'offline @π')
    assert.equal(offlinePosts,1)
    assert.equal(actions().length,5)
    await page.unroute('**/api/action')
    await page.unroute('**/api/draft')
    await page.getByRole('button',{name:'dismiss'}).click()
    await draft.click()
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    // Count visible lines, including prior sends and errors but not receipts or activity.
    const visible=()=>owner.resolve([[0,null]]).filter(e=>e.type==='thought' ||
      (e.type==='action' ? !['listen','unlisten','look'].includes(e.content.function) :
        e.metadata.failed || (e.metadata.function==='message' && e.metadata.to)))
    const from=n=>visible().at(-n).index
    const historyReads = []
    const trackHistory = req => { if (req.url().includes('/api/read?')) historyReads.push(req.url()) }
    page.on('request',trackHistory)
    await draft.click()
    await page.keyboard.type('see ^6')
    const preview = draft.locator('.range-preview')
    const range = (first,last) => '@koopuluri/stream[' + first + '-' + last + ']'
    await expect(draft).toHaveText('see ^6')
    await expect(preview).toHaveAttribute('title',range(from(6),owner.stream.length))
    peer.act({function:'message',args:{to:me.address,message:'arrival while typing'},reactToResult:false})
    await expect(preview).toHaveAttribute('title',range(from(6),owner.stream.length))
    const first=from(60), previewY=await draftY()
    assert(first<owner.stream.length-60)
    await page.keyboard.type('0')
    await expect(preview).toHaveAttribute('title',range(first,owner.stream.length))
    await atY(previewY)
    await page.keyboard.press('Backspace')
    await expect(draft).toHaveText('see ^6')
    await page.keyboard.type('0 @π @memory')
    await expect(draft).toHaveText('see ^60 @π @memory')
    const index = owner.stream.length
    await expect(cm.locator(`[data-line="${first}"]`)).toBeAttached()
    await page.keyboard.press('Enter')
    const expanded = 'see ^60 ('+range(first,index)+') @π @memory'
    await expect.poll(()=>latestMessage(peer).content).toBe(expanded)
    await expect.poll(()=>latestMessage(second).content).toBe(expanded)
    assert.equal(owner.stream.read(index).content.args.message,expanded)
    const saved = cm.locator('[data-line="'+index+'"]')
    await expect(saved).toHaveText('see ^60 @π @memory')
    await expect(saved.locator('a.line-link')).toHaveAttribute('title',range(first,index))
    await expect(saved.locator('a.line-link')).toHaveAttribute('href','/'+range(first,index))
    page.off('request',trackHistory)
    assert(historyReads.length>0)
    // Another entry may arrive between preview and the actual append.
    const guarded = '**/api/action?expectedIndex=*'
    await page.route(guarded,async route=>{
      owner.thought('arrived during send')
      await route.continue()
    },{times:1})
    await page.keyboard.insertText('@π ^')
    await expect(preview).toHaveText('^')
    await expect(preview).toHaveAttribute('title',range(from(1),owner.stream.length))
    await page.keyboard.press('Enter')
    await expect.poll(()=>latestMessage(peer).content).toMatch(/^@π \^ \(@koopuluri\/stream\[/)
    const arrival = start + recorded().findIndex(e=>e.content==='arrived during send')
    const corrected = '@π ^ ('+range(arrival,arrival+1)+')'
    assert.equal(latestMessage(peer).content,corrected)
    assert.equal(owner.stream.read(arrival+1).content.args.message,corrected)
    assert.equal(recorded().filter(e=>e.type==='thought' && e.content.startsWith('@π ^')).length,0)
    assert.equal(actions().filter(e=>e.content.args.message===corrected).length,1)
    assert(!recorded().some(e=>e.content?.function==='editExperience'))
    const bare = cm.locator('[data-line="'+(arrival+1)+'"]')
    await expect(bare).toHaveText('@π ^')
    await expect(bare.locator('a.line-link')).toHaveAttribute('title',range(arrival,arrival+1))
    peer.act({function:'message',args:{to:me.address,message:'reply ^ ('+range(arrival,arrival+1)+')'},reactToResult:false})
    const reply = cm.locator('.bubble-block.assistant').filter({hasText:'reply ^'})
    await expect(reply.locator('.message-text')).toHaveText('@π: reply ^')
    await expect(reply.locator('.message-text a:not(.message-author)')).toHaveAttribute('title',range(arrival,arrival+1))
    await checkLinkStyle(bare.locator('a.line-link'))
    await checkLinkStyle(reply.locator('.message-text a:not(.message-author)'))
    await checkProfileTab(bare.locator('[data-destination]'),pi.address)
    const referenceTab = await openTab(bare.locator('a.line-link'))
    await expect(referenceTab.locator('.reader')).toContainText('arrived during send')
    await expect(referenceTab.locator('.outgoing')).toHaveText('@π ^')
    await referenceTab.close()
    await expect(page.locator('.notice')).toHaveCount(0)
    // Repeated conflicts leave the original draft intact and send nothing.
    const busy = owner.stream.length
    let attempts = 0
    await page.route(guarded,async route=>{
      owner.thought('busy ' + ++attempts)
      await route.continue()
    })
    await draft.click()
    await page.keyboard.insertText('@π busy ^')
    await page.keyboard.press('Enter')
    await expect(page.locator('.notice')).toContainText('stream busy')
    await expect(draft).toHaveText('@π busy ^')
    await expect(send).toBeVisible()
    await page.unroute(guarded)
    assert.equal(attempts,3)
    assert.deepEqual(owner.resolve([[busy,null]]).map(e=>e.content),['busy 1','busy 2','busy 3'])
    assert.equal(latestMessage(peer).content,corrected)
    await page.getByRole('button',{name:'dismiss'}).click()
    await draft.click()
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    const drop = async files => cm.evaluate((node, items) => {
      const dataTransfer = new DataTransfer()
      for (const [name, bytes] of items) {
        dataTransfer.items.add(new File([Uint8Array.from(atob(bytes), ch=>ch.charCodeAt(0))], name))
      }
      node.dispatchEvent(new DragEvent('drop', {dataTransfer, bubbles:true, cancelable:true}))
    }, files)
    const png = await page.evaluate(()=>{
      const canvas = document.createElement('canvas')
      canvas.height = 900
      return canvas.toDataURL().split(',')[1]
    })
    const binary = Buffer.from([0,1,2,3,4,5])
    const before = owner.stream.length
    await draft.click()
    await page.keyboard.insertText('before the drop')
    await drop([['π test.png',png],['notes.bin',binary.toString('base64')],['π test.png',png]])
    await expect.poll(()=>owner.stream.length).toBeGreaterThanOrEqual(before + 4)
    const added = Array.from({length:4},(_,i)=>owner.stream.read(before+i))
    assert(added.every(row=>row.type==='thought' && !row.metadata.asset))
    assert.deepEqual(added.map(row=>row.content),[
      'before the drop', '![π test.png](assets/%CF%80%20test.png)', '[notes.bin](assets/notes.bin)',
      '![π test (2).png](assets/%CF%80%20test%20%282%29.png)'
    ])
    const images = cm.locator('.asset-block img[alt^="π test"]')
    await expect(images).toHaveCount(2)
    await expect.poll(()=>images.last().evaluate(img=>img.naturalWidth)).toBe(300)
    await expect(writer).toBeFocused()
    await expect(draft).toBeInViewport()
    await expect(draft).toHaveText('')
    await page.keyboard.insertText('after the drop')
    await expect(draft).toHaveText('after the drop')
    const asset = new URL(await cm.getByText('notes.bin').getAttribute('href'), link)
    assert.deepEqual(readFileSync(join(dir,'stream/assets/notes.bin')),binary)
    const partial = await fetch(asset, {headers:{range:'bytes=1-3'}})
    assert.equal(partial.status,206)
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()),binary.subarray(1,4))
    asset.searchParams.set('name','π test.png')
    assert.equal((await fetch(asset)).status,401)
    await page.reload({waitUntil:'domcontentloaded'})
    await expect.poll(()=>images.first().evaluate(img=>img.naturalWidth)).toBe(300)
    await expect(draft).toHaveText('after the drop')
    const webm = await page.evaluate(async ()=>{
      const canvas = document.createElement('canvas')
      const stream = canvas.captureStream()
      const recorder = new MediaRecorder(stream,{mimeType:'video/webm'})
      const clip = new Promise(resolve=>{recorder.ondataavailable=e=>resolve(e.data)})
      recorder.start()
      canvas.getContext('2d').fillRect(0,0,20,20)
      await new Promise(resolve=>setTimeout(resolve,150))
      recorder.stop()
      stream.getTracks().forEach(t=>t.stop())
      return btoa(String.fromCharCode(...new Uint8Array(await (await clip).arrayBuffer())))
    })
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    const videoStart = owner.stream.length
    await drop([['clip.webm',webm]])
    await page.keyboard.insertText('continuing')
    const video = cm.locator('.asset-block video')
    await expect.poll(()=>video.evaluate(node=>node.videoWidth)).toBe(300)
    assert.equal(owner.stream.read(videoStart).content,'![clip.webm](assets/clip.webm)')
    await expect(draft).toHaveText('continuing')
    await expect(draft).toBeInViewport()
    // Refusing the draft must also cancel its queued files.
    const refused = owner.stream.length
    await page.route('**/api/thought',route=>route.fulfill({status:503,json:{error:'offline'}}))
    await drop([['cancelled.txt','YQ==']])
    await expect(page.locator('.notice')).toContainText('offline')
    await expect(draft).toHaveText('continuing')
    assert.equal(owner.stream.length,refused)
    assert(!existsSync(join(dir,'stream/assets/cancelled.txt')))
    await page.unroute('**/api/thought')
    // Subscribe before recording looks, even when opening a busy stream.
    await page.getByRole('button',{name:'dismiss'}).click()
    const remembered = peer.thought('a remembered experience')
    for (let i=0;i<25;i++) peer.thought('background ' + i)
    peer.act({function:'updatePointer',args:{name:'inner',selection:[remembered]}})
    peer.act({function:'updatePointer',args:{name:'notes',selection:['inner',remembered+1]}})
    const attentionStart = peer.stream.length
    peer.act({function:'updateAttention',args:['notes',[attentionStart,null]]})
    peer.act({function:'look',args:{target:pi.address+'/stream['+remembered+']'},reactToResult:false})
    const unchanged = peer.stream.length
    const event = pi.address + '/events/experience/end'
    const subscriptions = () => owner.subscriptions.filter(s=>s.event===event)
    await page.keyboard.insertText(' @π')
    const tag = draft.locator('.recipient-tag')
    await expect(tag).toHaveAttribute('href','/'+pi.address)
    const beforeProfile = owner.stream.length
    const requestsBeforeProfile = eventRequests.length
    await tag.click()
    await checkProfile(pi.address,true)
    assert.equal(eventRequests.length,requestsBeforeProfile)
    assert.equal(subscriptions().length,0)
    const profileLooks = owner.resolve([[beforeProfile,null]]).filter(e=>e.type==='action' && e.content.function==='look')
    assert.deepEqual(profileLooks.map(e=>e.content.args.target),[pi.address])
    const home = page.locator('.address').getByRole('link',{name:me.address,exact:true})
    await expect(home).toHaveAttribute('href','/'+me.address)
    await expect(root.locator('a')).toHaveCount(1)
    await expect(home).toHaveCSS('color','rgba(0, 0, 0, 0.5)')
    await home.hover()
    await expect(home).toHaveCSS('color','rgb(0, 0, 0)')
    await expect(home).toHaveCSS('cursor','pointer')
    await expect(home).toHaveCSS('text-decoration-line','none')
    await expect(root).toHaveCSS('color','rgba(0, 0, 0, 0.5)')
    assert.equal(decodeURI(new URL(page.url()).pathname),'/'+pi.address)
    await profileLink('attention').click()
    await checkAddress(page,pi.address+'/attention')
    const view = page.locator('.reader')
    await expect(view).toBeVisible()
    await expect(page.locator('[contenteditable=true], .draft')).toHaveCount(0)
    assert.deepEqual(eventRequests.at(-1),['POST',pi.address,'1'])
    await expect(dot).toHaveAttribute('title',pi.address+' idle')
    await expect(view.locator('.pointer')).toHaveText('notes')
    await expect(view.locator('.full-stream')).toHaveCount(0)
    await expect(view).not.toContainText('background 24')
    assert.equal(peer.stream.length,unchanged)
    assert.equal(subscriptions().length,1)
    const sub = subscriptions()[0].index
    const visited = () => Array.from({length:owner.stream.length-sub},(_,i)=>owner.stream.read(sub+i))
    const targets = () => visited().filter(e=>e.type==='action' && e.content.function==='look').map(e=>e.content.args.target)
    assert.deepEqual(targets(),[pi.address+'/stream',pi.address+'/attention',pi.address+`/stream[${attentionStart}-${unchanged-1}]`])
    const notesTab = await openTab(view.locator('.pointer'))
    await checkAddress(notesTab,pi.address+'/pointers/notes')
    await expect(notesTab.locator('.pointer')).toHaveText('inner')
    await expect(notesTab.locator('.reader')).toContainText('background 0')
    await expect(notesTab.locator('.reader')).not.toContainText('a remembered experience')
    await notesTab.close()
    const detailTab = await openTab(view.locator('.compact').last())
    const snapshot = JSON.parse(await detailTab.locator('pre').textContent())
    assert.deepEqual(snapshot,peer.stream.read(unchanged-1))
    await checkAddress(detailTab,pi.address+`/stream[${unchanged-1}]`)
    const copiedURL = detailTab.url()
    await detailTab.close()
    peer.thought('new thought')
    await expect(view).toContainText('new thought')
    peer.observe('stream test')
    await expect(view).toContainText('checking')
    await expect(dot).toHaveAttribute('title',pi.address+' active')
    const next = peer.stream.length
    more.resolve()
    await expect(view).toContainText('checking the logs')
    assert.equal(peer.stream.length,next)
    const other = await browser.newPage()
    await other.goto(link.origin+'/'+pi.address+'/stream')
    await checkAddress(other,pi.address+'/stream')
    const otherStream = other.locator('.reader')
    await expect(otherStream).toContainText('checking the logs')
    await expect(other.locator('.activity')).toHaveAttribute('title',pi.address+' active')
    commit.resolve()
    await expect(dot).toHaveAttribute('title',pi.address+' idle')
    await expect(otherStream.locator(`[data-line="${next-1}"] .compact`)).toHaveText('react()')
    await expect(otherStream.locator(`[data-line="${next+1}"] .compact`)).toHaveText(
      `observed: react [${next-1}] ${JSON.stringify(peer.stream.read(next+1).content)}`)
    for (const pane of [view,otherStream]) {
      await expect(pane.locator('.thought').filter({hasText:'checking the logs'})).toHaveCount(1)
    }
    assert.equal(peer.stream.length,next+2)
    assert.equal(subscriptions().length,1)
    peer.act({function:'updateAttention',args:[remembered,remembered,[peer.stream.length,null]]})
    await expect(view.locator('.pointer')).toHaveCount(0)
    await expect(view.locator('.thought')).toHaveCount(2)
    await expect(view.locator('.thought').last()).toContainText('a remembered experience')
    await otherStream.evaluate(el=>{el.scrollTop=0})
    await expect(otherStream).toContainText('background 0')
    const ownerProfileStart = owner.stream.length
    await home.click()
    await checkProfile(me.address,false)
    assert.equal(owner.stream.length,ownerProfileStart)
    await profileLink('stream').click()
    await expect(draft).toContainText('continuing @π')
    peer.thought('still listening')
    await expect(otherStream).toContainText('still listening')
    assert.equal(subscriptions()[0].index,sub)
    await other.close()
    await expect.poll(()=>subscriptions().length).toBe(0)
    assert(visited().some(e=>e.content?.function==='unlisten' && e.content.args.index===sub))
    const visit = path => page.goto(link.origin+'/'+path)
    const indices = () => view.locator('[data-line]').evaluateAll(rows=>rows.map(row=>Number(row.dataset.line)))
    const selection = pi.address+`/stream[0-1, notes, ${remembered}, 0]`
    await visit(selection)
    await checkAddress(page,selection)
    await expect.poll(indices).toEqual([0,1,remembered,remembered+1,remembered,0])
    assert.equal(targets().at(-1),pi.address+`/stream[0-1,notes,${remembered},0]`)
    await expect(view.locator('.entry + .entry')).toHaveCount(5)
    await expect(view.locator('.full-stream')).toHaveAttribute('href','/'+pi.address+'/stream')
    for (const width of [1440,390,1080]) {
      await page.setViewportSize({width,height:740})
      await expect(view.locator('time').first()).toBeVisible()
      await expect(view.locator('.index').last()).toHaveCSS('font-size','13px')
      await expect(view.locator('.text-line').first()).toHaveCSS('font-size','15px')
      assert(await view.evaluate(el=>el.scrollWidth===el.clientWidth))
      const area=await view.locator('.entry').first().boundingBox()
      assert(Math.abs(area.x+area.width/2-width/2)<1)
      const stamp=await view.locator('time').first().boundingBox()
      const number=await view.locator('.index').first().boundingBox()
      const content=await view.locator('.compact').first().boundingBox()
      assert.equal(content.height,21)
      if (width >= 820) {
        assert.equal(number.x+number.width,area.x-16)
        assert.equal(stamp.x,area.x+area.width+8)
        assert.equal(stamp.y,content.y)
      } else {
        assert(number.x>=area.x && stamp.x+stamp.width<=area.x+area.width)
        assert(stamp.y<content.y)
      }
    }
    await view.locator('.full-stream').click()
    await expect(view.locator('.entry').last()).toContainText('still listening')
    await expect.poll(()=>view.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight)).toBeLessThan(2)
    await visit(me.address+'/stream[0,1,0]')
    await expect.poll(indices).toEqual([0,1,0])
    owner.thought('not in the snapshot')
    await expect(dot).toHaveAttribute('data-state','idle')
    await checkAddress(page,me.address+'/stream[0,1,0]')
    await expect(writer).toHaveCount(0)
    await expect.poll(indices).toEqual([0,1,0])
    await view.locator('.full-stream').click()
    await checkAddress(page,me.address+'/stream')
    await expect(draft).toContainText('continuing @π')
    await expect(view).toHaveCount(0)
    await expect(cm).toContainText('not in the snapshot')
    await expect(dot).toHaveAttribute('data-state','idle')
    const fresh = owner.thought('fresh on the writing page')
    await expect(cm).toContainText('fresh on the writing page')
    assert.equal(owner.stream.length,fresh+1)
    assert.equal(targets().filter(t=>t===me.address+'/stream[0,1,0]').length,1)
    const selfEvent = me.address+'/events/experience/end'
    assert(!owner.subscriptions.some(s=>s.event===selfEvent))
    await visit(me.address+'/attention')
    await checkAddress(page,me.address+'/attention')
    await expect(page.locator('.opening')).toContainText('only available for artificial agents')
    await expect(page.locator('.reader, .writer')).toHaveCount(0)
    // A cyclic listen is rejected, but the underlying look still works.
    owner.act({function:'grant',args:{permission:'listen',to:memory.address,target:selfEvent}})
    const listener = second.act({function:'listen',args:{event:selfEvent}})
    second.thought('static memory')
    await visit(memory.address+'/attention')
    await expect(view).toContainText('static memory')
    await expect(dot).toHaveAttribute('data-state','idle')
    assert(visited().some(e=>e.content?.error==='automatic subscription cycle'))
    assert.deepEqual(eventRequests.at(-1),['GET',pi.address,null])
    second.act({function:'unlisten',args:{index:listener}})
    await home.click()
    await profileLink('stream').click()
    await expect(draft).toBeVisible()
    await expect(cm.locator('.error').last()).toContainText('automatic subscription cycle')
    // Close the first event stream after a repeated cursor. The next
    // subscription must restore the tail, including entries missed offline.
    const remote = host.agents.find(a=>a.address===reader.address)
    for (let i=0;i<32;i++) remote.thought('remote note '+i)
    await page.route('**/api/events?*',route=>{
      const cursor = 'data: '+(owner.stream.length-1)+'\n\n'
      return route.fulfill({contentType:'text/event-stream',body:cursor+cursor})
    },{times:1})
    await visit(reader.address+'/attention')
    await expect(view).toContainText('remote note 31')
    await expect(page.locator('.notice')).toContainText('offline')
    remote.thought('while disconnected')
    await expect(view).toContainText('while disconnected')
    await expect(view.locator('.entry')).toHaveCount(remote.stream.length)
    await expect(dot).toHaveAttribute('data-state','idle')
    await expect.poll(()=>view.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight)).toBeLessThan(2)
    remote.thought('after reconnect')
    await expect(view).toContainText('after reconnect')
    assert.deepEqual(await indices(),Array.from({length:remote.stream.length},(_,i)=>i))
    const entry = i => view.locator(`[data-line="${i}"]`)
    const alarm = remote.act({function:'listen',args:{event:'@time/events/1',interrupt:false}})
    const listenRow = entry(alarm).locator('.compact')
    await expect(listenRow).toHaveText('listen(@time/events/1)')
    await expect(listenRow.locator('span')).toHaveText(['listen(',')'])
    await expect(entry(alarm+1).locator('.compact')).toHaveText('observed: emit @time/events/1')
    const emitted = remote.experience({type:'observation',content:{count:3},metadata:{
      timestamp:new Date().toISOString(),function:'emit',event:inboxConfig.event,source:me.address+'/stream[5]'
    }},'passive')
    await expect(entry(emitted).locator('.compact')).toHaveText(`observed: emit ${inboxConfig.event} {"count":3}`)
    // Read from the remote agent's perspective, including a real message
    // whose body is identical to a successful delivery receipt.
    owner.act({function:'grant',args:{to:reader.address,permission:'message',target:me.address}})
    remote.act({function:'grant',args:{to:me.address,permission:'message',target:reader.address}})
    const sendTo = (agent,to,message) => agent.act({function:'message',args:{to,message},reactToResult:false})
    const body = 'long '.repeat(220)+'last line'
    const outbound = sendTo(remote,me.address,body+' https://example.org/')
    const inbound = remote.stream.length
    sendTo(owner,reader.address,'**reply** with `code`\n\n'+body+' '+me.address+'/stream[0]')
    sendTo(owner,reader.address,'delivered')
    const rejected = sendTo(remote,memory.address,'cannot send')
    // The reader's @π alias points elsewhere; the action is authoritative.
    const otherSend = remote.experience({type:'action',content:{function:'message',args:{to:'@reader/@π',message:'ask @π about @memory'}},metadata:{timestamp:new Date().toISOString()}})
    const recipient = entry(otherSend).locator('.outgoing a')
    await expect(recipient).toHaveText('@π')
    await expect(recipient).toHaveAttribute('href','/@reader/@π')
    const blue = entry(outbound).locator('.outgoing')
    const gray = entry(inbound).locator('.block-frame')
    await expect(blue).toHaveText(me.address+': '+body+' https://example.org/')
    await expect(blue).toHaveCSS('background-color','rgb(239, 246, 255)')
    await expect(blue.locator('[data-destination]')).toHaveAttribute('href','/'+me.address)
    await expect(blue.locator('[data-destination]')).toHaveAttribute('title',me.address)
    await expect(blue.locator('[data-destination]')).toHaveCSS('font-weight','440')
    await checkLinkStyle(blue.locator('[data-destination]'))
    await expect(gray).toHaveCSS('background-color','rgb(244, 243, 243)')
    await expect(gray.locator('.message-author')).toHaveAttribute('href','/'+me.address)
    await expect(gray.locator('strong')).toHaveText('reply')
    await expect(gray.locator('code')).toHaveText('code')
    await expect(gray).toContainText('last line')
    await expect(entry(inbound+1).locator('.message-text')).toHaveText(me.address+': delivered')
    const receiptRow = entry(outbound+1).locator('.compact')
    await expect(receiptRow).toHaveText(`observed: message [${outbound}] delivered`)
    await expect(receiptRow.locator('span')).toHaveText('observed:')
    for (const compact of [listenRow,receiptRow,entry(rejected).locator('.compact'),entry(rejected+1).locator('.compact')]) {
      const failed = compact !== receiptRow && compact !== listenRow
      await expect(compact).toHaveCSS('font-weight','400')
      await expect(compact).toHaveCSS('color',failed?'rgb(174, 64, 50)':'rgb(121, 122, 115)')
      for (const part of await compact.locator('span').all()) {
        await expect(part).toHaveCSS('font-weight','400')
        await expect(part).toHaveCSS('color',failed?'rgb(174, 64, 50)':'rgb(17, 17, 17)')
      }
    }
    async function readerLabels(tab,width) {
      await tab.setViewportSize({width,height:844})
      const pane = tab.locator('.reader')
      for (const id of [outbound,inbound,outbound+1]) {
        const row = pane.locator(`[data-line="${id}"]`)
        const stamp = row.locator('time'), number = row.locator('.index')
        await expect(number).toBeVisible()
        await expect(stamp).toBeVisible()
        await expect(number).toHaveText(`[${id}]`)
        await expect(stamp).toHaveText(/^\d\d:\d\d:\d\d$/)
        const n = await number.boundingBox(), t = await stamp.boundingBox()
        const content = await row.locator('.outgoing,.block-frame,.compact').boundingBox()
        assert(n.x>=0 && t.x+t.width<=width)
        if (width>=820) {
          assert(n.x+n.width<content.x && t.x>content.x+content.width)
          assert.equal(n.y,t.y)
          assert.equal(t.y,content.y+(id===outbound+1?0:16))
        } else assert(t.y+t.height<=content.y+1)
      }
      assert(await pane.evaluate(el=>el.scrollWidth===el.clientWidth))
    }
    await page.mouse.move(0,0)
    for (const width of [1440,390,1080]) await readerLabels(page,width)
    const raw = await openTab(blue)
    assert.deepEqual(JSON.parse(await raw.locator('pre').textContent()),remote.stream.read(outbound))
    await raw.close()
    const embedded = await openTab(gray.locator('a:not(.message-author)'))
    await expect(embedded.locator('pre')).toContainText('natural')
    await embedded.close()
    await checkProfileTab(gray.locator('.message-author'),me.address)
    await checkProfileTab(blue.locator('[data-destination]'),me.address)
    await checkExternalTab(blue.locator('.line-link'))
    await visit(reader.address+'/stream')
    await expect(gray).toContainText('last line')
    await expect(blue).toContainText('last line')
    await readerLabels(page,1080)
    const tablet = await browser.newPage({hasTouch:true,viewport:{width:820,height:844}})
    await tablet.goto(link.origin+'/'+reader.address+`/stream[${outbound}-${inbound}]`)
    assert(await tablet.evaluate(()=>matchMedia('(any-hover: none)').matches))
    await readerLabels(tablet,820)
    await tablet.close()
    await page.setViewportSize({width:1080,height:740})
    let refusals = 0
    await page.route('**/api/action',route=>{
      refusals++
      return route.fulfill({status:400,json:{error:'permanent refusal'}})
    })
    await visit(reader.address+'/attention')
    await expect(page.locator('.opening')).toHaveText('permanent refusal')
    await page.waitForTimeout(1400)
    assert.equal(refusals,1)
    await page.unroute('**/api/action')
    await visit(me.address+'/stream')
    await expect(draft).toBeVisible()
    // Simulate snapshots exhausting the host selection budget on both the
    // opening read and the previous page. Smaller reads go to the real host.
    const budgetRows = Array.from({length:52},(_,i)=>owner.thought('budget row '+i))
    const oversized = []
    const limitRead = route=>{
      const target = new URL(route.request().url()).searchParams.get('target')
      const [first,last] = target.split('[')[1].slice(0,-1).split('-').map(Number)
      if (!(last-first >= 12)) return route.continue()
      oversized.push([first,last])
      return route.fulfill({status:400,json:{error:'selection too large'}})
    }
    await page.route('**/api/read?*',limitRead)
    await page.reload()
    await expect(draft).toBeVisible()
    await expect(cm).toContainText('budget row 51')
    const visibleBudget = () => cm.locator('.thought').filter({hasText:'budget row '}).evaluateAll(
      rows=>rows.map(row=>Number(row.dataset.line)))
    const initial = await visibleBudget()
    assert.deepEqual(initial,budgetRows.slice(-initial.length))
    assert(initial.length>0 && initial.length<=settings.pageSize)
    assert(oversized.some(([a,b])=>a===initial[0] && b>=budgetRows.at(-1)))
    oversized.length=0
    await box.evaluate(el=>{el.scrollTop=0})
    await expect.poll(visibleBudget).toEqual(budgetRows.slice(-initial.length-settings.pageSize))
    assert(oversized.some(([a,b])=>a===initial[0]-settings.pageSize && b===initial[0]-1))
    await page.unroute('**/api/read?*',limitRead)
    // A full page of looks, followed by earlier history with tall replies.
    for (let i=0;i<30;i++) {
      owner.thought('note '+i)
      peer.act({function:'message',args:{to:me.address,message:'reply '+i+'\n\n'+
        'wrapped message text '.repeat(i%6===0 ? 420 : 32)},reactToResult:false})
    }
    // Scrolling must continue past a whole page with no visible experiences.
    const hiddenPage = () => {
      for (let i=0;i<settings.pageSize*2;i++) owner.observe('hidden '+i)
    }
    hiddenPage()
    const looks=[]
    for (let i=0;i<10;i++) {
      looks.push(owner.act({function:'look',args:{target:me.address+'/stream[0]'},reactToResult:false}))
    }
    hiddenPage()
    await page.reload()
    await expect(cm).toContainText('reply 29')
    await expect(cm.locator('.action-block')).toHaveCount(0)
    await expect(cm.locator('.detail .line-link')).toHaveCount(0)
    const ids=()=>cm.locator('[data-line]').evaluateAll(rows=>rows.map(row=>Number(row.dataset.line)))
    assert(!(await ids()).some(i=>looks.includes(i)))
    await expect(draft).toBeInViewport()
    await box.hover()
    await page.mouse.wheel(0,-540)
    const drift = await box.evaluate(async el=>{
      await document.fonts.ready
      const frame = () => new Promise(requestAnimationFrame)
      await frame()
      await frame()
      let worst = 0
      for(let i=0;i<110;i++) {
        const y=el.getBoundingClientRect().top+el.clientHeight/2
        const row=Array.from(el.querySelectorAll('[data-line]')).find(n=>n.getBoundingClientRect().bottom>=y)
        if(!row) throw Error('missing visible row during scroll')
        const top=row.getBoundingClientRect().top
        const delta=Math.min(el.scrollTop,95)
        el.scrollTop-=delta
        await frame()
        const same=el.querySelector('[data-line="'+row.dataset.line+'"]')
        if(!same) throw Error('lost visible row '+row.dataset.line)
        worst=Math.max(worst,Math.abs(same.getBoundingClientRect().top-top-delta))
      }
      return worst
    })
    assert(drift < 2,'scroll drift of '+drift+'px')
    await expect(cm).toContainText('reply 29')
    await expect(cm.locator('.message-text').filter({hasText:'reply 29'})).not.toBeInViewport()
    // A compact action in a saved reply should read like a stream action after refresh.
    const sample = {function:'message', args:{to:pi.address,message:'long line '.repeat(40)}}
    const snippet = '  echo "<b>@π</b> & https://example.org/' + 'x'.repeat(120) + '"'
    peer.act({function:'message',args:{to:me.address,message:[
      'saved `example`', '```json', JSON.stringify(sample), '```', '```sh', snippet, '```'
    ].join('\n')},reactToResult:false})
    await page.setViewportSize({width:480,height:900})
    await page.reload()
    const savedReply = cm.locator('.message-text').filter({hasText:'saved example'})
    const fences = savedReply.locator('pre')
    await expect(fences).toHaveCount(2)
    for (const fence of await fences.all()) {
      assert(await fence.evaluate(el=>el.scrollWidth <= el.clientWidth), 'code should wrap inside the message')
      await expect(fence).toHaveClass('action-json')
      await expect(fence.locator('code')).toHaveCSS('font-family',/Geist Mono/)
      await expect(fence.locator('code')).toHaveCSS('font-size','13px')
    }
    assert.equal(await fences.first().textContent(), JSON.stringify(sample,null,2))
    await expect(fences.first().locator('.json-key').first()).toHaveText('"function"')
    assert.equal(await fences.last().textContent(),snippet+'\n')
    await expect(fences.locator('b,a')).toHaveCount(0)
    await expect(savedReply.locator('p code')).toHaveText('example')
    await expect(fences.first()).toHaveCSS('background-color','rgba(0, 0, 0, 0.02)')
    await expect(savedReply.locator('p code')).toHaveCSS('background-color','rgb(230, 229, 229)')
    // Enable an actual nested inbox only for this part of the fixture.
    const mailbox = host.agents.find(a=>a.address===inboxAddress)
    // A broken redirect falls back to the intended recipient, without a via label.
    second.act({function:'redirectMessages',args:{to:inboxAddress}})
    const toMemory = () => owner.act({function:'message',args:{to:memory.address,message:'check route'}})
    const routed = toMemory()
    owner.act({function:'retireSubagent',args:{target:inboxAddress}})
    const fallback = toMemory()
    owner.act({function:'activateSubagent',args:{target:inboxAddress}})
    second.act({function:'redirectMessages',args:{to:null}})
    const rowAt = i => cm.locator(`[data-line="${i}"]`)
    for (const id of [routed,fallback]) {
      await expect(rowAt(id).locator('[data-receipt=delivered]')).toBeAttached()
      await expect(rowAt(id+1)).toHaveCount(0)
    }
    // Legacy receipt separated from its source by a different message action.
    const timestamp = new Date().toISOString()
    const legacyAction = () => owner.experience({type:'action',content:{function:'message',args:{to:pi.address,message:'old'}},metadata:{timestamp}})
    const old = legacyAction(), intervening = legacyAction()
    const legacy = owner.experience({type:'observation',content:'delivered',metadata:{timestamp,function:'message',source:me.address+'/stream['+old+']'}},'passive')
    await expect(rowAt(old).locator('[data-receipt=delivered]')).toBeAttached()
    await expect(rowAt(legacy)).toHaveCount(0)
    await expect(rowAt(intervening)).toHaveCSS('padding-bottom',await rowAt(old).evaluate(el=>getComputedStyle(el).paddingBottom))
    owner.act({function:'listen',args:{event:inboxConfig.event}})
    const ready = count => mailbox.act({function:'emit',args:{event:'ready',payload:{count}}})
    writeFileSync(join(dir,'.client','settings.json'),JSON.stringify({...settings,inbox:inboxConfig}))
    ready(3)
    for (let i=0;i<settings.pageSize+1;i++) owner.thought('after inbox notification '+i)
    await page.reload()
    const badge=page.locator('.inbox')
    await expect(badge).toHaveText('3')
    assert((await ids()).every(id=>owner.stream.read(id).type==='thought'))
    await layout()
    await badge.click()
    await expect(badge).toHaveCount(0)
    await expect(root).toBeVisible()
    ready(2)
    await expect(badge).toHaveText('2')
    await draft.click()
    await page.keyboard.press('Shift+P')
    await expect(badge).toHaveText('2')
    await page.keyboard.press('Meta+Shift+P')
    await expect(badge).toHaveCount(0)
    const calls=owner.resolve([[0,null]]).filter(e=>e.type==='action' && e.content.function==='call' && e.content.args.tool===inboxConfig.tool)
    assert.equal(calls.length,2)
    await page.goto(link.origin+'/'+inboxAddress)
    await expect(root.locator('a')).toHaveCount(2)
    await checkProfile(inboxAddress,true)
    await profileLink('attention').click()
    await checkAddress(page,inboxAddress+'/attention')
    await expect(dot).toHaveAttribute('title',pi.address+' idle')
    peer.observe('simulate failure')
    await expect(dot).toHaveAttribute('title',pi.address+' failed — invalid json in model action')
    peer.observe('recovered')
    await expect(dot).toHaveAttribute('title',pi.address+' idle')
    await expect(root.getByRole('link',{name:'@memory'})).toHaveAttribute('href','/'+memory.address)
    await home.click()
    await profileLink('stream').click()
    await expect(draft).toBeVisible()
    await expect(badge).toHaveCount(0)
    // A failed save must survive navigation.
    await page.emulateMedia({reducedMotion:'reduce'})
    await expect(bubble).toHaveCSS('transition-duration','0s')
    const diskDraft=()=>JSON.parse(readFileSync(join(dir,'.client/drafts.json'))).draft
    const tabDraft=()=>page.evaluate(key=>sessionStorage.getItem(key),'draft:'+me.address)
    const previousDraft=diskDraft()
    const unsaved='keep this\nsecond line'
    assert.notEqual(previousDraft,unsaved)
    // A pagehide keepalive can outlive Playwright's page routes. Fail the
    // PUT at fetch time in both documents, including the final flush.
    await page.addInitScript(()=>{
      const send=window.fetch.bind(window)
      window.fetch=(url,options)=>{
        if (url==='/api/draft' && !sessionStorage.getItem('allowSave')) {
          return Promise.resolve(Response.json({error:'save unavailable'},{status:503}))
        }
        return send(url,options)
      }
    })
    await page.reload()
    await expect(writer).toBeVisible()
    await writer.focus()
    await page.keyboard.press('Meta+a')
    await page.keyboard.insertText('keep this')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.insertText('second line')
    await expect(page.locator('.notice')).toContainText('draft not saved')
    assert.equal(diskDraft(),previousDraft)
    assert.equal(await tabDraft(),unsaved)
    await page.reload()
    await expect(draft).toHaveText('keep this second line')
    await expect(page.locator('.notice')).toContainText('draft not saved')
    assert.equal(diskDraft(),previousDraft)
    assert.equal(await tabDraft(),unsaved)
    await page.evaluate(()=>sessionStorage.setItem('allowSave','yes'))
    await page.getByRole('button',{name:'dismiss'}).click()
    await writer.focus()
    await page.keyboard.press('Meta+a')
    await page.keyboard.insertText('long draft '.repeat(500))
    const writingBox=page.locator('.writer .cm-scroller')
    await expect.poll(draftY).toBeLessThan(0)
    // Scroll offsets round to pixels; wrapped line boxes retain fractions.
    await expect.poll(()=>draft.evaluate(el=>Math.round(el.getBoundingClientRect().bottom))).toBeLessThanOrEqual(page.viewportSize().height)
    assert.equal(await writingBox.evaluate(el=>el.scrollTop),0)
    await page.keyboard.press('Meta+a')
    await page.keyboard.insertText('first line')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.insertText('last line')
    await page.keyboard.press('Enter')
    await expect(cm.locator('.thought').last()).toHaveText('first line last line')
    await aligned()
    await expect(writer).toBeFocused()
    await expect(draft).toHaveText('')
    await expect(draft).toBeInViewport({ratio:1})
    await expect.poll(diskDraft).toBe('')
    await expect.poll(tabDraft).toBe(null)
    // Simulate the redundant copy left by a successful pagehide keepalive.
    await page.evaluate(key=>sessionStorage.setItem(key,''),'draft:'+me.address)
    await page.reload()
    await expect(writer).toBeVisible()
    assert.equal(await tabDraft(),null)
    await expect(page.locator('.notice')).toHaveCount(0)
    // Paste the browser URL of π’s detail tab, or its human-readable form.
    const literalURL = link.origin+'/'+pi.address+`/stream[${unchanged-1}]`
    assert.equal(copiedURL,literalURL.replace('π','%CF%80'))
    for (const url of [literalURL,copiedURL,copiedURL.replace('[','%5B').replace(']','%5D')]) {
      await writer.focus()
      await paste(url)
      await expect(draft).toHaveText(url)
      await expect(draft.locator('a.line-link')).toHaveAttribute('href',url)
      await page.keyboard.press('Enter')
      const savedURL = cm.locator('.thought').last().locator('a.line-link')
      await expect(savedURL).toHaveAttribute('href',url)
      const reopened = await openTab(savedURL)
      assert.equal(reopened.url(),new URL(url).href)
      assert.deepEqual(JSON.parse(await reopened.locator('pre').textContent()),snapshot)
      await reopened.close()
    }
    await writer.focus()
    await paste(`see [(${copiedURL})].`)
    await expect(draft.locator('a.line-link')).toHaveAttribute('href',copiedURL)
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    // Markdown agent links preserve the full same-origin path, including Unicode.
    peer.act({function:'createSubagent',args:[artificial('builder')]})
    peer.act({function:'message',args:{to:me.address,message:
      'bare @builder, explicit [@builder](/@koopuluri/@π/@builder), [@base](/@koopuluri/@π/@base), [invalid](//example.org), [other](/api/config), ' +
      '[your profile](/@koopuluri), [my profile](/@koopuluri/@π), [my attention](/@koopuluri/@π/attention), ' +
      '[your stream](/@koopuluri/stream), [launch notes](/@koopuluri/stream[18495-18518]), ' +
      '[sample](/@koopuluri/stream[0-1]), [pointer](/@koopuluri/@π/pointers/notes), [invalid resource](/@koopuluri/api/config), [website](https://example.org/)'},reactToResult:false})
    const linkedReply = cm.locator('.bubble-block.assistant').filter({hasText:'bare @builder, explicit @builder, @base, invalid, other'}).last()
    const builderLink = linkedReply.getByRole('link',{name:'@builder',exact:true})
    await expect(builderLink).toHaveCount(1)
    await expect(builderLink).toHaveAttribute('href','/@koopuluri/@π/@builder')
    await expect(linkedReply.getByRole('link',{name:'@base',exact:true})).toHaveAttribute('href','/@koopuluri/@π/@base')
    const localLinks = {
      'your profile': me.address, 'my profile': pi.address, 'my attention': pi.address+'/attention',
      'your stream': me.address+'/stream', 'launch notes': me.address+'/stream[18495-18518]',
      sample: me.address+'/stream[0-1]', pointer: pi.address+'/pointers/notes'
    }
    const replyLink = name => linkedReply.getByRole('link',{name,exact:true})
    for (const [name,path] of Object.entries(localLinks)) {
      await expect(replyLink(name)).toHaveAttribute('href','/'+path)
    }
    await expect(replyLink('website')).toHaveAttribute('href','https://example.org/')
    await expect(linkedReply.locator('a[href]')).toHaveCount(4+Object.keys(localLinks).length)
    const thoughtLink = cm.locator('.thought a.line-link').last()
    for (const anchor of [thoughtLink, builderLink, replyLink('launch notes'), replyLink('website')]) {
      await checkLinkStyle(anchor)
    }
    for (const name of ['my attention','sample','your stream']) {
      const tab = await openTab(replyLink(name),name === 'your stream' ? '.writer' : '.reader')
      await checkAddress(tab,localLinks[name])
      await tab.close()
    }
    await checkProfileTab(builderLink,'@koopuluri/@π/@builder')
    await checkExternalTab(replyLink('website'))
    await expect(writer).toBeVisible()
    // Give the touch viewport a full page of visible history before scrolling.
    for (let i=0;i<settings.pageSize;i++) owner.thought(`touch history ${i}`)
    const touch=await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:390,height:844}})
    touch.on('pageerror',error=>errors.push(error.message))
    await touch.goto(link.origin)
    const touchDraft=touch.locator('.writer .draft')
    await touchDraft.tap()
    await touch.evaluate(()=>document.fonts.ready)
    await checkAddress(touch,me.address+'/stream')
    await layout(touch)
    assert((await touch.locator('.composer').boundingBox()).width >= 340)
    const latestY=(await touchDraft.boundingBox()).y
    await touch.keyboard.insertText('a private touch note')
    await aligned(touch)
    await expect(touch.locator('.composer svg')).toHaveCount(0)
    const save=touch.getByRole('button',{name:'save thought'})
    await expect(save).toBeVisible()
    assert.equal((await touchDraft.boundingBox()).y,latestY)
    const touchBox=touch.locator('.canvas')
    await touchBox.evaluate(el=>{el.scrollTop=0})
    await expect(touchDraft).not.toBeInViewport()
    await expect(save).not.toBeInViewport()
    await touchBox.evaluate(el=>{el.scrollTop=el.scrollHeight})
    await expect.poll(async()=>Math.abs((await touchDraft.boundingBox()).y-(await touchBox.boundingBox()).y-48)).toBeLessThan(1)
    // Typing at the lower edge should reveal the whole save target without resetting the draft.
    await touchBox.evaluate(el=>{el.scrollTop-=el.clientHeight-74})
    await touch.keyboard.insertText('!')
    await expect(save).toBeInViewport({ratio:1})
    const clearance=()=>save.evaluate(el=>innerHeight-el.getBoundingClientRect().bottom)
    await expect.poll(clearance).toBeGreaterThanOrEqual(15)
    assert(await clearance()<30)
    await touch.keyboard.press('Backspace')
    await expect(touchDraft).toHaveText('a private touch note')
    await save.tap()
    await expect(touch.locator('.history .thought').last()).toHaveText('a private touch note')
    await expect(touchDraft).toHaveText('')
    await touch.keyboard.insertText('touch message @memory')
    await centered(touch)
    await touch.getByRole('button',{name:'send message'}).tap()
    await expect.poll(()=>latestMessage(second)?.content).toBe('touch message @memory')
    await expect(touchDraft).toHaveText('')
    await expect(touch.locator('.activity')).toHaveAttribute('title',pi.address+' idle')
    const lastPair=activitySubscriptions().map(s=>s.index)
    assert.equal(lastPair.length,2)
    await touch.close()
    peer.observe('simulate failure')
    await expect(dot).toHaveAttribute('data-state','failed')
    assert.deepEqual(activitySubscriptions().map(s=>s.index),lastPair)
    // Headless Chromium reports every tab as visible. Simulate only the
    // visibility change; use real HTTP connections and host subscriptions.
    const hide = (tab, hidden = true) => tab.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { configurable:true, value:hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    await writer.focus()
    await page.keyboard.insertText('unfinished draft')
    const editorNode = await writer.elementHandle()
    await hide(page)
    await expect.poll(()=>activitySubscriptions().length).toBe(0)
    const missed = owner.thought('while writer hidden')
    const tabs = []
    // Six open tabs in one connection pool must not block a seventh.
    for (let i=0;i<5;i++) {
      const tab = await context.newPage()
      tabs.push(tab)
      await tab.goto(link.origin+'/'+pi.address+(i ? '/stream' : '/attention'),{timeout:10000})
      await expect(tab.locator('.reader')).toBeVisible()
      await expect(tab.locator('.activity')).toHaveAttribute('data-state','idle')
      assert.equal(subscriptions().length,1)
      await hide(tab)
      await expect.poll(()=>subscriptions().length).toBe(0)
    }
    await expect.poll(()=>activitySubscriptions().length).toBe(0)
    const background = peer.thought('while readers hidden')
    const seventh = await context.newPage()
    await seventh.goto(link.origin+'/'+pi.address+'/stream[0]',{timeout:10000})
    await expect(seventh.locator('pre')).toContainText('artificial')
    await seventh.locator('.address a').last().click({timeout:10000})
    await checkAddress(seventh,pi.address)
    await seventh.locator('.profile').getByRole('link',{name:'stream'}).click({timeout:10000})
    await expect(seventh.locator('.reader')).toContainText('while readers hidden')
    const sharedIndex = subscriptions()[0].index
    for (const tab of tabs.slice(0,2)) {
      await hide(tab,false)
      await expect(tab.locator(`[data-line="${background}"]`)).toHaveText(/while readers hidden/)
    }
    await seventh.close()
    await hide(tabs[0])
    peer.thought('one visible reader')
    await expect(tabs[1].locator('.reader')).toContainText('one visible reader')
    assert.deepEqual(subscriptions().map(s=>s.index),[sharedIndex])
    await hide(tabs[1])
    await expect.poll(()=>subscriptions().length).toBe(0)
    await expect.poll(()=>activitySubscriptions().length).toBe(0)
    await Promise.all(tabs.map(tab=>tab.close()))
    await expect(cm).not.toContainText('while writer hidden')
    await hide(page,false)
    await expect(cm.locator(`[data-line="${missed}"]`)).toHaveText('while writer hidden')
    await expect(dot).toHaveAttribute('data-state','idle')
    assert.equal(activitySubscriptions().length,2)
    assert(await editorNode.evaluate(el=>el.isConnected))
    await expect(draft).toHaveText('unfinished draft')
    owner.thought('live after return')
    await expect(cm).toContainText('live after return')
    await expect(page.locator('.notice')).toHaveCount(0)
    assert.deepEqual(treeRequests,[])
    assert.deepEqual(errors,[])
    await page.close()
    await expect.poll(()=>activitySubscriptions().length).toBe(0)
  } catch (error) {
    if (page.isClosed()) throw error
    console.error((await page.locator('body').innerText()).slice(-700))
    await page.screenshot({path:join(tmpdir(),'rootnet-browser-failure.png')})
    throw error
  }
})
