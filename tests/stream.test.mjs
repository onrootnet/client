import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { connect, defaults } from '../server.mjs'
import { draftRanges, expandRanges, lineAddress, parseReference, plain, project, shortAddress, submission, tags } from '../lib/stream.ts'

const owner = '@koopuluri'
const settings = defaults(owner)
const action = (index, fn, args) => ({ index, type: 'action', content: { function: fn, args }, metadata: {} })
const observation = (index, fn, source, content) => ({ index, type: 'observation', content, metadata: { function: fn, source } })
const render = entries => project(entries, owner, settings)

test('tags anywhere address the full thought once per distinct agent', () => {
  const text = 'i wonder what @π thinks, @memory? @koopuluri/@π and @π.\n(@other/@sub-agent)'
  assert.deepEqual(submission(text,settings), {
    thought:text, recipients:['@koopuluri/@π','@koopuluri/@memory','@other/@sub-agent']
  })
  for (const tag of tags(text,settings)) assert.equal(text.slice(tag.start,tag.end),tag.label)
  assert.deepEqual(submission('ask @ about @memory',settings), {
    thought:'ask @π about @memory',recipients:['@koopuluri/@π','@koopuluri/@memory']
  })
  assert.deepEqual(submission('ask @\u00a0- hello',settings), {
    thought:'ask @π\u00a0- hello',recipients:['@koopuluri/@π']
  })
  assert.deepEqual(submission('@ hello',{...settings,messaging:{default:'@other/@bot',aliases:{}}}), {
    thought:'@other/@bot hello', recipients:['@other/@bot']
  })
  assert.throws(()=>submission(' ',settings))
})

test('ordinary text, emails, links, escaped tags and stream references stay private', () => {
  for (const text of ['hello','/hello','//literal','π','hi@example.com','https://example.org/?u=@π',
    '@koopuluri/@π/stream[1-2]', '@π/tools/test', '@π/@', 'a/@π', '@@π', '\\@memory', '@π.com']) {
    assert.deepEqual(submission(text,settings), {thought:text,recipients:[]})
  }
})

test('delivery actions remain visible and mark their thought through historical edits and interleaved observations', () => {
  const text = 'ask @π and @memory'
  const thought = {index:1,type:'thought',content:text,metadata:{}}
  const send = (i,name)=>action(i,'message',{to:owner+'/@'+name,message:text})
  const failure = observation(6,'message',lineAddress(owner,5),{error:'permission denied'})
  failure.metadata.failed=true
  const rows = [thought,send(2,'π'),observation(3,'message',lineAddress(owner,2),'delivered'),
    observation(4,'message','@other/stream[2]','answer'),send(5,'memory'),failure]
  const {lines} = render(rows)
  assert.deepEqual(lines.map(x=>x.kind),['thought','action','detail','received','action','error'])
  assert.deepEqual(lines[0].deliveries,{'@koopuluri/@π':'delivered','@koopuluri/@memory':'failed'})
  assert.equal(lines[5].text,'@koopuluri/@memory — permission denied')
  thought.content='new text'
  rows.push(action(7,'editExperience',{index:1,content:thought.content}))
  assert.deepEqual(render(rows).lines[0].deliveries,lines[0].deliveries)
  assert.deepEqual(render(rows).lines.filter(x=>x.kind!=='action').map(x=>x.text),['new text','delivered','answer',lines[5].text])
  assert.deepEqual(render(rows).lines.filter(x=>x.kind==='action').map(x=>JSON.parse(plain(x.text))),
    rows.filter(x=>x.type==='action').map(x=>x.content))
  assert.equal(render(rows.slice(1)).lines.filter(x=>x.kind==='action').length,3)
})

test('receipts use the original action address and incoming messages always remain visible', () => {
  const outgoing = action(10,'message',{to:'@π',message:'hello'})
  const received = observation(20,'message','@π/stream[3]','delivered')
  const receipt = observation(21,'message',lineAddress(owner,10),'delivered')
  const {lines} = render([outgoing,received,receipt])
  assert.deepEqual(lines.map(line=>[line.id,line.kind,line.deliveries?.['@π']]),[[10,'action','delivered'],[20,'received',undefined],[21,'detail',undefined]])
  assert.equal(lines[1].author, '@π')
  const self = observation(22,'message',lineAddress(owner,10),'delivered')
  self.metadata.to = owner
  assert.equal(render([self]).lines[0].kind, 'received')
  const failure = observation(12,'message',lineAddress(owner,10),{ error:'permission denied' })
  failure.metadata.failed=true
  const failed = render([outgoing,failure]).lines
  assert.equal(failed[0].deliveries['@π'],'failed')
  assert.equal(failed[1].text,'@π — permission denied')
})

test('receipts show only recorded destinations and ordered redirects, relative to the viewer', () => {
  const viewer = '@someone', local = { ...settings, viewer }
  const source = lineAddress(owner, 10)
  const receipt = observation(12,'message',source,'delivered')
  const line = () => project([receipt],owner,local).lines[0]
  assert.equal(line().receiptSource,10)
  assert.equal(line().text,'delivered')
  receipt.metadata.deliveredTo = viewer + '/@π'
  assert.equal(line().text,'delivered to @π')
  receipt.metadata.deliveredTo += '/@inbox'
  receipt.metadata.via = ['@other/@relay',viewer + '/@π']
  assert.equal(line().text,'delivered to @π/@inbox via @other/@relay, @π')
  receipt.metadata.to = owner
  assert.equal(line().kind,'received')
  assert.equal(line().receiptSource,undefined)
  assert.equal(line().text,'delivered')
  const unrelated = observation(13,'call',source,'delivered')
  assert.equal(render([unrelated]).lines[0].receiptSource,undefined)
})

test('tool deliveries identify the sender and inbox event independently of the invoking call', () => {
  const source = lineAddress(owner, 1)
  const message = observation(2,'message',source,'delivered')
  message.metadata.from = '@other/@sender'
  message.metadata.to = owner
  const ready = observation(3,'emit',source,{count:3})
  ready.metadata.event = '@other/@sender/events/ready'
  const inbox = {event:ready.metadata.event,tool:'@other/@sender/tools/deliver'}
  const {lines,count} = project([message,ready],owner,{...settings,inbox})
  assert.deepEqual(lines.map(line=>[line.kind,line.author]),[['received','@other/@sender'],['detail',undefined]])
  assert.equal(count,3)
})

test('pending inbox deliveries survive reordered results', () => {
  const settings = { ...defaults(owner), inbox: {event:owner+'/@inbox/events/ready',tool:owner+'/@inbox/tools/deliver'} }
  const render = entries => project(entries, owner, settings)
  const ready = index => observation(index,'emit',settings.inbox.event,{count:2})
  const call = action(7,'call',{tool:settings.inbox.tool})
  const done = observation(9,'call',lineAddress(owner,7),true)
  const start = observation(1,'emit','@koopuluri/@π/events/react/start',null)
  const end = observation(10,'emit','@koopuluri/@π/events/react/end',null)
  assert.equal(render([start,ready(2),call]).count,2)
  assert.equal(render([start,ready(2),call,done]).count,0)
  const state = render([start,ready(2),call,ready(8),done,end])
  assert.deepEqual(state.lines.map(line=>line.id), [1,2,7,8,9,10])
  assert.deepEqual({...state,lines:[]},{lines:[],count:2})
  assert.equal(project([ready(2)],owner,settings,7).count,0)
})

test('historical reaction events remain ordinary stream rows, not activity state', () => {
  const event = settings.messaging.default + '/events/react/'
  const start = observation(1,'emit',event+'start',null)
  const failure = observation(2,'emit',event+'end',{failed:true,error:'model offline'})
  const state = project([start,failure],owner,{...settings,viewer:owner})
  assert.deepEqual(state.lines.map(line=>[line.kind,line.text]),[
    ['detail',event+'start · null'],
    ['detail',event+'end · failed true · error model offline']
  ])
  assert.deepEqual({...state,lines:[]},{lines:[],count:0})
})

test('references preserve gaps, creation and unicode addresses', () => {
  assert.equal(lineAddress(owner,0),'@koopuluri/stream[0]')
  assert.deepEqual(parseReference('@π/@inbox/stream[1-35]'), { address:'@π/@inbox', first:1,last:35 })
  assert.equal(parseReference('@π/stream[35-1]'),undefined)
  assert.equal(parseReference('https://example.com'),undefined)
})

test('relative references subtract from the current index and stop at creation', () => {
  const expand = text => expandRanges(text, draftRanges(text,owner,13))
  const text = expand('@π ^2, ^1 and ^0')
  assert.equal(text,'@π ^2 (@koopuluri/stream[11-13]), ^1 (@koopuluri/stream[12-13]) and ^0 (@koopuluri/stream[13])')
  assert.equal(expand(text),text)
  assert.equal(expand('^'),'^ (@koopuluri/stream[12-13])')
  assert.equal(expand(expand('^ and ^2')),expand('^ and ^2'))
  assert.equal(expand('see ^?'),'see ^ (@koopuluri/stream[12-13])?')
  assert.deepEqual(submission(text,settings).recipients,[settings.messaging.default])
  assert.equal(expand('^20'),'^20 (@koopuluri/stream[0-13])')
  assert.equal(draftRanges('^',owner,0)[0].target,'@koopuluri/stream[0]')
  assert.equal(draftRanges('^20',owner,1000)[0].target,'@koopuluri/stream[980-1000]')
  for (const literal of ['2^3', 'x^20', '\\^20', '\\^', '^^', '^abc', '^2abc', 'https://site.org/^3']) {
    assert.equal(expand(literal),literal)
  }
})

test('a missing or stale runtime fails before writing local state', async t => {
  const dir=mkdtempSync(join(tmpdir(),'rootnet-client-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  await assert.rejects(connect(dir),/start rootnet/)
  writeFileSync(join(dir,'.rootnet.json'),JSON.stringify({pid:2147483647,port:4000,address:owner,token:'a'.repeat(43)}))
  await assert.rejects(connect(dir),/stale/)
})

test('context uses stream lines and keeps receipts and references', async () => {
  const { agentLines } = await import('../lib/stream.ts')
  const text = 'ask @π'
  const rows = [
    {index:1,type:'thought',content:text,metadata:{}},
    action(2,'message',{to:settings.messaging.default,message:text}),
    observation(3,'message',lineAddress(owner,2),'delivered'),
    action(4,'look',{target:'@π/stream[1]'}),
    {...observation(5,'look',lineAddress(owner,4),{reference:'@π/stream[1]'}),
      resolved:[observation(1,'message','@other/stream[2]','hello')]}
  ]
  assert.deepEqual(agentLines(rows,owner,settings).map(l=>l.kind),['thought','action','detail','action','detail'])
  const context = agentLines(rows,owner,settings,true)
  assert.deepEqual(context.map(l=>l.kind),['thought','action','detail','action','detail','received'])
  assert.deepEqual(context.slice(0,5).map(l=>l.id),rows.map(row=>row.index))
  assert.equal(context.at(-1).resolved,true)

})

test('incoming messages prefer the source address and expand imported sender aliases', () => {
  const legacy = observation(3,'message',undefined,'hello')
  legacy.metadata.author = 'π'
  const current = observation(4,'message','@other/@agent/stream[6]','hi')
  current.metadata.author = 'π'
  const imported = observation(5,'message',undefined,'welcome')
  imported.metadata.author = 'original writer'
  assert.deepEqual(render([legacy,current,imported]).lines.map(line=>line.author),
    [owner+'/@π','@other/@agent','original writer'])
})

test('descendant names are relative to the viewer and preserve canonical routes', () => {
  const viewer = '@someone'
  const local = {...defaults(viewer),viewer,subagents:[viewer+'/@agent']}
  assert.equal(shortAddress('@someone/@agent/@child',viewer),'@agent/@child')
  assert.equal(shortAddress('@someone-else/@agent',viewer),'@someone-else/@agent')
  assert.equal(shortAddress(viewer,viewer),viewer)
  assert.deepEqual(submission('@agent/@child @someone/@agent/@child @π/@nested @else',local).recipients,
    ['@someone/@agent/@child','@someone/@π/@nested','@else'])
})

test('the writer shows sent messages as distinct rows with delivery status and errors', async () => {
  const { agentLines } = await import('../lib/stream.ts')
  const viewer = '@someone'
  const local = {...defaults(viewer), viewer}
  const message = 'ask @π'
  const failed = observation(6,'message',lineAddress(viewer,5),{error:'permission denied'})
  failed.metadata.failed = true
  const rows = [
    {index:1,type:'thought',content:message,metadata:{}},
    action(2,'message',{to:local.messaging.default,message}),
    observation(3,'message',lineAddress(viewer,2),'delivered'),
    action(4,'grant',{}),
    action(5,'message',{to:'@other',message:'hello'}),
    failed,
    action(7,'look',{target:'@other/stream[1]'})
  ]
  const { lines } = project(rows,viewer,local)
  assert.deepEqual(lines.map(line=>line.kind),['thought','sent','detail','action','sent','error','action'])
  assert.equal(lines[0].deliveries[local.messaging.default],'delivered')
  assert.equal(lines[1].recipient,local.messaging.default)
  assert.equal(lines[1].text,message)
  assert.equal(lines[1].deliveries[local.messaging.default],'delivered')
  assert.equal(lines[2].text,'delivered')
  assert.equal(lines[4].recipient,'@other')
  assert.equal(lines[4].text,'hello')
  assert.equal(lines[4].deliveries['@other'],'failed')
  assert.equal(lines[5].text,'@other — permission denied')
  assert.equal(agentLines(rows,viewer,local,true).filter(line=>line.kind==='action').length,4)
  assert.equal(agentLines(rows,viewer+'/@π',local).filter(line=>line.kind==='action').length,4)
})

test('look references are visible on agent pages regardless of ancestry', async () => {
  const { agentLines } = await import('../lib/stream.ts')
  const viewer = '@someone', local = { ...defaults(viewer), viewer }
  for (const address of [viewer, viewer + '/@π', '@other', '@other/@agent']) {
    const reference = lineAddress(address,314,325)
    const rows = [
      action(334,'look',{target:reference}),
      observation(335,'look',lineAddress(address,334),{reference})
    ]
    const lines = agentLines(rows,address,local)
    assert.deepEqual(lines.map(l=>[l.id,l.kind]),[[334,'action'],[335,'detail']])
    assert.equal(lines[1].text,reference)
  }
})

test('index-only notifications stay visible alongside messages and errors', async () => {
  const { agentLines } = await import('../lib/stream.ts')
  const viewer = '@someone', other = viewer + '/@agent'
  const local = { ...defaults(viewer), viewer }
  const event = other + '/events/experience/end'
  const ping = observation(1,'emit',event,{index:82})
  const error = observation(5,'emit',event,{index:83})
  error.metadata.failed = true
  const rows = [ping,
    observation(2,'message',lineAddress(other,82),'index 82'),
    observation(3,'call',lineAddress(viewer,1),{index:82}),
    observation(4,'emit',other+'/events/update',{index:82}),
    error,
    observation(6,'emit',event,{index:84,description:'something changed'})]
  const { lines } = project(rows,viewer,local)
  assert.deepEqual(lines.map(l=>[l.id,l.kind]),[[1,'detail'],[2,'received'],[3,'detail'],[4,'detail'],[5,'error'],[6,'detail']])
  assert.equal(agentLines([ping],other,local)[0].text,'index 82')
  assert.equal(agentLines([ping],viewer,local,true)[0].text,'index 82')
})

test('every action preserves its JSON, flags, escapes and nested arguments on a single logical line', () => {
  const rows = ['look','grant','editExperience','redactExperience','listen','call'].map((fn,i) =>
    action(i,fn,{index:9,target:'@someone/@π',text:'"hello"\n</code>\u2028',input:{list:[1,true,false,null]}}))
  rows[1].content.reactToResult = false
  rows[1].metadata.rejected = true
  const {lines} = render(rows)
  assert.equal(lines.length,rows.length)
  for (const [i,line] of lines.entries()) {
    assert.equal(line.kind,'action')
    assert(!line.text.includes('\n'))
    assert.deepEqual(JSON.parse(plain(line.text)),rows[i].content)
  }
})

test('creation, redactions and completed inbox events each occupy one line', () => {
  const inbox = {event:'@inbox/events/ready',tool:'@inbox/tools/get'}
  const rows = [observation(0,'create',undefined,{type:'natural'}),
    {...action(1,'message',{to:'@secret',message:'private'}),metadata:{redacted:true}},
    observation(2,'emit',inbox.event,{count:4})]
  const {lines,count} = project(rows,owner,{...settings,viewer:owner,inbox},3)
  assert.deepEqual(lines.map(l=>[l.id,l.text]),[[0,'type natural'],[1,'[redacted]'],[2,inbox.event+' · count 4']])
  assert.equal(count,0)
})
