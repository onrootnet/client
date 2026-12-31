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

test('browser writes, paginates, protects history and receives live messages through a real rootnet host', {timeout: 90000}, async t => {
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
  const settings = defaults(me.address)
  delete settings.messaging.aliases.memory // resolve this child through the session
  settings.pageSize = 24
  mkdirSync(join(dir,'.client'))
  writeFileSync(join(dir,'.client','settings.json'), JSON.stringify(settings))
  for (const edge of ['start','end']) {
    const event = pi.address + '/events/react/' + edge
    pi.act({function:'grant',args:{to:me.address,permission:'listen',target:event}})
    me.act({function:'listen',args:{ event }})
  }
  await setup.idle()
  for (let i=0;i<56;i++) me.thought('thought ' + i)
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
  assert.equal(link.pathname,'/'+me.address)
  const headers = {'x-rootnet-client':'1'}
  assert.equal((await fetch(link.origin+'/api/config')).status,403)
  assert.equal((await fetch(link.origin+'/api/config',{headers})).status,200)
  assert.equal((await fetch(link.origin+'/api/draft',{method:'PUT',headers:{...headers,origin:'https://example.org'}})).status,403)
  assert.equal((await fetch(link.origin+'/api/unknown',{headers})).status,404)
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH || (existsSync(chrome)?chrome:undefined),headless:true})
  const page = await browser.newPage({viewport:{width:1080,height:740}})
  const errors = []
  page.on('pageerror', error=>{errors.push(error.message);console.error(error.message)})
  page.on('console', msg=>{ if(msg.type()==='error') console.error(msg.text().slice(0,300)) })
  try {
    await page.goto(link.origin, {waitUntil:'domcontentloaded',timeout:40000})
    const cm=page.locator('.history .cm-content'), draft=page.locator('.writer .draft')
    const writer=page.locator('.writer .cm-content'), bubble=page.locator('.composer')
    const send=page.getByRole('button',{name:'send message'})
    async function aligned(current=page) {
      const bounds=el=>{const {left,right}=el.getBoundingClientRect();return [left,right]}
      const line=current.locator('.history .thought').last()
      await expect(line).toBeAttached()
      await expect.poll(()=>current.locator('.writer .draft').evaluate(bounds)).toEqual(await line.evaluate(bounds))
    }
    const toggle=page.getByRole('button',{name:'agent tree'})
    const bottom=()=>bubble.evaluate(el=>innerHeight-el.getBoundingClientRect().bottom)
    const box=page.locator('.history .cm-scroller')
    async function settledAtLatest() {
      await page.evaluate(()=>document.fonts.ready)
      // Wait out both the row animation and any composer transition.
      await page.waitForTimeout(600)
      const offset=await bottom()
      assert(Math.abs(offset-page.viewportSize().height*.33)<1, 'composer drift: bottom '+offset)
      assert(Math.abs(await box.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight))<2)
      assert.equal(await bubble.evaluate(el=>getComputedStyle(el).getPropertyValue('--travel')),'0px')
    }
    async function paste(text) {
      await page.evaluate(value=>{
        const data=new DataTransfer()
        data.setData('text/plain',value)
        document.activeElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
      },text)
    }
    await expect(cm).toBeVisible({timeout:20000})
    await expect(page.locator('.address')).toHaveText(me.address)
    assert.equal(new URL(page.url()).pathname, '/' + me.address)
    await expect(cm).toContainText('saved thought')
    await expect(cm.locator('.thought').filter({hasText:/^thought 3$/})).toHaveCount(0)
    await expect(toggle).toHaveAttribute('aria-expanded','false')
    await expect.poll(bottom).toBeCloseTo(740*.33,0)
    const savedThought=cm.locator('[data-line="'+savedIndex+'"]')
    await expect(bubble).toHaveAttribute('data-mode','empty')
    await expect(bubble.locator('button')).toHaveCount(0)
    await writer.focus()
    await page.keyboard.insertText(String.raw`mail@example.org \@π https://example.org/@π @π/stream[2] @@π @π/`)
    await expect(bubble).toHaveAttribute('data-mode','thought')
    await expect(bubble.locator('button')).toBeHidden()
    await expect(draft.locator('.recipient-tag')).toHaveCount(0)
    await expect(bubble).toHaveCSS('background-color','rgb(250, 250, 248)')
    await expect(draft).toHaveCSS('color','rgb(17, 17, 17)')
    await aligned()
    await page.keyboard.insertText(' @π @memory')
    await expect(send).toBeVisible()
    await expect(bubble).toHaveCSS('background-color','rgb(239, 246, 255)')
    await expect(draft).toHaveCSS('color','rgb(32, 81, 131)')
    for(let i=0;i<' @memory'.length;i++) await page.keyboard.press('Backspace')
    await expect(draft.locator('.recipient-tag')).toHaveCount(1)
    await expect(send).toBeVisible()
    await page.keyboard.press('Backspace')
    await expect(bubble).toHaveAttribute('data-mode','thought')
    await expect(bubble.locator('svg')).toHaveCount(0)
    await expect(bubble).toHaveCSS('background-color','rgb(250, 250, 248)')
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
    await paste('not inserted')
    await expect(draft).toHaveText('hello pasted')
    await expect.poll(()=>page.evaluate(()=>getSelection().toString())).toContain('saved thought')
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
    await page.keyboard.press('Meta+b')
    await expect(page.locator('.tree')).toHaveCSS('width','240px')
    const dot=page.locator('.agent-row').filter({hasText:'@π'}).locator('.activity')
    peer.observe('start')
    await expect(dot).toHaveAttribute('data-state','active')
    release.resolve()
    await expect(dot).toHaveAttribute('data-state','idle')
    peer.observe('simulate failure')
    await expect(dot).toHaveCSS('background-color','rgb(212, 60, 50)')
    await expect(dot).toHaveAttribute('title',pi.address+' failed — invalid json in model action')
    await expect(writer).toBeFocused()
    await page.keyboard.insertText('a draft')
    await expect(draft).toHaveText('a draft')
    await aligned()
    await expect.poll(()=>{ try{return JSON.parse(readFileSync(join(dir,'.client/drafts.json'))).draft}catch{return null} }).toBe('a draft')
    // Undo must not change a newly arrived row that shares the draft's prefix.
    const matching = owner.thought('a draft copy')
    const copy = cm.locator('[data-line="'+matching+'"]')
    await expect(copy).toHaveText('a draft copy')
    await page.keyboard.press('Meta+z')
    await expect(draft).toHaveText('')
    await expect(copy).toHaveText('a draft copy')
    await page.keyboard.press('Meta+Shift+z')
    await expect(draft).toHaveText('a draft')
    await expect(copy).toHaveText('a draft copy')
    const intervening = owner.stream.length
    for(let i=0;i<26;i++) owner.thought('intervening entry ' + i)
    await expect(cm).toContainText('intervening entry 25')
    await page.reload({waitUntil:'domcontentloaded'})
    await expect(draft).toHaveText('a draft')
    await expect(dot).toHaveAttribute('data-state','failed')
    await expect(dot).toHaveAttribute('title',pi.address+' failed — invalid json in model action')
    assert.deepEqual(failures,['invalid json in model action'])
    peer.observe('new reaction')
    await expect(dot).toHaveAttribute('data-state','idle')
    await toggle.click()
    await expect(page.locator('.inbox')).toHaveCount(0)
    peer.act({function:'message',args:{to:me.address,message:['a longer reply', '', 'try `⌘B` to open the tree.', '', '```js','const paper = 1','```'].join('\n')},reactToResult:false})
    await expect(cm.locator('.message-text').last()).toContainText('const paper')
    await settledAtLatest()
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
    for (const pseudo of ['::before','::after']) {
      const stamp = await incoming.evaluate((el,pseudo)=>{
        const style=getComputedStyle(el,pseudo)
        return [style.fontSize,style.color,style.fontFamily]
      },pseudo)
      assert.deepEqual(stamp.slice(0,2),['13px','rgba(17, 17, 17, 0.2)'])
      assert.match(stamp[2],/Geist Mono/)
    }
    await page.mouse.move(0,0)
    await expect(incoming).toHaveCSS('padding-bottom',await cm.locator('.thought').last().evaluate(el=>getComputedStyle(el).paddingBottom))
    await expect(page.locator('.inbox')).toHaveCount(0)
    await expect(draft).toHaveText('a draft')
    await aligned()
    const beforeCommit=await draft.boundingBox()
    await page.keyboard.press('Enter')
    await expect(cm.locator('.thought').filter({hasText:'a draft'})).toHaveCount(1)
    await expect(cm.locator('.thought').last()).toHaveText('a draft')
    await settledAtLatest()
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
    await expect(cm.locator('.bubble-block.user,.sent')).toHaveCount(0)
    await expect(cm.locator('.thought').filter({hasText:'ask @π hello'})).toHaveCount(1)
    const latestMessage = agent => agent.resolve([[0,null]]).findLast(row => row.metadata.function === 'message' && row.metadata.to)
    const received = latestMessage(peer)
    assert.equal(received.content,'ask @π hello')
    assert.equal(received.metadata.to,pi.address)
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
    const height = await box.evaluate(el=>el.scrollHeight)
    peer.act({function:'message',args:{to:me.address,message:'@koopuluri/@π\n\nwhile reading'}})
    await expect.poll(()=>box.evaluate(el=>el.scrollHeight)).toBeGreaterThan(height)
    await expect.poll(displacement).toBeLessThan(1)
    await expect.poll(bottom).toBeCloseTo(16,0)
    await expect(draft).toBeInViewport()
    await box.evaluate(el=>{el.scrollTop=el.scrollHeight})
    await expect.poll(bottom).toBeCloseTo(740*.33,0)
    const relay = cm.locator('.bubble-block.assistant').filter({hasText:'while reading'})
    await expect(relay.locator('.message-text p')).toHaveText(['@π: @π', 'while reading'])
    await expect(relay.locator('.message-author')).toHaveText('@π')
    await expect(relay.locator('a.recipient-tag')).toHaveAttribute('href','/'+pi.address)
    await box.evaluate(el=>{el.scrollTop=250})
    await expect.poll(bottom).toBeCloseTo(16,0)
    await draft.click()
    await page.keyboard.press('Shift+U')
    await expect(draft).toHaveText('U')
    await expect.poll(bottom).toBeCloseTo(16,0)
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText('@koopuluri/stream[0]')
    await page.keyboard.press('Enter')
    await cm.locator('a.line-link').last().click()
    await expect(page.locator('dialog')).toBeVisible()
    await expect(page.locator('dialog')).toContainText('natural')
    await page.keyboard.press('Escape')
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
    await expect(draft).toHaveText('')
    const sharedLine=cm.locator('.thought').filter({hasText:'ask @memory later @missing @π @π'})
    await expect(sharedLine).toHaveCount(1)
    await expect(sharedLine.locator('[data-receipt="delivered"]')).toHaveCount(3)
    await expect(cm.locator('.action-block')).toHaveCount(0)
    const recorded=()=>Array.from({length:owner.stream.length-start},(_,i)=>owner.stream.read(start+i))
    const actions=()=>recorded().filter(e=>e.type==='action' && e.content.function==='message')
    assert.deepEqual(recorded().filter(e=>e.type==='thought').map(e=>e.content),[shared])
    assert.deepEqual(actions().map(e=>e.content.args.to),[memory.address,'@missing',pi.address])
    assert(actions().every(e=>e.content.args.message===shared))
    assert.equal(latestMessage(second).content,shared)
    assert.equal(latestMessage(peer).content,shared)
    await expect(page.locator('.notice')).toHaveCount(0)
    await page.reload({waitUntil:'domcontentloaded'})
    await expect(draft).toBeInViewport()
    await expect(cm.locator('.action-block')).toHaveCount(0)
    await expect(sharedLine).toHaveCount(1)
    await expect(cm.locator('[data-receipt="failed"]')).toHaveCount(1)
    // Saved thoughts remain selectable, but typing cannot replace or resend one.
    await sharedLine.click({position:{x:8,y:8}})
    await expect(draft).toBeInViewport()
    await page.keyboard.press('Meta+a')
    await page.keyboard.type('replacement @ - @memory')
    await expect(sharedLine).toHaveCount(1)
    await page.keyboard.press('Enter')
    assert.equal(owner.stream.read(start).content,shared)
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
    await expect(cm.locator('.thought').filter({hasText:'checking @π and @memory'})).toHaveCount(1)
    assert.deepEqual(actions().slice(3).map(e=>e.content.args.to),[pi.address,memory.address])
    await page.unroute('**/api/action')
    await page.getByRole('button',{name:'dismiss'}).click()
    // Refer past a page boundary, including the visible error and multi-line
    // reply, skipping receipts, activity and history reads.
    await draft.click()
    await page.keyboard.type('see ^3')
    const preview = draft.locator('.range-preview')
    const range = (first,last) => '@koopuluri/stream[' + first + '-' + last + ']'
    await expect(draft).toHaveText('see ^3')
    await expect(preview).toHaveAttribute('title',range(start,owner.stream.length))
    const beforeReaction = owner.stream.length
    peer.observe('hidden activity while typing')
    await expect.poll(()=>owner.stream.length).toBeGreaterThanOrEqual(beforeReaction+2)
    await expect(preview).toHaveAttribute('title',range(start,owner.stream.length))
    await page.keyboard.type('0')
    await expect.poll(async ()=>(await preview.getAttribute('title'))===range(intervening+5,owner.stream.length)).toBe(true)
    await page.keyboard.press('Backspace')
    await expect(draft).toHaveText('see ^3')
    await page.keyboard.type('0 @π')
    await expect(draft).toHaveText('see ^30 @π')
    const index = owner.stream.length
    await page.keyboard.press('Enter')
    const expanded = 'see ^30 ('+range(intervening+5,index)+') @π'
    await expect.poll(()=>latestMessage(peer).content).toBe(expanded)
    assert.equal(owner.stream.read(index).content,expanded)
    const saved = cm.locator('[data-line="'+index+'"]')
    await expect(saved).toHaveText('see ^30 @π')
    await expect(saved.locator('a.line-link')).toHaveAttribute('title',range(intervening+5,index))
    await expect(saved.locator('a.line-link')).toHaveAttribute('href',range(intervening+5,index))
    // Another entry may arrive between preview and the actual append.
    const guarded = '**/api/thought?expectedIndex=*'
    await page.route(guarded,async route=>{
      owner.thought('arrived during send')
      await route.continue()
    },{times:1})
    await page.keyboard.insertText('@π ^')
    await expect(preview).toHaveText('^')
    await expect(preview).toHaveAttribute('title',range(index,owner.stream.length))
    await page.keyboard.press('Enter')
    await expect.poll(()=>latestMessage(peer).content).toMatch(/^@π \^ \(@koopuluri\/stream\[/)
    const arrival = start + recorded().findIndex(e=>e.content==='arrived during send')
    const corrected = '@π ^ ('+range(arrival,arrival+1)+')'
    assert.equal(latestMessage(peer).content,corrected)
    assert.equal(owner.stream.read(arrival+1).content,corrected)
    assert.equal(recorded().filter(e=>e.type==='thought' && e.content.startsWith('@π ^')).length,1)
    assert.equal(actions().filter(e=>e.content.args.message===corrected).length,1)
    assert(!recorded().some(e=>e.content?.function==='editExperience'))
    const bare = cm.locator('[data-line="'+(arrival+1)+'"]')
    await expect(bare).toHaveText('@π ^')
    await expect(bare.locator('a.line-link')).toHaveAttribute('title',range(arrival,arrival+1))
    peer.act({function:'message',args:{to:me.address,message:'reply ^ ('+range(arrival,arrival+1)+')'},reactToResult:false})
    const reply = cm.locator('.bubble-block.assistant').filter({hasText:'reply ^'})
    await expect(reply.locator('.message-text')).toHaveText('@π: reply ^')
    await expect(reply.locator('.message-text a:not(.message-author)')).toHaveAttribute('title',range(arrival,arrival+1))
    const lookup = page.waitForRequest(req=>new URL(req.url()).searchParams.get('target')===range(arrival,arrival+1),{timeout:5000})
    await bare.locator('a.line-link').click()
    await lookup
    await expect.poll(()=>page.evaluate(()=>window.getSelection()?.toString())).toContain('arrived during send')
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
    const images = cm.locator('.asset-block img')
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
    // Browse with a page-scoped listener, without recording looks.
    await page.getByRole('button',{name:'dismiss'}).click()
    const remembered = peer.thought('a remembered experience')
    for (let i=0;i<25;i++) peer.thought('background ' + i)
    peer.act({function:'updateAttention',args:[[peer.stream.length,null]]})
    peer.act({function:'look',args:{target:pi.address+'/stream['+remembered+']'},reactToResult:false})
    const unchanged = peer.stream.length
    const event = pi.address + '/events/experience/end'
    const subscriptions = () => owner.subscriptions.filter(s=>s.event===event)
    await page.keyboard.insertText(' @π')
    const tag = draft.locator('.recipient-tag')
    await expect(tag).toHaveAttribute('href','/'+pi.address)
    await tag.click()
    await expect(page.locator('.address')).toHaveText(pi.address,{timeout:15000})
    const home = page.locator('.address').getByRole('link',{name:me.address,exact:true})
    await expect(home).toHaveAttribute('href','/'+me.address)
    assert.equal(decodeURI(new URL(page.url()).pathname),'/'+pi.address)
    await expect(page.locator('.pane .editor-host .cm-editor')).toHaveCount(2)
    await expect(page.locator('[contenteditable=true], .draft')).toHaveCount(0)
    const left = page.locator('.pane.stream'), top = page.locator('.pane.attention')
    const resultLink = left.locator('.detail[data-line="' + (unchanged - 1) + '"] .line-link')
    await expect(resultLink).toHaveAttribute('href', pi.address+'/stream['+remembered+']')
    await resultLink.click()
    await expect(page.locator('dialog.reference[open]')).toContainText('a remembered experience')
    await page.getByRole('button',{name:'close reference'}).click()
    await expect(top.locator('.resolved')).toContainText('a remembered experience')
    await expect(left).toContainText('background 24')
    await expect(left).not.toContainText('background 0')
    for (const pane of [left,top]) {
      const area = await pane.boundingBox(), bar = await pane.locator('.pane-bar').boundingBox()
      await expect(pane.locator('h2')).toHaveCSS('font-size','15px')
      await expect(pane.locator('h2')).toHaveCSS('font-weight','440')
      await expect(pane.locator('h2')).toHaveCSS('color','rgb(17, 17, 17)')
      // Chrome can round 1.5% alpha to 4/255.
      await expect(pane.locator('.pane-bar')).toHaveCSS('background-color',/^rgba\(17, 17, 17, 0\.01[56]\)$/)
      await expect(pane.locator('h2')).toHaveCSS('text-align','center')
      await expect(pane.locator('.pane-bar')).toHaveCSS('border-bottom-color','rgba(0, 0, 0, 0.05)')
      assert.equal(bar.x,area.x)
      assert.equal(bar.y,area.y)
      assert.equal(bar.width,await pane.evaluate(el=>el.clientWidth))
      assert.equal((await pane.locator('.cm-scroller').boundingBox()).y,bar.y+bar.height)
    }
    // Ordinary rows and inline JSON stay in place when clicked.
    for (const row of [top.locator('.resolved').first(), left.locator('.action-block').last()]) {
      await row.click()
      await expect(page.locator('dialog[open]')).toHaveCount(0)
    }
    await expect(left.locator('.action-block').last()).toBeInViewport()
    await left.locator('.cm-scroller').evaluate(el=>{el.scrollTop=0})
    await expect(left).toContainText('background 0')
    assert.equal(peer.stream.length,unchanged)
    assert.equal(subscriptions().length,1)
    const sub = subscriptions()[0].index
    const visited = () => Array.from({length:owner.stream.length-sub},(_,i)=>owner.stream.read(sub+i))
    const assertNoLooks = () => assert(!owner.resolve([[0,null]]).some(e=>e.type==='action' && e.content.function==='look'))
    assertNoLooks()
    await left.locator('.cm-scroller').evaluate(el=>{el.scrollTop=el.scrollHeight})
    owner.act({function:'message',args:{to:pi.address,message:'hello **there** @π'},reactToResult:false})
    for (const pane of [left,top]) {
      await expect(pane.locator('.bubble-block .message-author').last()).toHaveText(me.address)
      await expect(pane.locator('.bubble-block .message-author').last()).toHaveAttribute('href','/'+me.address)
      await expect(pane.locator('.bubble-block .message-text strong').last()).toHaveText('there')
      await expect(pane.locator('.bubble-block .recipient-tag').last()).toHaveAttribute('href','/'+pi.address)
    }
    const block = left.locator('.action-json').last()
    await expect(block).toHaveCSS('font-size','13px')
    await expect(block).toHaveCSS('font-family',/Geist Mono/)
    await expect(block.locator('.json-key').first()).toHaveText('"function"')
    assert.deepEqual(JSON.parse(await block.textContent()),{function:'react',args:{}})
    await expect(top.locator('.message-author').last()).toHaveCSS('font-size','15px')
    await expect(top.locator('.bubble-block .block-frame').last()).toHaveCSS('padding','16px')
    peer.thought('new thought')
    await expect(left).toContainText('new thought')
    await expect(top).toContainText('new thought')
    assertNoLooks()
    // A preview appears before commit, survives a second tab opening, and
    // advances neither the agent stream nor the viewer's look history.
    peer.observe('stream test')
    await expect(left).toContainText('checking')
    const next = peer.stream.length
    await expect(top).not.toContainText('checking')
    more.resolve()
    await expect(left).toContainText('checking the logs')
    assertNoLooks()
    assert.equal(peer.stream.length, next)
    // Both tabs share one listener until the last tab leaves.
    const other = await browser.newPage()
    await other.goto(page.url())
    const otherStream = other.locator('.pane.stream')
    await expect(otherStream).toContainText('checking the logs')
    commit.resolve()
    await expect(top).toContainText('checking the logs')
    for (const pane of [left, otherStream]) {
      await expect(pane.locator('.thought').filter({hasText:'checking the logs'})).toHaveCount(1)
    }
    assert.equal(peer.stream.length, next + 2)
    assert.equal(peer.stream.read(next).type, 'thought')
    assert.equal(peer.stream.read(next).content, 'checking the logs')
    assert.equal(subscriptions().length,1)
    const execute = `async (self, input) => {
  return '<img src=x>' + input
}`
    const definition = {id:'demo',description:'demo',input:{},output:{},execute}
    for (const fn of ['createTool','updateTool']) {
      const index = peer.act({function:fn,args:definition})
      const view = left.locator(`[data-line="${index}"] .tool-definition`)
      await expect(view).toBeVisible()
      assert.equal(await view.locator(':scope > pre code').textContent(),execute)
      await expect(view.locator('.tok-keyword').first()).toBeVisible()
      await expect(view.locator('img')).toHaveCount(0)
      await view.locator('summary').click()
      await expect(view.locator('details pre')).toBeVisible()
      assert.deepEqual(JSON.parse(await view.locator('details pre').textContent()),peer.stream.read(index).content)
    }
    await top.locator('.cm-scroller').evaluate(el=>{el.scrollTop=0})
    await top.getByRole('link',{name:'from '+me.address}).click()
    await expect(cm).toBeVisible()
    peer.thought('still listening')
    await expect(other.locator('.pane.stream')).toContainText('still listening')
    await expect(cm.locator('.detail').filter({hasText:/^index [0-9]+$/})).toHaveCount(0)
    assert.equal(subscriptions()[0].index,sub)
    await other.close()
    await expect.poll(()=>subscriptions().length).toBe(0)
    assert(visited().some(e=>e.content?.function==='unlisten' && e.content.args.index===sub))
    assert.equal(owner.subscriptions.length,2)
    await expect(draft).toContainText('continuing @π')
    await expect(send).toBeVisible()
    const manual = owner.act({function:'listen',args:{event}})
    await page.goto(link.origin+'/'+pi.address)
    await expect(left).toBeVisible()
    await page.reload()
    await expect(left).toBeVisible()
    await home.click()
    await expect(page.locator('.address')).toHaveText(me.address)
    await expect(cm).toBeVisible()
    assert.equal(subscriptions()[0].index,manual)
    owner.act({function:'unlisten',args:{index:manual}})
    assertNoLooks()
    // Mixed short thoughts and tall replies exercise both virtualization
    // and history loads. A page of hidden looks must not open a blank editor.
    for (let i=0;i<30;i++) {
      owner.thought('note '+i)
      peer.act({function:'message',args:{to:me.address,message:'reply '+i+'\n\n'+
        'wrapped message text '.repeat(i%6===0 ? 420 : 32)},reactToResult:false})
    }
    for (let i=0;i<settings.pageSize/2;i++) {
      owner.act({function:'look',args:{target:me.address+'/stream[0]'},reactToResult:false})
    }
    await page.reload()
    await expect(cm).toContainText('reply 29')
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
    await expect(cm).not.toContainText('reply 29')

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
    await expect(fences.first()).toHaveCSS('background-color','rgb(233, 232, 232)')
    await expect(savedReply.locator('p code')).toHaveCSS('background-color','rgb(230, 229, 229)')
    // Enable an actual nested inbox only for this part of the fixture.
    const mailbox = host.agents.find(a=>a.address===inboxAddress)
    owner.act({function:'listen',args:{event:inboxConfig.event}})
    const ready = count => mailbox.act({function:'emit',args:{event:'ready',payload:{count}}})
    writeFileSync(join(dir,'.client','settings.json'),JSON.stringify({...settings,inbox:inboxConfig}))
    ready(3)
    await page.reload()
    const badge=page.locator('.inbox')
    await expect(badge).toHaveText('3')
    await toggle.click()
    await expect(page.locator('.scrim')).toBeVisible()
    await page.getByRole('button',{name:'children of @memory'}).click()
    await expect(page.locator('.agent-row .inbox')).toHaveText('3')
    const mailboxLink=page.locator('.tree').getByRole('link',{name:'@inbox'})
    await expect(mailboxLink).toHaveAttribute('href','/'+inboxAddress)
    await badge.click()
    await expect(badge).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('.tree')).toHaveCount(0)
    ready(2)
    await expect(badge).toHaveText('2')
    await draft.click()
    await page.keyboard.press('Shift+P')
    await expect(badge).toHaveText('2')
    await page.keyboard.press('Meta+Shift+P')
    await expect(badge).toHaveCount(0)
    const calls=owner.resolve([[0,null]]).filter(e=>e.type==='action' && e.content.function==='call' && e.content.args.tool===inboxConfig.tool)
    assert.equal(calls.length,2)
    await toggle.click()
    await mailboxLink.click()
    await expect(page.locator('.address')).toHaveText(inboxAddress)
    await expect(page.locator('.tree .agent-row')).toHaveCount(1)
    await expect(page.locator('.tree .agent-row[aria-current]')).toHaveText('@inbox')
    await page.locator('.address').getByRole('link',{name:me.address,exact:true}).click()
    await expect(draft).toBeVisible()
    await expect(badge).toHaveCount(0)
    await toggle.click()
    // A failed save must survive navigation even with tree polling unavailable.
    await page.emulateMedia({reducedMotion:'reduce'})
    await expect(bubble).toHaveCSS('transition-duration','0s')
    await page.route('**/api/tree',route=>route.fulfill({status:503,json:{error:'unavailable'}}))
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
    await expect.poll(()=>writingBox.evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollTop>0)).toBe(true)
    await settledAtLatest()
    await page.keyboard.press('Meta+a')
    await page.keyboard.insertText('first line')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.insertText('last line')
    await page.keyboard.press('Enter')
    await expect(cm.locator('.thought').last()).toHaveText('first line last line')
    await aligned()
    await expect(writer).toBeFocused()
    await expect(draft).toHaveText('')
    await settledAtLatest()
    await expect.poll(diskDraft).toBe('')
    await expect.poll(tabDraft).toBe(null)
    // Simulate the redundant copy left by a successful pagehide keepalive.
    await page.evaluate(key=>sessionStorage.setItem(key,''),'draft:'+me.address)
    await page.reload()
    await expect(writer).toBeVisible()
    assert.equal(await tabDraft(),null)
    await expect(page.locator('.notice')).toHaveCount(0)
    await page.unroute('**/api/tree')
    const touch=await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:390,height:844}})
    touch.on('pageerror',error=>errors.push(error.message))
    await touch.goto(link.origin)
    const touchDraft=touch.locator('.writer .draft')
    await touchDraft.tap()
    await touch.keyboard.insertText('a private touch note')
    await aligned(touch)
    await expect(touch.locator('.composer svg')).toHaveCount(0)
    await touch.getByRole('button',{name:'save thought'}).tap()
    await expect(touch.locator('.history .thought').last()).toHaveText('a private touch note')
    await expect(touchDraft).toHaveText('')
    await touch.keyboard.insertText('touch message @memory')
    await touch.getByRole('button',{name:'send message'}).tap()
    await expect.poll(()=>latestMessage(second)?.content).toBe('touch message @memory')
    await expect(touchDraft).toHaveText('')
    await touch.close()
    assert.deepEqual(errors,[])
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-700))
    await page.screenshot({path:join(tmpdir(),'rootnet-browser-failure.png')})
    throw error
  }
})
