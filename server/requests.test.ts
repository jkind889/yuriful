import { expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { TOKEN_COOKIE } from '../src/persistence/vaultApi.ts'
import { apiRequest, sendHttp, startProposalServer, type ProposalServer } from './proposals.testkit.ts'
import { callTool } from './readingTools.ts'
import { run } from './readingCommand.ts'
import { runInProcess } from './readingCommand.testkit.ts'
import { Vault } from './vault.ts'
import { requests } from './requests.ts'
import { previewStem } from './previews.ts'
import { tempPath } from './files.ts'

function tab(s: ProposalServer, data: unknown) {
  const route = '/api/boards/' + encodeURIComponent(s.boardFile) + '/requests?id=' + s.boardId
  return sendHttp(s.port, 'POST', route, { Cookie: TOKEN_COOKIE + '=' + s.vault.token, 'Content-Type':'application/json' }, JSON.stringify(data))
}

const create = { action:'create', target:{ids:['f-sleeves','tx-loose']}, x:510, y:316, words:'What is missing?' }

it('keeps one claimant, links a proposal and rejects a stale deletion without changing the board', async () => {
  const s = await startProposalServer({withSecondBoard:true})
  try {
    const board = s.boardFile
    const route = '/api/boards/' + encodeURIComponent(board) + '/requests?id='
    const bad = await apiRequest(s, 'POST', route + s.secondId, { action:'ask', items:['f-sleeves'], words:'Ink?', choices:['A','B'] })
    expect(bad.status).toBe(409)
    const post = await tab(s, create)
    expect(post.json).toMatchObject({ok:true,card:{target:create.target}})
    const id = (post.json!.card as {id:string}).id
    const calls = await Promise.all(['Luna', 'June'].map(agent => callTool(s.dir,'claim_request',{board,id},{agent})))
    expect(calls.filter(r => r.isError)).toHaveLength(1)
    const [agent, other] = calls[0]!.isError ? ['June','Luna'] : ['Luna','June']
    const answer = {board,id,words:'A liner note.'}
    expect((await callTool(s.dir,'answer_request',answer,{agent:other})).isError).toBe(true)
    expect((await callTool(s.dir,'answer_request',{...answer,proposal:'unknown'},{agent})).isError).toBe(true)
    const proposed = await callTool(s.dir,'propose_changes',{board,reason:'Add credit',changes:[{kind:'add-text',words:'Credit'}]},{agent})
    expect(proposed.isError,proposed.text).toBe(false)
    const all = await s.vault.proposals(board,'pending')
    if (!all.ok) throw Error(all.error)
    const proposal = all.proposals[0]!.id
    expect((await callTool(s.dir,'answer_request',{...answer,proposal},{agent})).isError).toBe(false)
    expect((await tab(s,{action:'delete',id,version:1})).json?.ok).toBe(false)
    expect((await apiRequest(s,'GET',route+s.boardId)).json).toMatchObject({ cards: [{ claimed:agent,answer:{agent,words:answer.words,proposal} }] })
    expect((await callTool(s.dir,'list_requests',{board})).text).not.toContain(id)
    expect(await s.vault.load(board)).toMatchObject({rev:s.boardRev})
    expect((await tab(s,{action:'delete',id,version:3})).json?.ok).toBe(true)
    expect((await apiRequest(s,'GET',route+s.boardId)).json).toMatchObject({cards:[]})
    expect((await s.vault.proposals(board,'pending'))).toMatchObject({ proposals:[{id:proposal}] })
  } finally { await s.close() }
})

it('answers CLI questions by choice and keeps replies on the original board after rename and duplicate', async () => {
  const s = await startProposalServer()
  try {
    const {boardFile, boardId, dir, vault} = s
    const question = path.join(dir,'question.json')
    const file = {items:['K4'],words:'Finish?',choices:['Matte','Gloss']}
    const cli = (...args:string[]) => runInProcess(run,[dir,...args])
    fs.writeFileSync(question,JSON.stringify({...file,choices:['Same',' Same ']}))
    expect((await cli('ask', boardFile,'--file',question)).code).toBe(1)
    fs.writeFileSync(question,JSON.stringify(file))
    const asked = await cli('ask', boardFile,'--file',question)
    expect(asked.code,asked.err).toBe(0)
    const id = asked.out.split(' ')[1]!
    const choose = (choice:string) => tab(s,{action:'choose',id,version:1,choice})
    expect((await choose('Other')).json?.ok).toBe(false)
    expect((await choose('Gloss')).json?.ok).toBe(true)
    expect((await choose('Matte')).json?.ok).toBe(false)
    expect((await callTool(dir,'list_replies',{board:boardFile},{agent:'Someone else'})).text).not.toContain('Gloss')
    const copy = await vault.duplicate(boardFile,boardId)
    if (!copy.ok) throw Error(copy.error)
    expect((await cli('replies',copy.file)).out).not.toContain('Gloss')
    const renamed = await vault.rename(boardFile,'New name',boardId)
    if (!renamed.ok) throw Error(renamed.error)
    expect((await cli('replies',renamed.file)).out).toContain('Reply: Gloss')
    // A crash during a later move must leave the last completed reply on disk.
    const folder = path.join(dir,'.yuriful','requests',previewStem(boardId))
    fs.writeFileSync(tempPath(folder,'request'), '{"id":')
    vault.abandon()
    const reopened = await Vault.open(dir, {device:'naky'})
    try {
      const original = await reopened.proposalBoard(renamed.file)
      if ('ok' in original) throw Error(original.error)
      expect(requests(dir,original,null)).toMatchObject({cards:[{id,question:{reply:'Gloss'}}]})
    } finally { reopened.close() }
  } finally { await s.close() }
})
