import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { findImageFile } from '../src/model/vaultNames.ts'
import { readBoardFile } from '../src/model/boardFile.ts'
import type { InboxItem } from '../src/model/inbox.ts'
import { acceptRows, parseProposal } from '../src/model/proposals/index.ts'
import { apiRequest, makePng, startProposalServer, stubPreviewRenderer } from './proposals.testkit.ts'
import http from 'node:http'
import { once } from 'node:events'
import { mp4, webm } from './video.testkit.ts'
import { callTool } from './readingTools.ts'

it('keeps originals, picks up each file once, and makes a proposal without placing anything', async () => {
  const s = await startProposalServer()
  try {
    const dir = path.join(s.dir, 'stash')
    const board = path.join(s.dir, 'boards', s.boardFile)
    const before = fs.readFileSync(board, 'utf8')
    const parsed = readBoardFile(before)
    if (!parsed.ok) throw Error(parsed.detail)
    const picture = makePng(120, 60)
    fs.writeFileSync(path.join(dir, 'Sleeve.png'), picture)
    fs.writeFileSync(path.join(dir, 'Words.txt'), 'Look at **this**')
    fs.writeFileSync(path.join(dir, 'Partial.png'), 'incomplete')
    const list = async () => {
      const reply = await apiRequest(s, 'GET', '/api/stash')
      expect(reply.json?.warnings).toEqual([expect.stringContaining('Partial.png')])
      return reply.json?.items as InboxItem[]
    }
    const items = await list()
    expect(items).toHaveLength(2)
    const image = items.find(i => i.image)!
    expect(image).toMatchObject({ source: 'stash/Sleeve.png', image: { width: 120, height: 60 } })
    expect(fs.readFileSync(path.join(dir,'Sleeve.png'))).toEqual(picture)
    expect(await list()).toEqual(items)
    const tool = (name:string, args:object) => callTool(s.dir, name, args, {agent:'Studio'})
    expect((await tool('sort_stash', {id:image.id, group:'Type'})).isError).toBe(false)
    expect((await tool('list_stash', {})).text).toContain('Type')
    const proposed = await tool('propose_capture', { id:image.id, board:'Studio', frame:'Sleeves' })
    expect(proposed.isError, proposed.text).toBe(false)
    expect(fs.readFileSync(board,'utf8')).toBe(before)
    expect(await list()).toHaveLength(2)
    const pending = await s.vault.proposals(s.boardFile, 'pending')
    if (!pending.ok) throw Error(pending.error)
    const proposal = parseProposal(pending.proposals[0])
    expect(proposal).toMatchObject({ inbox:image.id, items:[{kind:'add-image',place:{in:'f-sleeves'}}] })
    const accepted = acceptRows(parsed.board, proposal!, [1], {textHeight:()=>40}, ()=>'fresh')
    expect(accepted.made).toEqual([{n:1,id:'inbox-' + image.id}])
    expect(acceptRows(accepted.board, proposal!, [1], {textHeight:()=>40}, ()=>'fresh').applied).toEqual([])
    const rejected = await s.vault.decideProposal(s.boardFile, proposal!.id, [{n:1,state:'rejected'}])
    expect(rejected.ok).toBe(true)
    expect(await list()).toEqual(expect.arrayContaining([expect.objectContaining({ id:image.id })]))
    const assets = path.join(s.dir, 'assets')
    expect(fs.readFileSync(path.join(assets, findImageFile(image.image!.asset, fs.readdirSync(assets))!))).toEqual(picture)
    fs.writeFileSync(path.join(dir,'Partial.png'),picture)
    const fixed = await apiRequest(s,'GET','/api/stash')
    expect(fixed.json?.items).toHaveLength(3)
    expect(fixed.json?.warnings).toEqual([])
  } finally { await s.close() }
})

it('retains link targets without a preview and refuses malformed captures without touching other files', async () => {
  const s = await startProposalServer()
  try {
    const post = (body:object) => apiRequest(s,'POST','/api/stash',body)
    const link = 'http://127.0.0.1/notes#type'
    const result = await post({action:'capture', url:link})
    expect(result.json?.item).toMatchObject({ text:link, url:link })
    const id = (result.json?.item as InboxItem).id
    const file = path.join(s.dir,'stash','.captures',id + '.json')
    const original = fs.readFileSync(file,'utf8')
    for (const input of [
      {action:'capture', image:{name:'x.png',base64:'eA=='}},
      {action:'capture', text:'  '}, {action:'capture',text:'a', url:link},
      {action:'capture', url:'file:///notes'}, {action:'sort',id:'../notes',group:'new'},
      {action:'sort',id,group:'one\ntwo'},
    ]) expect((await post(input)).json?.ok).toBe(false)
    expect(fs.readFileSync(file,'utf8')).toBe(original)
    fs.writeFileSync(file,'{')
    expect((await post({action:'sort',id,group:'new'})).json?.ok).toBe(false)
    expect(fs.readFileSync(file,'utf8')).toBe('{')
  } finally { await s.close() }
})

it('streams video to Stash, serves ranges and attaches only uploaded stills', async () => {
  const renderer = stubPreviewRenderer()
  const extract = vi.spyOn(renderer, 'extractVideo')
  const s = await startProposalServer({ previewRenderer: renderer, limits: { image: 32_768, save: 32_768, inboxVideo: mp4.length } })
  try {
    const assets = path.join(s.dir, 'assets')
    const original = fs.readdirSync(assets)
    const route = '/api/stash/video'
    const headers = { 'Content-Type': 'video/mp4', 'X-Yuriful-Name': encodeURIComponent('昼.mp4'), 'X-Yuriful-Agent': 'Camera' }
    const send = (body: Buffer) => apiRequest(s, 'POST', route, body, headers)
    expect((await send(webm)).status).toBe(400)
    expect((await send(Buffer.concat([mp4, Buffer.of(1)]))).status).toBe(413)
    expect(fs.readdirSync(assets)).toEqual(original)
    const result = await send(mp4)
    expect(result.status).toBe(200)
    const item = result.json!.item as InboxItem
    const { id } = item
    expect(id).toMatch(/^[a-f0-9]{32}$/)
    expect(item).toMatchObject({ source: 'Camera', video: { asset: id, type: 'video/mp4', name: '昼.mp4', size: mp4.length } })
    const url = route + '/' + id
    expect((await apiRequest(s, 'HEAD', url)).headers).toMatchObject({ 'content-length': String(mp4.length), 'accept-ranges': 'bytes' })
    expect(await apiRequest(s, 'GET', url, undefined, { Range: 'bytes=0-1' })).toMatchObject({
      status: 206, text: '\x00\x00', headers: { 'content-range': 'bytes 0-1/' + mp4.length },
    })
    expect((await apiRequest(s, 'GET', url, undefined, { Range: 'bytes=99999-' })).status).toBe(416)
    expect((await apiRequest(s, 'GET', route + '/bad')).status).toBe(404)
    const update = (patch = {}) => apiRequest(s, 'POST', '/api/stash', {
      action: 'video-meta', id, posterAsset: 'poster', keyframeAssets: ['frame1'], width: 640, height: 480, durationSec: 3.2, ...patch,
    })
    expect((await update()).status).toBe(400)
    for (const asset of ['poster', 'frame1']) {
      const head = JSON.stringify({ base: null, ids: [asset], type: 'image/png', name: 'Still.png' })
      const bytes = Buffer.concat([Buffer.from(head + '\n'), makePng(20, 20)])
      expect((await apiRequest(s, 'PUT', '/api/assets/' + asset + '?board=new', bytes)).status).toBe(200)
    }
    for (const patch of [{ width: 0 }, { posterAsset: id }, { keyframeAssets: [id] }, { keyframeAssets: Array(9).fill('frame1') }]) {
      expect((await update(patch)).status).toBe(400)
    }
    expect((await apiRequest(s, 'GET', '/api/stash')).json?.items).toEqual([item])
    expect((await update()).json?.item).toMatchObject({ video: { asset: id, posterAsset: 'poster', keyframeAssets: ['frame1'], durationSec: 3.2 } })
    expect((await callTool(s.dir, 'list_stash')).text).toContain('640 × 480')
    const placed = await callTool(s.dir, 'propose_capture', { id, board: s.boardFile })
    expect(extract).not.toHaveBeenCalled()
    expect(placed.isError, placed.text).toBe(false)
    expect(await s.vault.proposals(s.boardFile, 'pending')).toMatchObject({
      proposals: [{ inbox: id, items: [{ kind: 'add-video', asset: id, posterAsset: 'poster', keyframeAssets: ['frame1'], sourceWidth: 640 }] }],
    })
  } finally { await s.close() }
})

it('removes incomplete streams on abort and chunked overflow', async () => {
  const s = await startProposalServer({ limits: { image: 32_768, save: 32_768, inboxVideo: mp4.length } })
  try {
    const names = () => fs.readdirSync(path.join(s.dir, 'assets'))
    const original = names()
    for (const abort of [true, false]) {
      const req = http.request({
        hostname: '127.0.0.1', port: s.port, method: 'POST', path: '/api/stash/video',
        headers: { authorization: 'Bearer ' + s.vault.token, 'content-type': 'video/mp4' },
      })
      req.on('error', () => {})
      req.write(mp4.subarray(0, 2))
      req.write(mp4.subarray(2))
      await expect.poll(() => names().length).toBe(original.length + 1)
      if (abort) req.destroy()
      else {
        req.end('x')
        const [response] = await once(req, 'response')
        response.resume()
        expect(response.statusCode).toBe(413)
      }
      await expect.poll(names).toEqual(original)
    }
    expect((await apiRequest(s, 'GET', '/api/stash')).json?.items).toEqual([])
  } finally { await s.close() }
})

it('imports MP4 and WebM drops once per name and content and leaves the originals', async () => {
  const s = await startProposalServer()
  try {
    const file = (name: string) => path.join(s.dir, 'stash', name)
    fs.writeFileSync(file('one.mp4'), mp4)
    fs.writeFileSync(file('two.WEBM'), webm)
    fs.writeFileSync(file('wrong.webm'), mp4)
    const list = async () => {
      const reply = await apiRequest(s, 'GET', '/api/stash')
      expect(reply.json?.warnings).toEqual([expect.stringContaining('wrong.webm')])
      return reply.json?.items as InboxItem[]
    }
    const items = await list()
    expect(items.map(i => i.video?.type).sort()).toEqual(['video/mp4', 'video/webm'])
    expect(items.map(i => i.source).sort()).toEqual(['stash/one.mp4', 'stash/two.WEBM'])
    expect(await list()).toEqual(items)
    expect(fs.readFileSync(file('one.mp4'))).toEqual(mp4)
    fs.appendFileSync(file('one.mp4'), 'changed')
    expect(await list()).toHaveLength(3)
  } finally { await s.close() }
})

it('keeps already-saved Stash video stills when a late video-meta request arrives', async () => {
  const s = await startProposalServer()
  try {
    const res = await apiRequest(s, 'POST', '/api/stash/video', mp4, { 'Content-Type': 'video/mp4', 'X-Yuriful-Name': 'race.mp4' })
    expect(res.status).toBe(200)
    const id = (res.json!.item as InboxItem).id
    const putPng = async (assetId: string) => {
      const saved = await s.vault.putImage({ id: assetId, name: 'still.png', type: 'image/png', bytes: makePng(16, 9) }, { base: null, ids: [assetId] }, 'new')
      expect(saved.ok).toBe(true)
    }
    const firstPoster = '1'.repeat(32)
    const secondPoster = '2'.repeat(32)
    await putPng(firstPoster)
    await putPng(secondPoster)
    const first = await apiRequest(s, 'POST', '/api/stash', JSON.stringify({
      action: 'video-meta', id, posterAsset: firstPoster, keyframeAssets: [], width: 320, height: 180, durationSec: 1.2,
    }), { 'Content-Type': 'application/json' })
    expect(first.status).toBe(200)
    expect((first.json!.item as InboxItem).video?.posterAsset).toBe(firstPoster)

    // Late video-meta from another tab must NOT replace firstPoster!
    const late = await apiRequest(s, 'POST', '/api/stash', JSON.stringify({
      action: 'video-meta', id, posterAsset: secondPoster, keyframeAssets: [], width: 320, height: 180, durationSec: 1.2,
    }), { 'Content-Type': 'application/json' })
    expect(late.status).toBe(200)
    expect((late.json!.item as InboxItem).video?.posterAsset).toBe(firstPoster)
  } finally { await s.close() }
})
