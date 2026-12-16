import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { findImageFile } from '../src/model/vaultNames.ts'
import { readBoardFile } from '../src/model/boardFile.ts'
import type { InboxItem } from '../src/model/inbox.ts'
import { acceptRows, parseProposal } from '../src/model/proposals/index.ts'
import { apiRequest, makePng, startProposalServer } from './proposals.testkit.ts'
import { callTool } from './readingTools.ts'

it('keeps originals, picks up each file once, and makes a proposal without placing anything', async () => {
  const s = await startProposalServer()
  try {
    const dir = path.join(s.dir, 'inbox')
    const board = path.join(s.dir, 'boards', s.boardFile)
    const before = fs.readFileSync(board, 'utf8')
    const parsed = readBoardFile(before)
    if (!parsed.ok) throw Error(parsed.detail)
    const picture = makePng(120, 60)
    fs.writeFileSync(path.join(dir, 'Sleeve.png'), picture)
    fs.writeFileSync(path.join(dir, 'Words.txt'), 'Look at **this**')
    fs.writeFileSync(path.join(dir, 'Partial.png'), 'incomplete')
    const list = async () => {
      const reply = await apiRequest(s, 'GET', '/api/inbox')
      expect(reply.json?.warnings).toEqual([expect.stringContaining('Partial.png')])
      return reply.json?.items as InboxItem[]
    }
    const items = await list()
    expect(items).toHaveLength(2)
    const image = items.find(i => i.image)!
    expect(image).toMatchObject({ source: 'inbox/Sleeve.png', image: { width: 120, height: 60 } })
    expect(fs.readFileSync(path.join(dir,'Sleeve.png'))).toEqual(picture)
    expect(await list()).toEqual(items)
    const tool = (name:string, args:object) => callTool(s.dir, name, args, {agent:'Studio'})
    expect((await tool('sort_inbox', {id:image.id, group:'Type'})).isError).toBe(false)
    expect((await tool('list_inbox', {})).text).toContain('Type')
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
    const fixed = await apiRequest(s,'GET','/api/inbox')
    expect(fixed.json?.items).toHaveLength(3)
    expect(fixed.json?.warnings).toEqual([])
  } finally { await s.close() }
})

it('retains link targets without a preview and refuses malformed captures without touching other files', async () => {
  const s = await startProposalServer()
  try {
    const post = (body:object) => apiRequest(s,'POST','/api/inbox',body)
    const link = 'http://127.0.0.1/notes#type'
    const result = await post({action:'capture', url:link})
    expect(result.json?.item).toMatchObject({ text:link, url:link })
    const id = (result.json?.item as InboxItem).id
    const file = path.join(s.dir,'inbox','.captures',id + '.json')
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
