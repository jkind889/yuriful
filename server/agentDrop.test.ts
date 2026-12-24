// @vitest-environment node
/// <reference types="node" />
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readBoardFile } from '../src/model/boardFile.ts'
import { resolvePendingBatch } from '../src/model/proposals/index.ts'
import type { ResolvedItem } from '../src/model/proposals/index.ts'
import { makeSizer } from '../src/model/proposals/proposals.testkit.ts'
import { makeFrame } from '../src/model/reading/reading.testkit.ts'
import { boxOf as docBoxOf } from '../src/model/sizes.ts'
import { findImageFile } from '../src/model/vaultNames.ts'
import { dropChanges, proposeDrop, type DropInput } from './agentDrop.ts'
import type { VideoUpload } from './agentInbox.ts'
import { IMAGE_NOT_ATTACHED, VIDEO_NOT_ATTACHED, previewProposal, proposeChanges, type Proposer } from './agentProposals.ts'
import { macEditor, type Role } from './macEditor.ts'
import { macImages } from './macImages.ts'
import { apiRequest, makePng, makeSecondDoc, proposalsDirOf, readStoredProposals, saveUpdatedBoard, sendHttp, startProposalServer, stubPreviewRenderer, type ProposalServer } from './proposals.testkit.ts'
import { callTool } from './readingTools.ts'
import { removeDir, tempDir, wholeSave } from './testing.ts'
import { mp4 } from './video.testkit.ts'

const servers: ProposalServer[] = []
const dirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const s of servers.splice(0)) await s.close()
  for (const dir of dirs.splice(0)) removeDir(dir)
})

/** A folder of its own beside the vault, as another project is, with a few files to drop. */
function project() {
  const dir = tempDir('yuriful-project-')
  dirs.push(dir)
  fs.mkdirSync(path.join(dir, 'shots'))
  fs.writeFileSync(path.join(dir, 'shots', 'after.png'), makePng(80, 60))
  fs.writeFileSync(path.join(dir, 'before.png'), makePng(90, 50))
  fs.writeFileSync(path.join(dir, 'demo.mp4'), mp4)
  fs.writeFileSync(path.join(dir, 'NOTES.md'), '- Toolbar **wraps**\n- Focus ring kept\n')
  return dir
}

const DRIFTED = 'The board or a file changed while this was being prepared. Drop it again.'
const AGENT_NAME = 'Give the agent’s name in up to 40 plain ASCII characters, with single spaces.'

/** A gated vault, as `npm run vault` runs one. `during` runs while a preview of changes is drawn, `looking` while the board alone is. */
async function open(during?: (s: ProposalServer) => Promise<unknown>, checks = { refusals: [] as string[], warnings: [] as string[] }, looking?: () => void) {
  const renderer = stubPreviewRenderer()
  const plain = renderer.renderProposal.bind(renderer)
  const draw = vi.fn<typeof renderer.renderProposal>(async (request) => {
    if (request.proposal) await during?.(s)
    else looking?.()
    const result = await plain(request)
    return result.ok && request.proposal ? { ...result, checks } : result
  })
  renderer.renderProposal = draw
  const s = await startProposalServer({ previewGate: true, previewRenderer: renderer })
  servers.push(s)
  const cwd = project()
  const drop = (input: Partial<DropInput>, who?: Proposer) => proposeDrop(s.dir, { board: 'studio', cwd, ...input }, who)
  const stored = () => readStoredProposals(s.dir, s.boardId)
  const assets = () => fs.readdirSync(path.join(s.dir, 'assets')).sort()
  return { s, cwd, draw, drop, stored, assets }
}

/** Another agent's card, stored without a preview of its own. */
const rival = (s: ProposalServer) => s.vault.propose(s.boardFile, { reason: 'Rival', changes: [{ kind: 'add-text', words: 'Rival' }] }, 'Rival')

/** The same board under the same title, with one item moved. */
const movedBoard = (s: ProposalServer) => ({ ...s.boardDoc, objects: s.boardDoc.objects.map((o) => (o.id === 'tx-loose' ? { ...o, left: o.left + 40 } : o)) })

/** A second video that starts as `mp4` does. */
const otherMp4 = Buffer.concat([mp4.subarray(0, 12), Buffer.alloc(1024, 1)])

const words = (answer: { ok: boolean; text?: string; sentence?: string }) => answer.text ?? answer.sentence ?? ''

describe('dropChanges', () => {
  const cwd = path.resolve('/project')
  const card = (input: Partial<DropInput>) => dropChanges({ board: 'B', cwd, ...input })[0]

  it('puts the card first, then images, then videos, each in the order given and with nothing said about position', () => {
    expect(dropChanges({ board: 'B', cwd, videos: ['c.mp4'], images: ['b.png', 'a.png'], title: 'Toolbar', note: 'It wraps.' })).toStrictEqual([
      { kind: 'add-text', words: '## Toolbar\n\nIt wraps.', surface: 'card' },
      { kind: 'add-image', file: path.join(cwd, 'b.png') },
      { kind: 'add-image', file: path.join(cwd, 'a.png') },
      { kind: 'add-video', file: path.join(cwd, 'c.mp4') },
    ])
  })

  it('puts every change in the frame when one is named', () => {
    const changes = dropChanges({ board: 'B', cwd, frame: 'Sleeves', images: ['a.png'], videos: ['c.mp4'], title: 'T' })
    expect(changes).toHaveLength(3)
    for (const change of changes) expect(change).toMatchObject({ place: { in: 'Sleeves' } })
  })

  it('makes a card of a title, a note or both, and none of neither', () => {
    expect(card({ title: ' Toolbar ' })).toMatchObject({ words: '## Toolbar' })
    expect(card({ note: '- one\n- two' })).toMatchObject({ words: '- one\n- two' })
    expect(card({ title: 'T', note: ' ' })).toMatchObject({ words: '## T' })
    expect(card({ images: ['a.png'], note: '' })).toMatchObject({ kind: 'add-image' })
    expect(dropChanges({ board: 'B' })).toEqual([])
    expect(dropChanges({ board: 'B', noteFile: 'n.md' }, 'From the file')[0]).toMatchObject({ words: 'From the file' })
  })

  it('leaves the names of a remote caller’s attachments as they are', () => {
    expect(dropChanges({ board: 'B', cwd, images: ['mac-1'], videos: ['upload-1'] }, undefined, true)).toStrictEqual([
      { kind: 'add-image', file: 'mac-1' },
      { kind: 'add-video', file: 'upload-1' },
    ])
  })

  it('takes only a title that reads as a heading', () => {
    for (const title of ['C# port', '#12 done', '1. First', 'Fix `npm run x`', 'x'.repeat(200)]) expect(card({ title })).toMatchObject({ words: `## ${title}` })
    for (const title of ['', '  ', 'two\nlines', 'x'.repeat(201)]) expect(() => card({ title }), title).toThrow('Give the title in one line of up to 200 characters.')
    for (const title of ['##', 'Fix <Button>', '![a](b.png)']) expect(() => card({ title }), title).toThrow('Leave out HTML, links and images.')
  })
})

describe('proposeDrop', () => {
  it('looks, previews and submits once, under one agent and one run', async () => {
    const { s, cwd, draw, drop, stored } = await open()
    const answer = await drop(
      { frame: 'Sleeves', images: ['shots/after.png', path.join(cwd, 'before.png')], videos: ['demo.mp4'], title: 'Toolbar', noteFile: 'NOTES.md', reason: 'Check the wrap', model: 'Opus' },
      { agent: 'Builder', run: 'run-7' },
    )
    expect(answer.ok, words(answer)).toBe(true)
    expect(draw.mock.calls.map(([request]) => request.proposal !== undefined)).toEqual([false, true])
    const [proposal, ...others] = stored()
    expect(others).toEqual([])
    expect(proposal).toMatchObject({
      author: { name: 'Builder' }, run: 'run-7', reason: 'Check the wrap', model: 'Opus',
      items: [
        { n: 1, kind: 'add-text', words: '## Toolbar\n\n- Toolbar **wraps**\n- Focus ring kept\n', place: { in: 'f-sleeves' } },
        { n: 2, kind: 'add-image', sourceWidth: 80 }, { n: 3, kind: 'add-image', sourceWidth: 90 }, { n: 4, kind: 'add-video' },
      ],
    })
    expect(words(answer)).toContain(`Proposal ${proposal!.id} waits on “Studio” (\`${s.boardFile}\`)`)
    expect(words(answer)).not.toMatch(/preview|Warned/i)
  })

  it('names the command line, a reason and a run when none is given', async () => {
    const { drop, stored } = await open()
    expect((await drop({ note: 'Quiet orange' })).ok).toBe(true)
    expect(stored()).toMatchObject([{ author: { name: 'Command line' }, reason: 'Review this update.', run: expect.stringMatching(/^[A-Za-z0-9_-]+$/) }])
    expect(stored()[0]!.model).toBeUndefined()
  })

  it('reads a note file with a byte order mark', async () => {
    const { cwd, drop, stored } = await open()
    fs.writeFileSync(path.join(cwd, 'bom.md'), '\ufeff# Findings\n')
    expect((await drop({ noteFile: 'bom.md' })).ok).toBe(true)
    expect(stored()[0]!.items[0]).toMatchObject({ words: '# Findings\n' })
  })

  it('refuses before anything is drawn, and leaves the folder as it was', async () => {
    const { s, cwd, draw, drop, stored, assets } = await open()
    const put = (name: string, bytes: string | Buffer) => fs.writeFileSync(path.join(cwd, name), bytes)
    // Sparse: only the size matters.
    const sized = (name: string, size: number, head: string | Buffer = '') => { put(name, head); fs.truncateSync(path.join(cwd, name), size) }
    put('blank.md', ' \n')
    put('utf16.md', Buffer.from('\ufeffnote', 'utf16le'))
    sized('long.md', 256 * 1024 + 1)
    sized('big.mp4', 250 * 1024 * 1024 + 1)
    sized('half-1.png', 65 * 1024 * 1024, makePng(4, 4))
    sized('half-2.png', 65 * 1024 * 1024, makePng(4, 4))
    const before = assets()
    const image = { images: ['before.png'] }
    const cases: Array<[Partial<DropInput>, string, Proposer?]> = [
      [{}, 'Give an image, a video, a title or a note to drop.'],
      [{ images: [], videos: [], note: ' ' }, 'Give an image, a video, a title or a note to drop.'],
      [{ note: 'a', noteFile: 'NOTES.md' }, 'Give either --note or --note-file.'],
      [{ noteFile: 'gone.md' }, 'gone.md was not found.'],
      [{ noteFile: 'shots' }, 'shots is a folder, not a note.'],
      [{ noteFile: 'blank.md' }, 'blank.md is empty.'],
      [{ noteFile: 'utf16.md' }, 'utf16.md is not UTF-8 text.'],
      [{ noteFile: 'long.md' }, 'long.md is larger than the 256 KB a note can be.'],
      [{ note: 'é'.repeat(128 * 1024 + 1) }, 'The note is larger than the 256 KB a note can be.'],
      [{ images: ['before.png', 'gone.png'] }, 'gone.png was not found.'],
      [{ images: [''] }, 'Give the path of an image.'],
      [{ images: ['shots'] }, 'shots is a folder, not an image.'],
      [{ videos: ['shots'] }, 'shots is a folder, not a video.'],
      [{ videos: ['big.mp4'] }, 'big.mp4 is larger than the 250 MB a video can be.'],
      [{ images: ['half-1.png', 'half-2.png'] }, 'Drop up to 128 MB of images at a time.'],
      [{ videos: Array.from({ length: 21 }, (_, i) => `${i}.mp4`) }, 'Drop up to 20 videos at a time.'],
      [{ images: Array<string>(100).fill('before.png'), title: 'T' }, 'This drop has 101 items. Send at most 100 at a time.'],
      [{ ...image, reason: 'two\nlines' }, 'The reason must be one line.'],
      [{ ...image, frame: ' ' }, 'Give the frame’s name, label code or id.'],
      [{ ...image, title: 'a\nb' }, 'Give the title in one line of up to 200 characters.'],
      [{ ...image, board: 'Nowhere' }, 'No board'],
      [{ ...image, frame: 'Nowhere' }, 'Nowhere'],
      ...[' ', 'a'.repeat(41), 'café', 'Worker—1', 'Worker  1', 'Worker\t1', 'Worker\u00071'].map((agent): [Partial<DropInput>, string, Proposer] => [image, AGENT_NAME, { agent, strictAgent: true }]),
      [image, 'A run is named by up to 128 letters, digits, “_” and “-”.', { run: 'my run' }],
      [image, IMAGE_NOT_ATTACHED, { remote: true }],
    ]
    for (const [input, sentence, who] of cases) {
      const answer = await drop(input, who)
      expect(answer.ok, sentence).toBe(false)
      expect(words(answer)).toContain(sentence)
      expect(words(answer), sentence).not.toMatch(/Change 1/)
      if (input.board === undefined) expect(words(answer), sentence).not.toContain('\n')
    }
    expect(draw).not.toHaveBeenCalled()
    expect(stored()).toEqual([])
    expect(assets()).toEqual(before)
    expect(await proposeDrop(cwd, { board: 'Studio', note: 'x' })).toEqual({ ok: false, sentence: `${path.basename(cwd)} is not a Yuriful folder.` })
    s.vault.close()
    expect(await drop({ note: 'x' })).toEqual({ ok: false, sentence: 'Start Yuriful on this folder to drop an update.' })
  })

  it('refuses a remote caller’s note file before it looks at the folder', async () => {
    expect(await proposeDrop('Z:/nowhere', { board: 'B', noteFile: 'NOTES.md' }, { remote: true })).toEqual({ ok: false, sentence: 'Remote drops cannot read files on the host computer.' })
  })

  it('keeps drops sent at the same moment clear of each other', async () => {
    const { s, drop, stored } = await open(() => new Promise((resolve) => setTimeout(resolve, 15)))
    const answers = await Promise.all(['One', 'Two', 'Three'].map((title) => drop({ frame: 'Sleeves', title, images: ['before.png'] })))
    for (const answer of answers) expect(answer.ok, words(answer)).toBe(true)
    const { waiting } = resolvePendingBatch(s.boardDoc, stored(), makeSizer(60))
    expect(waiting).toHaveLength(6)
    for (const [i, a] of waiting.entries()) for (const b of waiting.slice(i + 1)) {
      expect(a.left < b.right - 0.01 && b.left < a.right - 0.01 && a.top < b.bottom - 0.01 && b.top < a.bottom - 0.01).toBe(false)
    }
  })


  it('looks and previews again when another proposal takes room, up to three times', async () => {
    let renders = 0
    const { draw, drop, stored } = await open(async (s) => { if (++renders < 3) await rival(s) })
    const answer = await drop({ title: 'Toolbar', images: ['before.png'] })
    expect(answer.ok, words(answer)).toBe(true)
    expect(draw).toHaveBeenCalledTimes(6)
    expect(stored().map((p) => p.author.name)).toEqual(expect.arrayContaining(['Rival', 'Rival', 'Command line']))
  })

  it('stops after three attempts and keeps none of its files', async () => {
    const { draw, drop, stored, assets } = await open(rival)
    const before = assets()
    expect(await drop({ title: 'Toolbar', images: ['before.png'] })).toEqual({ ok: false, sentence: 'Other proposals kept arriving on this board. Drop it again.' })
    expect(draw).toHaveBeenCalledTimes(6)
    expect(stored()).toHaveLength(3)
    expect(assets()).toEqual(before)
  })

  it('does not try again when the board is saved during the preview', async () => {
    const { draw, drop, stored } = await open((s) => saveUpdatedBoard(s, movedBoard(s), s.boardRev))
    expect(await drop({ images: ['before.png'] })).toMatchObject({ ok: false, sentence: DRIFTED })
    expect(draw).toHaveBeenCalledTimes(2)
    expect(stored()).toEqual([])
  })

  it('does not send again when Yuriful stops answering', async () => {
    const { s, draw, drop } = await open()
    const propose = vi.spyOn(s.vault, 'propose').mockRejectedValue(Error('lost'))
    expect((await drop({ note: 'x' })).ok).toBe(false)
    expect(propose).toHaveBeenCalledTimes(1)
    expect(draw).toHaveBeenCalledTimes(2)
  })

  it('gives the checks and pictures of a refused preview, and the warnings of one that passed', async () => {
    const checks = { refusals: ['Text runs past its frame.'], warnings: ['Low contrast.'] }
    const { drop, stored } = await open(undefined, checks)
    const failed = await drop({ note: 'x' })
    expect(failed).toMatchObject({
      ok: false, sentence: 'Refused:\n- Text runs past its frame.\nWarned:\n- Low contrast.\nRevise the update and drop it again.',
      stills: [{ label: 'Overview' }, { label: 'Close view' }],
    })
    expect(stored()).toEqual([])
    checks.refusals = []
    const passed = await drop({ note: 'x' })
    expect(passed.ok).toBe(true)
    expect(words(passed)).toMatch(/- 1: .*\n\nWarned:\n- Low contrast\.\n$/)
  })

  it.each(['freeform', 'masonry'] as const)(
    'persists 3 concurrent drops into a %s frame with distinct provenance and zero spatial overlap',
    async (kind) => {
      const { s, drop, stored } = await open(() => new Promise((resolve) => setTimeout(resolve, 15)))
      let doc = s.boardDoc
      let frameName = 'Sleeves'
      if (kind === 'masonry') {
        const review = makeFrame('f-review', { name: 'Review', code: 'R2', left: 1100, top: 0, width: 640, height: 600, layout: 'masonry', columns: 2 })
        doc = { ...s.boardDoc, frames: [...s.boardDoc.frames, review] }
        await saveUpdatedBoard(s, doc, s.boardRev)
        frameName = 'Review'
      }
      const specs = [
        { agent: 'Alpha', model: 'Model-A', run: 'run-alpha', reason: 'First review drop', title: 'Alpha card' },
        { agent: 'Beta', model: 'Model-B', run: 'run-beta', reason: 'Second review drop', title: 'Beta card' },
        { agent: 'Gamma', model: 'Model-C', run: 'run-gamma', reason: 'Third review drop', title: 'Gamma card' },
      ]
      const answers = await Promise.all(
        specs.map(({ agent, model, run, reason, title }) =>
          drop({ frame: frameName, title, images: ['before.png'], model, reason }, { agent, run }),
        ),
      )
      for (const answer of answers) expect(answer.ok, words(answer)).toBe(true)
      const proposals = stored()
      expect(proposals).toHaveLength(3)
      const byRun = new Map(proposals.map((p) => [p.run, p]))
      for (const spec of specs) {
        expect(byRun.get(spec.run)).toMatchObject({
          author: { name: spec.agent },
          model: spec.model,
          run: spec.run,
          reason: spec.reason,
        })
      }

      const batch = resolvePendingBatch(doc, proposals, makeSizer(60))
      const placedBoxes = kind === 'freeform'
        ? batch.waiting
        : batch.proposals.flatMap((entry) =>
            [...entry.resolved.values()].map((item: ResolvedItem) => {
              if (item.kind !== 'add-text' && item.kind !== 'add-image') throw new Error(`unexpected item kind: ${item.kind}`)
              return docBoxOf(item.record, doc)
            }),
          )
      expect(placedBoxes).toHaveLength(6)
      for (const [i, a] of placedBoxes.entries()) {
        for (const b of placedBoxes.slice(i + 1)) {
          expect(a.left < b.right - 0.01 && b.left < a.right - 0.01 && a.top < b.bottom - 0.01 && b.top < a.bottom - 0.01).toBe(false)
        }
      }
    },
  )

  it('refuses corrupt image and video bytes cleanly without storing proposals or leaking assets', async () => {
    const { cwd, drop, stored, assets } = await open()
    fs.writeFileSync(path.join(cwd, 'corrupt.png'), 'not a png at all', 'utf8')
    fs.writeFileSync(path.join(cwd, 'corrupt.mp4'), Buffer.from('garbage bytes not an mp4 container'))
    const before = assets()

    const badImg = await drop({ images: ['corrupt.png'] })
    expect(badImg.ok).toBe(false)
    expect(words(badImg)).toContain('not an image Yuriful can add')

    const badVid = await drop({ videos: ['corrupt.mp4'] })
    expect(badVid.ok).toBe(false)
    expect(words(badVid)).toContain('Choose a valid MP4 or WebM video.')

    // Even a mix of a valid image alongside a corrupt video must leak zero files into assets/.
    const mixed = await drop({ images: ['before.png'], videos: ['corrupt.mp4'] })
    expect(mixed.ok).toBe(false)
    expect(stored()).toEqual([])
    expect(assets()).toEqual(before)
  })

  it('stores and serves desktop PNG previews, retains video assets, and enforces phone boundaries', async () => {
    const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const { s, drop, stored, assets } = await open()
    const answer = await drop(
      { frame: 'Sleeves', title: 'Preview check', note: 'Inspect video + PNGs', images: ['before.png'], videos: ['demo.mp4'], model: 'Opus', reason: 'Check desktop and phone boundaries' },
      { agent: 'Builder', run: 'run-boundary' },
    )
    expect(answer.ok, words(answer)).toBe(true)
    const [proposal] = stored()
    expect(proposal).toBeDefined()

    // 1. Stored .overview.png and .close.png exist beside the proposal JSON and serve valid PNG bytes to desktop.
    const propDir = proposalsDirOf(s.dir, s.boardId)
    for (const view of ['overview', 'close'] as const) {
      const diskPath = path.join(propDir, `${proposal!.id}.${view}.png`)
      expect(fs.existsSync(diskPath), diskPath).toBe(true)
      const diskBytes = fs.readFileSync(diskPath)
      expect(diskBytes.subarray(0, 8).equals(PNG_SIG)).toBe(true)

      const res = await fetch(`http://127.0.0.1:${s.port}/api/boards/${encodeURIComponent(s.boardFile)}/proposals/${encodeURIComponent(proposal!.id)}/preview/${view}`, {
        headers: { Authorization: `Bearer ${s.vault.token}` },
      })
      expect(res.status, view).toBe(200)
      expect(res.headers.get('content-type')).toBe('image/png')
      const body = Buffer.from(await res.arrayBuffer())
      expect(body.subarray(0, 8).equals(PNG_SIG)).toBe(true)
      expect(body.equals(diskBytes)).toBe(true)
    }

    // 2. Dropped video retains original video, poster, and extracted keyframes in assets/ and on the proposal row.
    const videoRow = proposal!.items.find((item) => item.kind === 'add-video')
    expect(videoRow).toBeDefined()
    if (!videoRow || videoRow.kind !== 'add-video') throw new Error('expected add-video row')
    expect(videoRow.posterAsset).toBeTruthy()
    expect(videoRow.keyframeAssets?.length).toBeGreaterThanOrEqual(1)
    const assetList = assets()
    const videoFile = findImageFile(videoRow.asset, assetList)
    const posterFile = findImageFile(videoRow.posterAsset, assetList)
    expect(videoFile).toBeTruthy()
    expect(posterFile).toBeTruthy()
    expect(fs.readFileSync(path.join(s.dir, 'assets', videoFile!)).equals(mp4)).toBe(true)
    expect(fs.readFileSync(path.join(s.dir, 'assets', posterFile!)).subarray(0, 8).equals(PNG_SIG)).toBe(true)
    for (const kf of videoRow.keyframeAssets!) {
      const kfFile = findImageFile(kf, assetList)
      expect(kfFile).toBeTruthy()
      expect(fs.readFileSync(path.join(s.dir, 'assets', kfFile!)).subarray(0, 8).equals(PNG_SIG)).toBe(true)
    }

    // 3. Phone requests can read the dropped proposal & provenance via /proposals, but are denied on desktop preview PNG routes.
    const host = 'studio.example.ts.net'
    const login = 'owner@example.org'
    const phoneIp = '100.64.1.4'
    const phoneHeaders = { Host: host, 'tailscale-user-login': login, 'x-forwarded-for': phoneIp, 'x-forwarded-proto': 'https' }
    const relay = macEditor(s.dir, { host, login, roleOf: async (ip): Promise<Role | undefined> => (ip === phoneIp ? 'phone' : undefined) }, new Map())
    relay.listen(0, '127.0.0.1')
    await once(relay, 'listening')
    const relayPort = (relay.address() as AddressInfo).port
    try {
      const listRes = await sendHttp(relayPort, 'GET', `/api/boards/${encodeURIComponent(s.boardFile)}/proposals`, phoneHeaders)
      expect(listRes.status).toBe(200)
      const listed = listRes.json!.proposals as Array<Record<string, unknown>>
      expect(listed).toHaveLength(1)
      expect(listed[0]).toMatchObject({
        id: proposal!.id,
        author: { name: 'Builder' },
        model: 'Opus',
        run: 'run-boundary',
        reason: 'Check desktop and phone boundaries',
      })
      expect((listed[0]!.items as unknown[]).length).toBe(3)

      for (const view of ['overview', 'close'] as const) {
        const denied = await sendHttp(
          relayPort,
          'GET',
          `/api/boards/${encodeURIComponent(s.boardFile)}/proposals/${encodeURIComponent(proposal!.id)}/preview/${view}`,
          phoneHeaders,
        )
        expect(denied.status, view).toBe(404)
      }
    } finally {
      relay.close()
      relay.closeAllConnections()
    }
  })

  it('applies eligible drops directly on an opted-in agent board while personal boards keep them waiting', async () => {
    const { s, cwd, drop, stored } = await open()
    const created = await s.vault.createAgentBoard({ ...s.boardDoc, title: 'Agent Study' }, 'Builder', 'Initial brief', 'run-create')
    if (!created.ok) throw new Error(created.error)
    const loadedAgent = await s.vault.load(created.file)
    if (loadedAgent.state !== 'ok') throw new Error(loadedAgent.state)
    const parsedAgent = readBoardFile(loadedAgent.text)
    if (!parsedAgent.ok) throw new Error(parsedAgent.detail)
    const agentBoardId = parsedAgent.meta.id

    const toggle = await apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(created.file)}/direct-edits`, { id: agentBoardId, enabled: true })
    expect(toggle.json).toEqual({ ok: true, directEdits: true })

    // Drop onto opted-in agent board: applies directly.
    const directAnswer = await proposeDrop(
      s.dir,
      { board: created.file, cwd, frame: 'Sleeves', title: 'Direct card', note: 'Applied immediately', images: ['before.png'], reason: 'Apply directly' },
      { agent: 'Builder', run: 'run-direct' },
    )
    expect(directAnswer.ok, words(directAnswer)).toBe(true)
    expect(words(directAnswer)).toContain(`Applied `)
    expect(words(directAnswer)).toContain('(applied)')
    const afterAgent = await s.vault.load(created.file)
    if (afterAgent.state !== 'ok') throw new Error(afterAgent.state)
    const parsedAfter = readBoardFile(afterAgent.text)
    if (!parsedAfter.ok) throw new Error(parsedAfter.detail)
    expect(parsedAfter.board.objects.some((o) => o.type === 'text' && o.text.includes('Applied immediately'))).toBe(true)
    expect(parsedAfter.board.objects.filter((o) => o.type === 'image')).toHaveLength(2)
    expect(readStoredProposals(s.dir, agentBoardId).every((p) => p.items.every((i) => i.outcome?.state === 'accepted'))).toBe(true)

    // Same drop onto personal board: waits as a pending proposal, board unchanged.
    const personalAnswer = await drop(
      { frame: 'Sleeves', title: 'Waiting card', note: 'Needs owner review', images: ['before.png'], reason: 'Wait for approval' },
      { agent: 'Builder', run: 'run-personal' },
    )
    expect(personalAnswer.ok, words(personalAnswer)).toBe(true)
    expect(words(personalAnswer)).toContain('waits on “Studio”')
    expect(await s.vault.load(s.boardFile)).toMatchObject({ rev: s.boardRev })
    expect(stored()).toHaveLength(1)
    expect(stored()[0]!.items.every((i) => i.outcome === undefined)).toBe(true)
  })
})

describe('proposeDrop: what it holds fast', () => {
  /** Another run of the same agent previews the file as it is now, and never submits. */
  const previewed = async (s: ProposalServer, ...wanted: object[]) => {
    for (const changes of [undefined, wanted]) {
      const seen = await callTool(s.dir, 'preview_proposal', { board: s.boardFile, ...(changes && { changes }) }, { agent: 'Command line' })
      expect(seen.isError, seen.text).toBe(false)
    }
  }

  it('submits the image it previewed when the file is replaced, also by one another run has a pass for', async () => {
    let dropping = false
    const { s, cwd, drop, stored, assets } = await open(async () => { if (dropping) fs.writeFileSync(file, makePng(99, 99)) })
    const file = path.join(cwd, 'before.png')
    fs.writeFileSync(file, makePng(99, 99))
    await previewed(s, { kind: 'add-image', file })
    fs.writeFileSync(file, makePng(30, 30))
    dropping = true
    const answer = await drop({ images: ['before.png'] })
    expect(answer.ok, words(answer)).toBe(true)
    expect(stored()).toMatchObject([{ items: [{ kind: 'add-image', sourceWidth: 30, sourceHeight: 30 }] }])
    const item = stored()[0]!.items[0]!
    const kept = item.kind === 'add-image' && findImageFile(item.asset, assets())
    expect(fs.readFileSync(path.join(s.dir, 'assets', kept as string)).equals(makePng(30, 30))).toBe(true)
  })

  it('submits the image and note it read at the start when both are replaced during the look', async () => {
    const { cwd, drop, stored } = await open(undefined, undefined, () => {
      fs.writeFileSync(path.join(cwd, 'before.png'), makePng(99, 99))
      fs.writeFileSync(path.join(cwd, 'NOTES.md'), 'Something else')
    })
    const answer = await drop({ images: ['before.png'], noteFile: 'NOTES.md' })
    expect(answer.ok, words(answer)).toBe(true)
    expect(stored()).toMatchObject([{ items: [{ words: '- Toolbar **wraps**\n- Focus ring kept\n' }, { sourceWidth: 90, sourceHeight: 50 }] }])
  })

  it.each([
    ['another video that has a pass', (file: string) => fs.writeFileSync(file, otherMp4)],
    ['something that is no video', (file: string) => fs.writeFileSync(file, 'garbage bytes, no container')],
    ['nothing', (file: string) => fs.rmSync(file)],
  ])('refuses a video replaced during the preview by %s', async (_what, replace) => {
    let dropping = false
    const { s, cwd, drop, stored, assets } = await open(async () => { if (dropping) replace(file) })
    const file = path.join(cwd, 'demo.mp4')
    fs.writeFileSync(file, otherMp4)
    await previewed(s, { kind: 'add-image', file: path.join(cwd, 'before.png') }, { kind: 'add-video', file })
    fs.writeFileSync(file, mp4)
    dropping = true
    const before = assets()
    const propose = vi.spyOn(s.vault, 'propose')
    expect(await drop({ images: ['before.png'], videos: ['demo.mp4'] })).toMatchObject({ ok: false, sentence: DRIFTED })
    expect(propose).not.toHaveBeenCalled()
    expect(stored()).toEqual([])
    await vi.waitFor(() => expect(assets()).toEqual(before))
  })

  it('refuses a video replaced before it is staged, and draws nothing of it', async () => {
    const { cwd, draw, drop, stored } = await open(undefined, undefined, () => fs.writeFileSync(path.join(cwd, 'demo.mp4'), otherMp4))
    expect(await drop({ videos: ['demo.mp4'] })).toMatchObject({ ok: false, sentence: DRIFTED })
    expect(draw).toHaveBeenCalledTimes(1)
    expect(stored()).toEqual([])
  })

  it('refuses a video whose end changes while it is uploaded, and keeps none of it', async () => {
    const { s, cwd, drop, stored, assets } = await open()
    const file = path.join(cwd, 'demo.mp4')
    const size = 32 * 1024 * 1024
    fs.truncateSync(file, size)
    const before = assets()
    const propose = vi.spyOn(s.vault, 'propose')
    const begin = s.vault.beginAssetStream.bind(s.vault)
    const begun = vi.spyOn(s.vault, 'beginAssetStream').mockImplementation(async () => {
      const fd = fs.openSync(file, 'r+')
      fs.writeSync(fd, 'x', size - 1)
      fs.closeSync(fd)
      return begin()
    })
    expect(await drop({ images: ['before.png'], videos: ['demo.mp4'] })).toMatchObject({ ok: false, sentence: DRIFTED })
    expect(begun).toHaveBeenCalledTimes(1)
    expect(propose).not.toHaveBeenCalled()
    expect(stored()).toEqual([])
    await vi.waitFor(() => expect(assets()).toEqual(before))
  })

  it.each([
    ['another board takes the file’s name', (s: ProposalServer) => fs.writeFileSync(path.join(s.dir, 'boards', s.boardFile), wholeSave({ ...makeSecondDoc(), title: 'Someone else’s' }, null, 'naky', 'board-other').text)],
    ['the board is saved', (s: ProposalServer) => saveUpdatedBoard(s, movedBoard(s), s.boardRev)],
    ['the board is gone', (s: ProposalServer) => fs.rmSync(path.join(s.dir, 'boards', s.boardFile))],
    ['the video is replaced', (_s: ProposalServer, cwd: string) => fs.writeFileSync(path.join(cwd, 'demo.mp4'), otherMp4)],
  ])('does not send its second attempt when %s first', async (_what, change) => {
    let rivals = 0
    const { s, cwd, drop, stored, assets } = await open(async (server) => { if (rivals++ === 0) await rival(server) })
    const before = assets()
    const propose = s.vault.propose.bind(s.vault)
    const errors: unknown[] = []
    vi.spyOn(s.vault, 'propose').mockImplementation(async (...args) => {
      const result = await propose(...args)
      if (!result.ok) {
        errors.push(result.error)
        await change(s, cwd)
      }
      return result
    })
    expect(await drop({ note: 'Findings', images: ['before.png'], videos: ['demo.mp4'] })).toMatchObject({ ok: false, sentence: DRIFTED })
    expect(errors).toEqual(['waiting-changed'])
    expect(stored().map((p) => p.author.name)).toEqual(['Rival'])
    expect(readStoredProposals(s.dir, 'board-other')).toEqual([])
    await vi.waitFor(() => expect(assets()).toEqual(before))
  })

  it.each([['different runs', ['run-1', 'run-2']], ['the same run', ['run-1', 'run-1']]])('stores both of two identical drops sent together from %s', async (_what, runs) => {
    // Both first previews are drawn before either drop goes on, so both passes are there at once.
    let arrived = 0
    let release = () => {}
    const both = new Promise<void>((resolve) => { release = resolve })
    const { drop, stored } = await open(async () => {
      if (++arrived === 2) release()
      await both
    })
    const answers = await Promise.all(runs.map((run) => drop({ note: 'Findings' }, { run })))
    for (const answer of answers) expect(answer.ok, words(answer)).toBe(true)
    expect(stored().map((p) => [p.author.name, p.run]).sort()).toEqual(runs.map((run) => ['Command line', run]))
  })

  it('refuses files past their limit before reading them, and a note that grows while it is read', async () => {
    const { cwd, draw, drop } = await open()
    fs.writeFileSync(path.join(cwd, 'huge.png'), makePng(4, 4))
    fs.truncateSync(path.join(cwd, 'huge.png'), 1024 ** 3)
    fs.writeFileSync(path.join(cwd, 'long.md'), 'x'.repeat(256 * 1024 + 1))
    const openFile = fs.promises.open.bind(fs.promises)
    const read: string[] = []
    let hideSize = false
    vi.spyOn(fs.promises, 'open').mockImplementation(async (file, ...rest) => {
      const handle = await openFile(file, ...rest)
      const stat = await handle.stat()
      if (hideSize) handle.stat = (async () => Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { size: 1 })) as typeof handle.stat
      const stream = handle.createReadStream.bind(handle)
      handle.createReadStream = (options) => {
        read.push(path.basename(String(file)))
        return stream(options)
      }
      return handle
    })
    expect(await drop({ images: ['huge.png'] })).toMatchObject({ ok: false, sentence: 'Drop up to 128 MB of images at a time.' })
    expect(await drop({ noteFile: 'long.md' })).toMatchObject({ ok: false, sentence: 'long.md is larger than the 256 KB a note can be.' })
    expect(read).toEqual([])
    hideSize = true
    expect(await drop({ noteFile: 'long.md' })).toMatchObject({ ok: false, sentence: 'long.md is larger than the 256 KB a note can be.' })
    expect(read).toEqual(['long.md'])
    expect(draw).not.toHaveBeenCalled()
  })

  it('sends once and keeps the image when the answer is lost after the proposal was stored', async () => {
    const { s, draw, drop, stored, assets } = await open()
    const propose = vi.spyOn(s.vault, 'propose')
    const writeHead = http.ServerResponse.prototype.writeHead
    let lost = 0
    vi.spyOn(http.ServerResponse.prototype, 'writeHead').mockImplementation(function (this: http.ServerResponse, ...args: unknown[]) {
      if (args[0] === 201) {
        lost++
        expect(stored()).toHaveLength(1)
        this.destroy()
        return this
      }
      return Reflect.apply(writeHead, this, args) as http.ServerResponse
    })
    expect((await drop({ note: 'Findings', images: ['before.png'] })).ok).toBe(false)
    expect(lost).toBe(1)
    expect(propose).toHaveBeenCalledTimes(1)
    expect(draw).toHaveBeenCalledTimes(2)
    expect(stored()).toHaveLength(1)
    const item = stored()[0]!.items[1]!
    const kept = item.kind === 'add-image' && findImageFile(item.asset, assets())
    expect(fs.readFileSync(path.join(s.dir, 'assets', kept as string)).equals(makePng(90, 50))).toBe(true)
  })
})

describe('proposeDrop for a remote caller', () => {
  /** A clip of several read chunks, no two alike, so that one read from the wrong place is noticed. */
  const longMp4 = Buffer.concat([mp4.subarray(0, 12), Buffer.from(Uint32Array.from({ length: 75_000 }, (_, i) => i).buffer)])

  /** A video as the Mac link holds one: an open temporary file, here one of the project folder. */
  async function attachedVideo(cwd: string, bytes = longMp4) {
    const file = path.join(cwd, 'received.tmp')
    fs.writeFileSync(file, bytes)
    const handle = await fs.promises.open(file, 'r')
    const dispose = vi.fn(() => handle.close())
    return { name: 'Surf.mp4', type: 'video/mp4', handle, dispose } satisfies VideoUpload
  }
  const attachedImages = () => macImages([{ name: 'Study 1.png', base64: makePng(70, 40).toString('base64') }])

  it('sends the same open video again on each attempt, and leaves it open', async () => {
    let renders = 0
    const { s, draw, cwd, drop, stored, assets } = await open(async (server) => { if (++renders < 3) await rival(server) })
    const video = await attachedVideo(cwd)
    try {
      const answer = await drop(
        { title: 'Surf', images: ['mac-1', 'mac-1'], videos: ['upload-1'] },
        { agent: 'Mac', run: 'run-mac', remote: true, uploads: attachedImages(), videoUploads: new Map([['upload-1', video]]) },
      )
      expect(answer.ok, words(answer)).toBe(true)
      expect(draw).toHaveBeenCalledTimes(6)
      const proposal = stored().find((p) => p.author.name === 'Mac')!
      expect(proposal).toMatchObject({ run: 'run-mac', items: [
        { kind: 'add-text', words: '## Surf' }, { kind: 'add-image', sourceWidth: 70 }, { kind: 'add-image', sourceWidth: 70 }, { kind: 'add-video' },
      ] })
      const clip = proposal.items[3]!
      const kept = clip.kind === 'add-video' && findImageFile(clip.asset, assets())
      expect(kept).toContain('Surf')
      expect(fs.readFileSync(path.join(s.dir, 'assets', kept as string)).equals(longMp4)).toBe(true)
      expect(video.dispose).not.toHaveBeenCalled()
      expect((await video.handle.stat()).size).toBe(longMp4.length)
    } finally { await video.dispose() }
  })

  it('refuses a video whose bytes change between two attempts', async () => {
    let renders = 0
    const { cwd, drop, stored, assets } = await open(async (server) => {
      if (++renders > 1) return
      await rival(server)
      fs.writeFileSync(path.join(cwd, 'received.tmp'), otherMp4)
    })
    const before = assets()
    const video = await attachedVideo(cwd)
    try {
      expect(await drop({ videos: ['upload-1'] }, { remote: true, videoUploads: new Map([['upload-1', video]]) })).toMatchObject({ ok: false, sentence: DRIFTED })
      expect(stored().map((p) => p.author.name)).toEqual(['Rival'])
      await vi.waitFor(() => expect(assets()).toEqual(before))
    } finally { await video.dispose() }
  })

  it('refuses what is not attached without looking for it on this computer', async () => {
    const { cwd, draw, drop, stored } = await open()
    const image = path.join(cwd, 'before.png')
    const clip = path.join(cwd, 'demo.mp4')
    const touched = [
      vi.spyOn(fs.promises, 'open'), vi.spyOn(fs.promises, 'stat'), vi.spyOn(fs, 'readFileSync'), vi.spyOn(fs, 'openSync'),
      vi.spyOn(fs, 'statSync'), vi.spyOn(fs, 'lstatSync'), vi.spyOn(fs, 'existsSync'),
    ]
    const uploads = attachedImages()
    for (const [input, sentence] of [
      [{ images: [image] }, IMAGE_NOT_ATTACHED],
      [{ images: ['before.png'] }, IMAGE_NOT_ATTACHED],
      [{ images: ['mac-1', 'mac-2'] }, IMAGE_NOT_ATTACHED],
      [{ images: ['mac-1'], videos: [clip] }, VIDEO_NOT_ATTACHED],
      [{ videos: ['demo.mp4'] }, VIDEO_NOT_ATTACHED],
      [{ videos: Array.from({ length: 21 }, (_, i) => String(i)) }, 'Drop up to 20 videos at a time.'],
      [{ noteFile: path.join(cwd, 'NOTES.md') }, 'Remote drops cannot read files on the host computer.'],
    ] as const) {
      expect(await drop(input, { remote: true, uploads })).toEqual({ ok: false, sentence })
    }
    for (const spy of touched) for (const [given] of spy.mock.calls) expect(String(given)).not.toMatch(/before\.png|demo\.mp4|NOTES\.md|mac-\d/)
    expect(draw).not.toHaveBeenCalled()
    expect(stored()).toEqual([])
  })

  it.each([
    ['boards', ['Yuriful could not send this update.', 'Yuriful could not preview this proposal.', 'Yuriful could not take the proposal.']],
    // The running Yuriful is what fails here, and its answer is what must not be passed on.
    ['assets', ['Yuriful could not send this update.', 'Yuriful could not preview this proposal.']],
  ])('says nothing of this computer when %s cannot be read', async (name, sentences) => {
    const { s, draw, cwd, drop, stored } = await open()
    const blocked = path.join(s.dir, name)
    const readdir = fs.readdirSync
    let armed = false
    vi.spyOn(fs, 'readdirSync').mockImplementation(((dir: fs.PathLike, ...rest: unknown[]) => {
      if (armed && path.resolve(String(dir)) === blocked) throw Object.assign(new Error(`EACCES: permission denied, scandir '${blocked}'`), { code: 'EACCES' })
      return Reflect.apply(readdir, fs, [dir, ...rest])
    }) as typeof fs.readdirSync)
    const image = path.join(cwd, 'before.png')
    const attempts = (who: Proposer) => [
      () => drop({ note: 'x', images: [who.remote ? 'mac-1' : image] }, who),
      () => previewProposal(s.dir, { board: s.boardFile }, who),
      ...(name === 'boards' ? [() => proposeChanges(s.dir, { board: s.boardFile, changes: [{ kind: 'add-text', words: 'x' }], reason: 'x' }, who)] : []),
    ]
    const refusals = async (who: Proposer) => {
      const found: string[] = []
      for (const attempt of attempts(who)) {
        armed = true
        const answer = await attempt()
        armed = false
        expect(answer.ok).toBe(false)
        found.push(words(answer))
      }
      return found
    }
    const remote = await refusals({ agent: 'Mac', remote: true, uploads: attachedImages() })
    expect(remote).toEqual(sentences)
    // Someone at this computer is told all of it.
    for (const sentence of await refusals({ agent: 'Local' })) expect(sentence).toContain(blocked)
    expect(draw).not.toHaveBeenCalled()
    expect(stored()).toEqual([])
  })

  it.each([
    ['taken', {}, false],
    ['refused for another argument', { title: 5 }, true],
    ['refused for a file', { images: ['nowhere.png'] }, true],
  ])('claims each video once and disposes of it when the call is %s', async (_what, extra, isError) => {
    const { s, cwd, stored } = await open()
    const video = await attachedVideo(cwd)
    const takeVideo = vi.fn((id: string) => (id === 'upload-1' ? video : undefined))
    const result = await callTool(s.dir, 'propose_drop', { board: 'Studio', videos: ['upload-1', 'upload-1'], ...extra }, { agent: 'Mac', remote: true, takeVideo })
    expect(result.isError, result.text).toBe(isError)
    expect(takeVideo.mock.calls).toEqual([['upload-1']])
    expect(video.dispose).toHaveBeenCalledTimes(1)
    expect(stored().map((p) => p.items.length)).toEqual(isError ? [] : [2])
  })
})

describe('propose_drop', () => {
  it('shortens a client’s own name as the other tools do', async () => {
    const { s, stored } = await open()
    const long = 'Codex desktop client for a very long project name'
    for (const agent of [long, 'x'.repeat(200), 'Café  client']) expect(await callTool(s.dir, 'propose_drop', { board: 'Studio', note: 'x' }, { agent, run: 'session-1' })).toMatchObject({ isError: false })
    expect(stored().map((p) => p.author.name).sort()).toEqual(['Caf client', long.slice(0, 40).trim(), 'x'.repeat(40)])
  })

  it('sends the session’s run unless given one, and hands back the pictures of a refusal', async () => {
    const checks = { refusals: [] as string[], warnings: [] as string[] }
    const { s, cwd, stored } = await open(undefined, checks)
    const call = (args: object, context = {}) => callTool(s.dir, 'propose_drop', { board: 'Studio', ...args }, { agent: 'Codex', run: 'session-1', ...context })
    expect(await call({ images: [path.join(cwd, 'before.png')], title: 'Toolbar', frame: 'Sleeves' })).toMatchObject({ isError: false })
    expect(await call({ note: 'Second', run: 'task-9' })).toMatchObject({ isError: false })
    expect(stored().map((p) => [p.author.name, p.run, p.items.length]).sort()).toEqual([['Codex', 'session-1', 2], ['Codex', 'task-9', 1]])
    expect((await call({ note: 'x', run: 'no spaces' })).text).toContain('A run is named')
    expect((await call({ images: 'before.png' })).text).toContain('“images” of propose_drop must be a list of paths to images on this computer.')
    expect((await call({ images: [1] })).isError).toBe(true)
    expect(await call({ images: [path.join(cwd, 'before.png')] }, { remote: true })).toMatchObject({ isError: true, text: expect.stringContaining(IMAGE_NOT_ATTACHED) })
    checks.refusals = ['Text runs past its frame.']
    expect(await call({ note: 'x' })).toMatchObject({ isError: true, stills: [{ label: 'Overview' }, { label: 'Close view' }] })
    expect(stored()).toHaveLength(2)
  })

  it('still answers an ordinary proposal refused for room in the words it had', async () => {
    const { s } = await open()
    const tool = (name: string, args: object) => callTool(s.dir, name, { board: s.boardFile, ...args }, { agent: 'Codex' })
    const changes = [{ kind: 'add-text', words: 'Mine' }]
    await tool('preview_proposal', {})
    await tool('preview_proposal', { changes })
    await rival(s)
    const refused = await tool('propose_changes', { reason: 'x', changes })
    expect(refused.isError).toBe(true)
    expect(Object.keys(refused).sort()).toEqual(['isError', 'text'])
    expect(refused.text).toMatch(/Preview them again\.$/)
  })
})

