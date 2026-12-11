/// <reference types="node" />
/**
 * Server rules for `images` on `GET /api/boards/<file>/proposals` (Step 7c, Slice 7 plan, T39):
 * the list answer names the stored file in `assets/` (or null when gone) for every `add-image` row
 * of the proposals listed, and an empty array when no listed proposal adds an image.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getProposals, makePng, postDraft, postOutcomes, startProposalServer } from './proposals.testkit.ts'
import type { ProposalServer } from './proposals.testkit.ts'

const servers: ProposalServer[] = []

async function openServer() {
  const srv = await startProposalServer()
  servers.push(srv)
  return srv
}

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close()
})

describe('T39: GET /api/boards/<file>/proposals carries images for every listed add-image row', () => {
  it('T39: returns [id, file] for two add-image rows, turns a removed asset file into [id, null], and returns [] when no image rows are listed', async () => {
    const srv = await openServer()

    // Empty proposal list -> images is [].
    const emptyRes = await getProposals(srv, srv.boardFile)
    expect(emptyRes.status).toBe(200)
    expect(emptyRes.json).toEqual({ ok: true, proposals: [], images: [] })

    // Proposal with text-only rows -> images is [].
    const textOnly = await postDraft(srv, srv.boardFile, {
      reason: 'Add pressing note without images',
      changes: [{ kind: 'add-text', words: 'Check spine weight' }],
    })
    expect(textOnly.status).toBe(201)
    const textOnlyId = (textOnly.json!.proposal as { id: string }).id

    const noImagesRes = await getProposals(srv, srv.boardFile)
    expect(noImagesRes.status).toBe(200)
    expect(noImagesRes.json!.ok).toBe(true)
    expect(noImagesRes.json!.images).toEqual([])

    // Upload two proposed images to assets/ as an agent does.
    const idOne = 'propimg01'
    const idTwo = 'propimg02'
    const up1 = await srv.vault.putImage(
      { id: idOne, name: 'sleeve-front.png', type: 'image/png', bytes: makePng(240, 180) },
      { base: null, ids: [idOne] },
      'new',
    )
    const up2 = await srv.vault.putImage(
      { id: idTwo, name: 'sleeve-insert.png', type: 'image/png', bytes: makePng(320, 200) },
      { base: null, ids: [idTwo] },
      'new',
    )
    expect(up1.ok && up2.ok).toBe(true)
    if (!up1.ok || !up2.ok) throw new Error('image upload failed')

    const withImages = await postDraft(srv, srv.boardFile, {
      reason: 'Add front and insert proofs',
      changes: [
        { kind: 'add-image', file: 'sleeve-front.png', caption: 'Front proof' },
        { kind: 'add-image', file: 'sleeve-insert.png', place: { in: 'Sleeves' } },
      ],
      images: {
        'sleeve-front.png': { asset: idOne, width: 240, height: 180 },
        'sleeve-insert.png': { asset: idTwo, width: 320, height: 200 },
      },
    })
    expect(withImages.status).toBe(201)
    const imgProposalId = (withImages.json!.proposal as { id: string }).id

    // Both files present in assets/: images carries both [id, file] pairs.
    const bothRes = await getProposals(srv, srv.boardFile)
    expect(bothRes.status).toBe(200)
    expect(bothRes.json!.ok).toBe(true)
    const bothImages = new Map(bothRes.json!.images as Array<[string, string | null]>)
    expect(bothImages.size).toBe(2)
    expect(bothImages.get(idOne)).toBe(up1.file)
    expect(bothImages.get(idTwo)).toBe(up2.file)

    // Remove the second image's file from assets/ -> its entry becomes [idTwo, null].
    fs.unlinkSync(path.join(srv.dir, 'assets', up2.file))
    const oneGoneRes = await getProposals(srv, srv.boardFile)
    expect(oneGoneRes.status).toBe(200)
    const oneGoneImages = new Map(oneGoneRes.json!.images as Array<[string, string | null]>)
    expect(oneGoneImages.size).toBe(2)
    expect(oneGoneImages.get(idOne)).toBe(up1.file)
    expect(oneGoneImages.get(idTwo)).toBeNull()

    // Decide all rows of the image proposal: pending list holds only the text-only proposal -> images is [] again;
    // state=all still includes the image proposal -> images carries both entries again.
    const decided = await postOutcomes(srv, srv.boardFile, imgProposalId, [
      { n: 1, state: 'rejected' },
      { n: 2, state: 'rejected' },
    ])
    expect(decided.status).toBe(200)

    const pendingAfter = await getProposals(srv, srv.boardFile, 'pending')
    expect(pendingAfter.status).toBe(200)
    expect((pendingAfter.json!.proposals as Array<{ id: string }>).map((p) => p.id)).toEqual([textOnlyId])
    expect(pendingAfter.json!.images).toEqual([])

    const allAfter = await getProposals(srv, srv.boardFile, 'all')
    expect(allAfter.status).toBe(200)
    const allImages = new Map(allAfter.json!.images as Array<[string, string | null]>)
    expect(allImages.get(idOne)).toBe(up1.file)
    expect(allImages.get(idTwo)).toBeNull()
  })
})
