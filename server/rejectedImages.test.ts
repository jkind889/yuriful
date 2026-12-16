import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { findImageFile, reducedId } from '../src/model/vaultNames.ts'
import { newId } from '../src/model/id.ts'
import { Vault } from './vault.ts'
import { proposeChanges } from './agentProposals.ts'
import { companionPath } from './imageCompanion.ts'
import { makePng, postDraft, postOutcomes, readStoredProposals, saveUpdatedBoard, startProposalServer, type ProposalServer } from './proposals.testkit.ts'

let srv: ProposalServer
beforeEach(async () => { srv = await startProposalServer({ withSecondBoard: true }) })
afterEach(async () => { await srv.close() })

async function send(count = 1) {
  const source = path.join(srv.dir, 'sleeve.png')
  fs.writeFileSync(source, makePng(48, 32))
  const changes = Array.from({ length: count }, () => ({ kind: 'add-image', file: source }))
  const answer = await proposeChanges(srv.dir, { board: srv.boardFile, reason: 'Try the sleeve', changes })
  expect(answer).toMatchObject({ ok: true })
  const { id, items } = readStoredProposals(srv.dir, srv.boardId)[0]!
  const image = items[0]!
  if (image.kind !== 'add-image') throw Error('missing image')
  const asset = image.asset
  const assets = path.join(srv.dir, 'assets')
  const file = findImageFile(asset, fs.readdirSync(assets))!
  return { id, asset, source, image: path.join(assets, file), companion: companionPath(srv.dir, file) }
}

async function reject(id: string, n = 1, board = srv.boardFile) {
  expect((await postOutcomes(srv, board, id, [{ n, state: 'rejected' }])).status).toBe(200)
}

it('removes just the upload and generated companion on the last rejection, keeping the source and outcomes', async () => {
  const { id, source, image, companion } = await send(2)
  expect(fs.existsSync(companion)).toBe(true)
  await reject(id)
  expect(fs.readFileSync(image)).toEqual(fs.readFileSync(source))
  await reject(id, 2)
  expect(fs.existsSync(image)).toBe(false)
  expect(fs.existsSync(companion)).toBe(false)
  expect(fs.readFileSync(source)).toEqual(makePng(48, 32))
  expect(readStoredProposals(srv.dir, srv.boardId)[0]!.items.map(i => i.outcome?.state)).toEqual(['rejected', 'rejected'])
})

it('waits for another board’s pending proposal, even when the id is spelled without hyphens', async () => {
  const { id, asset, image } = await send()
  const other = srv.secondFile!
  const draft = { reason: 'Also here', changes: [{ kind: 'add-image', file: 'cover' }], images: { cover: { asset: reducedId(asset), width: 48, height: 32 } } }
  await postDraft(srv, other, draft)
  const second = readStoredProposals(srv.dir, srv.secondId!)[0]!
  expect(second).toBeDefined()
  await reject(id)
  expect(fs.existsSync(image)).toBe(true)
  await reject(second.id, 1, other)
  expect(fs.existsSync(image)).toBe(false)
})

it('keeps a picture that only a past version uses', async () => {
  const { id, asset, image } = await send()
  const doc = structuredClone(srv.boardDoc)
  const cover = doc.objects.find(o => o.type === 'image')!
  cover.assetId = asset
  const saved = await saveUpdatedBoard(srv, doc, srv.boardRev)
  await saveUpdatedBoard(srv, srv.boardDoc, saved.rev)
  await reject(id)
  expect(fs.existsSync(image)).toBe(true)
})

it.each(['accepted', 'changed picture', 'edited companion', 'unreadable proposal', 'note'])('keeps both files for %s', async reason => {
  const { id, image, companion } = await send(2)
  if (reason === 'accepted') await postOutcomes(srv, srv.boardFile, id, [{ n: 2, state: 'accepted' }])
  else {
    await reject(id, 2)
    if (reason === 'changed picture') fs.appendFileSync(image, 'edit')
    if (reason === 'edited companion') fs.appendFileSync(companion, 'credit')
    if (reason === 'unreadable proposal') fs.writeFileSync(path.join(srv.dir, '.yuriful', 'proposals', srv.boardId, 'broken.json'), '{')
    if (reason === 'note') fs.writeFileSync(path.join(srv.dir, 'notes', 'reference.md'), '![[' + path.basename(image) + ']]')
  }
  await reject(id)
  expect(fs.existsSync(image)).toBe(true)
  expect(fs.existsSync(companion)).toBe(true)
})

it('needs an actual rejection after reopening, not a refused batch', async () => {
  const { id, image } = await send()
  await postOutcomes(srv, srv.boardFile, id, [{ n: 1, state: 'rejected' }, { n: 7, state: 'accepted' }])
  expect(fs.existsSync(image)).toBe(true)
  srv.vault.close()
  const reopened = await Vault.open(srv.dir, { device: 'naky' })
  try {
    const result = await reopened.decideProposal(srv.boardFile, id, [{ n: 1, state: 'rejected' }])
    expect(result.ok).toBe(true)
    expect(fs.existsSync(image)).toBe(false)
  } finally { reopened.close() }
})

it('never adopts an existing library file, even if a proposal retries its upload', async () => {
  const asset = newId()
  const original = { id: asset, name: 'original.png', type: 'image/png', bytes: makePng(30, 40) }
  const put = (proposalUpload: boolean) => srv.vault.putImage({ ...original, proposalUpload }, { base: null, ids: [asset] }, 'new')
  const saved = await put(false)
  if (!saved.ok) throw Error('setup failed')
  await put(true)
  await postDraft(srv, srv.boardFile, { reason: 'Re-use it', changes: [{ kind: 'add-image', file: 'picture' }], images: { picture: { asset, width: 30, height: 40 } } })
  await reject(readStoredProposals(srv.dir, srv.boardId)[0]!.id)
  expect(fs.readFileSync(path.join(srv.dir, 'assets', saved.file))).toEqual(original.bytes)
})
