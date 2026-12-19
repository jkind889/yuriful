import { expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { TOKEN_COOKIE } from '../src/persistence/vaultApi.ts'
import { apiRequest, postOutcomes, sendHttp, startProposalServer, type ProposalServer } from './proposals.testkit.ts'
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

it('answers a request for three arrangements with three open proposals and refuses every other link without claiming it', async () => {
  const s = await startProposalServer()
  try {
    const {boardFile:board, boardId, dir} = s
    const route = '/api/boards/' + encodeURIComponent(board) + '/requests?id=' + boardId
    const folder = path.join(dir,'.yuriful','requests',previewStem(boardId))
    expect((await tab(s,{...create,arrangements:'yes'})).json?.ok).toBe(false)
    const plain = (await tab(s,create)).json!.card as {id:string; arrangements?:true}
    expect(plain.arrangements).toBeUndefined()
    const wanted = await tab(s,{...create,y:900,arrangements:true})
    expect(wanted.json).toMatchObject({ok:true,card:{arrangements:true}})
    const id = (wanted.json!.card as {id:string}).id
    const listed = (await callTool(dir,'list_requests',{board})).text
    expect(listed.split(id)[1]).toContain('Wants three arrangements')
    expect(listed.split(plain.id)[1]!.split(id)[0]).not.toContain('Wants three arrangements')

    const propose = async (agent:string, n:number) => {
      for (let i = 0; i < n; i++) {
        const made = await callTool(dir,'propose_changes',{board,reason:'Version '+i,changes:[{kind:'add-text',words:'Version '+i}]},{agent})
        expect(made.isError,made.text).toBe(false)
      }
      const all = await s.vault.proposals(board,'all')
      if (!all.ok) throw Error(all.error)
      return all.proposals.filter(p => p.author.name === agent).map(p => p.id)
    }
    const [a, b, c, closed] = await propose('Luna',4)
    const [june] = await propose('June',1)
    expect((await postOutcomes(s,board,closed!,[{n:1,state:'rejected'}])).json?.ok).toBe(true)

    const file = path.join(folder,id+'.json')
    const before = fs.readFileSync(file,'utf8')
    const answer = (arrangements:unknown, extra = {}, agent = 'Luna', target = id) =>
      callTool(dir,'answer_request',{board,id:target,words:'Three ways.',arrangements,...extra},{agent})
    const refusals = [
      await answer([a,b]), await answer([a,b,c,closed]), await answer([a,a,b]), await answer([a,b,june]),
      await answer([a,b,closed]), await answer([a,b,'unknown']), await answer([a,b,c],{proposal:a}),
      await answer([a,b,c],{},'June'), await answer([a,b,c],{},'Luna',plain.id), await answer([a,b,3]),
    ]
    for (const r of refusals) expect(r.isError,r.text).toBe(true)
    expect(refusals[7]!.text).toContain('Link three different open proposals')
    expect(refusals[8]!.text).toContain('asks for one answer')
    // The route refuses a single proposal beside arrangements, whatever the tool checks first.
    const opened = await s.vault.proposalBoard(board)
    if ('ok' in opened) throw Error(opened.error)
    expect(() => requests(dir,opened,'Luna',{action:'answer',id,words:'Both',proposal:a!,arrangements:[a!,b!,c!]})).toThrow('Choose either')
    expect(fs.readFileSync(file,'utf8')).toBe(before)
    expect((await apiRequest(s,'GET',route)).json).toMatchObject({cards:[{id:plain.id},{id}]})
    expect(JSON.parse(before)).not.toHaveProperty('claimed')

    const done = await answer([c,a,b])
    expect(done.isError,done.text).toBe(false)
    expect(await s.vault.load(board)).toMatchObject({rev:s.boardRev})
    expect((await postOutcomes(s,board,a!,[{n:1,state:'accepted'}])).json?.ok).toBe(true)
    const kept = {id,arrangements:true,claimed:'Luna',answer:{agent:'Luna',words:'Three ways.',arrangements:[c,a,b]}}
    expect((await apiRequest(s,'GET',route)).json).toMatchObject({cards:[{id:plain.id},kept]})
    expect(JSON.parse(fs.readFileSync(file,'utf8')).answer).not.toHaveProperty('proposal')
    expect((await callTool(dir,'list_requests',{board})).text).not.toContain(id)
    s.vault.abandon()
    const reopened = await Vault.open(dir, {device:'naky'})
    try {
      const again = await reopened.proposalBoard(board)
      if ('ok' in again) throw Error(again.error)
      expect(requests(dir,again,null).cards).toMatchObject([{id:plain.id},kept])
    } finally { reopened.close() }
  } finally { await s.close() }
})

it('keeps words-only and single-proposal answers, and reads arrangements from the CLI answer file', async () => {
  const s = await startProposalServer()
  try {
    const {boardFile:board, dir} = s
    const cli = (...args:string[]) => runInProcess(run,[dir,...args])
    const ids: string[] = []
    for (let i = 0; i < 4; i++) {
      const made = await callTool(dir,'propose_changes',{board,reason:'Version '+i,changes:[{kind:'add-text',words:'Version '+i}]},{agent:'Command line'})
      expect(made.isError,made.text).toBe(false)
    }
    const all = await s.vault.proposals(board,'all')
    if (!all.ok) throw Error(all.error)
    ids.push(...all.proposals.map(p => p.id))
    const card = async (extra = {}) => ((await tab(s,{...create,y:300+ids.length*200,...extra})).json!.card as {id:string}).id
    const wordsOnly = await card()
    const single = await card()
    const three = await card({arrangements:true})
    const answerFile = path.join(dir,'answer.json')
    const answer = async (id:string, body:unknown) => {
      fs.writeFileSync(answerFile,JSON.stringify(body))
      return cli('answer',board,id,'--file',answerFile)
    }
    expect((await answer(three,{words:'No versions yet.'})).code).toBe(1)
    expect((await answer(three,{words:'Just one.',proposal:ids[0]})).code).toBe(1)
    expect((await answer(three,{words:'Both',proposal:ids[0],arrangements:ids.slice(0,3)})).code).toBe(1)
    expect((await answer(three,{words:'Not ids',arrangements:'abc'})).code).toBe(1)
    expect((await answer(wordsOnly,{words:'None fit.'})).code).toBe(0)
    expect((await answer(single,{words:'One fits.',proposal:ids[3]})).code).toBe(0)
    const ok = await answer(three,{words:'Three ways.',arrangements:ids.slice(0,3)})
    expect(ok.code,ok.err).toBe(0)
    const route = '/api/boards/' + encodeURIComponent(board) + '/requests?id=' + s.boardId
    const cards = (await apiRequest(s,'GET',route)).json!.cards as {id:string; answer:Record<string,unknown>}[]
    const answerOf = (id:string) => cards.find(c => c.id === id)!.answer
    expect(answerOf(wordsOnly)).not.toHaveProperty('arrangements')
    expect(answerOf(wordsOnly)).not.toHaveProperty('proposal')
    expect(answerOf(single)).toMatchObject({proposal:ids[3]})
    expect(answerOf(single)).not.toHaveProperty('arrangements')
    expect(answerOf(three)).toMatchObject({arrangements:ids.slice(0,3)})
    const completed = (await apiRequest(s, 'GET', '/api/agent-inbox')).json!.completed
    expect(completed).toEqual(expect.arrayContaining([
      expect.objectContaining({ requestId: wordsOnly, hasProposal: false }),
      expect.objectContaining({ requestId: single, hasProposal: true }),
      expect.objectContaining({ requestId: three, hasProposal: true }),
    ]))
  } finally { await s.close() }
})
