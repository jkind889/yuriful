import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { TOKEN_COOKIE } from '../src/persistence/vaultApi.ts'
import { apiRequest, sendHttp, startProposalServer, STUDIO_COVER_ASSET_ID as asset } from './proposals.testkit.ts'
import { callTool } from './readingTools.ts'
import { findInFolder } from './readingFolder.ts'
import { runInProcess } from './readingCommand.testkit.ts'
import { run } from './readingCommand.ts'

it('shares one description across boards and keeps owner text through competing claims, stale edits and a reload', async () => {
  const s = await startProposalServer()
  try {
    const board = s.boardFile
    const copy = await s.vault.duplicate(board,s.boardId)
    if (!copy.ok) throw Error(copy.error)
    const route = '/api/images/details?asset=' + asset
    const tab = (body:object) => sendHttp(s.port, 'POST', route, { Cookie: TOKEN_COOKIE + '=' + s.vault.token, 'Content-Type':'application/json' }, JSON.stringify(body))
    const tool = (name:string, args:object, agent='June') => callTool(s.dir,name,args,{agent})
    const list = () => tool('list_undescribed',{})
    expect((await list()).text).toContain('Available to claim: 1')
    const taken = await Promise.all(['June','Sol'].map(a => tool('claim_images',{limit:1},a)))
    const who = taken.findIndex(t => t.text.includes(asset))
    expect(taken.filter(t => t.text.includes(asset))).toHaveLength(1)
    expect((await list()).text).toContain('Available to claim: 0')
    const edit = {owner:'Amber window',revision:''}
    expect((await apiRequest(s,'POST',route,edit)).json?.ok).toBe(false)
    expect((await tab(edit)).json).toMatchObject({ok:true,details:{owner:edit.owner,source:'blonde-cover.png'}})
    const description = 'Grainy night photo'
    const describe = (agent:string) => tool('describe_image',{asset,description},agent)
    expect((await describe(who ? 'June' : 'Sol')).isError).toBe(true)
    const saved = await describe(who ? 'Sol' : 'June')
    expect(saved.isError,saved.text).toBe(false)
    expect((await describe(who ? 'Sol' : 'June')).isError).toBe(true)
    expect((await tab({owner:'Stale',revision:''})).json?.ok).toBe(false)
    expect((await list()).text).toContain('awaiting descriptions: 0')
    const item = await tool('read_item',{board,item:'K4'})
    expect(item.text).toContain(edit.owner)
    expect(item.text).toContain(description)
    expect((await findInFolder(s.dir, 'grainy amber', 10)).hits.map(h=>h.file).sort()).toEqual([board,copy.file].sort())
    for (const file of [board,copy.file]) {
      const markdown = fs.readFileSync(path.join(s.dir,'boards',file.replace(/\.board\.jsonl$/,'.md')),'utf8')
      expect(markdown).toContain(edit.owner)
      expect(markdown).toContain(description)
    }
    expect(await s.vault.load(board)).toMatchObject({rev:s.boardRev})
    s.vault.close()
    const offline = await runInProcess(run,[s.dir,'find','grainy','amber'])
    expect(offline.code).toBe(0)
    expect(offline.out).toContain('K4')
  } finally { await s.close() }
})
