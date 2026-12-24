import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { saveAsset, serveAsset } from '../assets.mjs'
import { assetName, assetThought } from '../lib/assets.mjs'
import { project } from '../lib/stream.ts'
import { defaults } from '../server.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stream-files-'))
  mkdirSync(join(dir, 'stream'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

test('only standalone local references become asset blocks', () => {
  for (const file of ['demo.PNG', 'one [two] (3) #4%.mov', 'text + π.pdf', 'file', '100%20.mp3']) {
    assert.equal(assetName(assetThought(file)),file)
  }
  for (const text of ['before ![a](assets/a.jpg)', '![a](https://example.org/a)', '[a](assets/..)',
    '[a](assets/%2e%2e%2fsecret)', '![a](assets/%zz)', '[a](assets/folder/file)']) {
    assert.equal(assetName(text),undefined)
  }
  const owner = '@koopuluri'
  const entry = {type:'observation', index:1, content:'old', metadata:{asset:{name:'old.png',path:'stream/assets/file.png'}}}
  assert.equal(project([entry],owner,defaults(owner)).lines[0].asset,'file.png')
  entry.metadata.redacted = true
  assert.equal(project([entry],owner,defaults(owner)).lines[0].asset,undefined)
})

test('a refused thought or interrupted transfer leaves no partial file and never overwrites a previous drop', async t => {
  const dir = fixture(t), path = join(dir,'stream/assets')
  const send = (file,ok) => saveAsset(dir,'notes.txt',Readable.from([file]),async content=>({ok,content}))
  const replies = await Promise.all([send('a',true),send('b',true)])
  assert.deepEqual(replies.map(r=>readFileSync(join(path,assetName(r.content)),'utf8')),['a','b'])
  const rejected = await send('c',false)
  assert(!existsSync(join(path,assetName(rejected.content))))
  const fail = Readable.from((async function*(){yield 'partial'; throw Error('cancelled')})())
  await assert.rejects(saveAsset(dir,'video.mp4',fail,assert.fail),/cancelled/)
  assert(!existsSync(join(path,'video.mp4')))
})

test('uploads and downloads stay in the stream asset directory', async t => {
  const dir = fixture(t), assets = join(dir,'stream/assets')
  for (const name of ['','..','../drafts.json','a/b','a\\b','a\nb']) {
    await assert.rejects(saveAsset(dir,name,null,assert.fail),/invalid filename/)
  }
  mkdirSync(assets)
  writeFileSync(join(dir,'private'),'private')
  symlinkSync(join(dir,'private'),join(assets,'link'))
  await assert.rejects(serveAsset(dir,'link',{},{}),/unavailable/)
  const result = await saveAsset(dir,'link',Readable.from(['file']),async content=>({content,ok:true}))
  assert.equal(assetName(result.content),'link (2)')
  assert.equal(readFileSync(join(dir,'private'),'utf8'),'private')
})
