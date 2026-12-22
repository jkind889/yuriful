// @vitest-environment node
/// <reference types="node" />
/**
 * Rule L7 of the Slice 6 plan (docs/agent-canvas-slice-6-plan.md; spec rule 33): frame pictures saved
 * with a board under `.yuriful/previews/<boardId>/`, through `PUT /api/boards/<file>/previews/<frameId>`
 * under rule 28, and read back without writing anything by the offline readers of `previews.ts`.
 *
 * Mounts `createVaultHandler(vault)` on a bare Node `http` server on `127.0.0.1:0` against a temporary
 * folder per test, as `findRoute.rules.test.ts` does.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BoardState } from '../src/model/ops.ts'
import type { FrameRecord } from '../src/model/types.ts'
import { NEW_BOARD, PREVIEW_DRAWING, PREVIEW_DRAWING_HEADER, PREVIEW_REVISION_HEADER, PREVIEW_UPDATED_HEADER, PREVIEW_UPLOAD_LIMIT, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import type { SaveAnswer } from '../src/persistence/vaultApi.ts'
import { HttpBoardStore } from '../src/persistence/httpBoardStore.ts'
import { createViewStore } from '../src/persistence/viewStore.ts'
import { createVaultHandler, vaultKey } from './handler.ts'
import { pictureInfo, previewDir, previewIdRefusal, previewStem, prunePreviews, readPreview, readPreviewIndex } from './previews.ts'
import { removeDir, sha, tempDir, wholeSave } from './testing.ts'
import { Vault } from './vault.ts'

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0)
const BOARD_ID = 'board-previews-1'

/** The vault folder, alone in `parent`, so a write outside it can be seen. */
let parent: string
let dir: string
let vault: Vault
let server: http.Server
let port: number

beforeEach(async () => {
  parent = tempDir('yuriful-previews-')
  dir = path.join(parent, 'vault')
  vault = await Vault.open(dir, { device: 'naky', busyWaitMs: 200, now: () => NOW })
  const handler = createVaultHandler(vault)
  server = http.createServer((req, res) => handler(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterEach(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
  vault.close()
  removeDir(parent)
})

interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  body: Buffer
  json: Record<string, unknown> | null
}

function send(method: string, target: string, headers: Record<string, string> = {}, body?: Buffer): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: target, method, headers: { Host: `127.0.0.1:${port}`, ...headers, ...(body && { 'Content-Length': String(body.length) }) } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const all = Buffer.concat(chunks)
          let json: Record<string, unknown> | null = null
          try {
            json = JSON.parse(all.toString('utf8')) as Record<string, unknown>
          } catch {
            /* a picture */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: all, json })
        })
      },
    )
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

const auth = () => ({ Authorization: `Bearer ${vault.token}` })

// ---- pictures ------------------------------------------------------------------------------------

/** A WebP header of the extended kind (`VP8X`), padded to `size` bytes. */
function webp(width: number, height: number, size = 64): Buffer {
  const b = Buffer.alloc(Math.max(size, 30))
  b.write('RIFF', 0, 'latin1')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WEBPVP8X', 8, 'latin1')
  b.writeUInt32LE(10, 16)
  b.writeUIntLE(width - 1, 24, 3)
  b.writeUIntLE(height - 1, 27, 3)
  return b
}

function webpLossy(width: number, height: number): Buffer {
  const b = Buffer.alloc(40)
  b.write('RIFF', 0, 'latin1')
  b.writeUInt32LE(32, 4)
  b.write('WEBPVP8 ', 8, 'latin1')
  b.set([0x9d, 0x01, 0x2a], 23)
  b.writeUInt16LE(width, 26)
  b.writeUInt16LE(height, 28)
  return b
}

function webpLossless(width: number, height: number): Buffer {
  const b = Buffer.alloc(40)
  b.write('RIFF', 0, 'latin1')
  b.writeUInt32LE(32, 4)
  b.write('WEBPVP8L', 8, 'latin1')
  b[20] = 0x2f
  b.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21)
  return b
}

function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(45)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'latin1')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])

// ---- boards --------------------------------------------------------------------------------------

const frame = (id: string, left = 0): FrameRecord => ({ id, name: `Frame ${id}`, left, top: 0, width: 400, height: 300 })
const boardWith = (frames: FrameRecord[], title = 'Pictures board'): BoardState => ({ title, frames, objects: [] })

/** Saves `state` as a whole board; the first save makes the board. */
async function save(state: BoardState, base: { file: string; rev: string } | null): Promise<{ file: string; rev: string }> {
  const req = wholeSave(state, base?.rev ?? null, 'naky', BOARD_ID)
  const answer: SaveAnswer = await vault.save(base?.file ?? NEW_BOARD, { ...req, id: BOARD_ID })
  if (!answer.ok) throw new Error(`save refused: ${JSON.stringify(answer)}`)
  return { file: answer.file, rev: answer.rev }
}

const previewPath = (file: string, frameId: string, id = BOARD_ID) => `/api/boards/${encodeURIComponent(file)}/previews/${encodeURIComponent(frameId)}?id=${encodeURIComponent(id)}`
const put = (file: string, frameId: string, bytes: Buffer, headers: Record<string, string> = {}) =>
  send('PUT', previewPath(file, frameId), { ...auth(), 'Content-Type': 'image/webp', ...headers }, bytes)

/** Every file under the folder, with its bytes' hash: nothing written means this is unchanged. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const name of fs.readdirSync(d)) {
      const full = path.join(d, name)
      if (fs.statSync(full).isDirectory()) walk(full)
      else out[path.relative(root, full)] = sha(fs.readFileSync(full))
    }
  }
  walk(root)
  return out
}

const previewsRoot = () => path.join(dir, '.yuriful', 'previews')

// ---- the rules -----------------------------------------------------------------------------------

describe('L7: preview ids and file names', () => {
  it('refuses any id that could leave the board’s folder or is not a plain id', () => {
    for (const bad of ['', '.', '..', '../x', '..\\x', 'a/b', 'a\\b', 'a b', 'é', 'a.webp', 'x'.repeat(129), 'C:x', '%2e%2e']) {
      expect(previewIdRefusal(bad), bad).not.toBeNull()
    }
    for (const good of ['3f1c2b7e-1d2a-4c55-9a8b-0a1b2c3d4e5f', 'o_lq3k9_ab12cd34', 'frame-a', 'Frame_A', 'x'.repeat(128)]) {
      expect(previewIdRefusal(good), good).toBeNull()
    }
  })

  it('keeps a lower-case id as its file name; ids that differ only in case get different names', () => {
    expect(previewStem('frame-a')).toBe('frame-a')
    expect(previewStem('Frame-A')).toMatch(/^frame-a~[0-9a-f]{12}$/)
    expect(new Set([previewStem('frame-a'), previewStem('Frame-A'), previewStem('FRAME-A')]).size).toBe(3)
  })

  it('reads the kind and size of WebP (all three forms) and PNG pictures, and nothing else', () => {
    expect(pictureInfo(webp(800, 600))).toEqual({ type: 'image/webp', width: 800, height: 600 })
    expect(pictureInfo(webpLossy(320, 200))).toEqual({ type: 'image/webp', width: 320, height: 200 })
    expect(pictureInfo(webpLossless(1600, 1199))).toEqual({ type: 'image/webp', width: 1600, height: 1199 })
    expect(pictureInfo(png(640, 480))).toEqual({ type: 'image/png', width: 640, height: 480 })
    expect(pictureInfo(JPEG)).toBeNull()
    expect(pictureInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>    '))).toBeNull()
    expect(pictureInfo(webp(800, 600).subarray(0, 20))).toBeNull()
  })
})

describe('L7: PUT /api/boards/<file>/previews/<frameId>', () => {
  it('stores the picture as <frameId>.webp and records it in index.json with its revision, time and size', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    const bytes = webp(800, 600)
    const res = await put(b.file, 'frame-a', bytes, { [PREVIEW_REVISION_HEADER]: b.rev })
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ ok: true, file: 'frame-a.webp', width: 800, height: 600, updatedAt: NOW })

    const folder = path.join(previewsRoot(), BOARD_ID)
    expect(fs.readFileSync(path.join(folder, 'frame-a.webp')).equals(bytes)).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'index.json'), 'utf8'))).toEqual({
      'frame-a': { file: 'frame-a.webp', updatedAt: NOW, revision: b.rev, width: 800, height: 600 },
    })
    // No temporary file is left beside them.
    expect(fs.readdirSync(folder).sort()).toEqual(['frame-a.webp', 'index.json'])
  })

  it('records an empty revision when the tab sends none, and GET gives the picture back with its time and revision', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    expect((await put(b.file, 'frame-a', png(200, 100), { 'Content-Type': 'image/png' })).status).toBe(200)
    expect(readPreviewIndex(dir, BOARD_ID)['frame-a']).toEqual({ file: 'frame-a.png', updatedAt: NOW, revision: '', width: 200, height: 100 })

    const got = await send('GET', previewPath(b.file, 'frame-a'), auth())
    expect(got.status).toBe(200)
    expect(got.headers['content-type']).toBe('image/png')
    expect(got.headers[PREVIEW_UPDATED_HEADER.toLowerCase()]).toBe(String(NOW))
    expect(got.headers[PREVIEW_REVISION_HEADER.toLowerCase()]).toBe('')
    expect(got.body.equals(png(200, 100))).toBe(true)
    expect((await send('GET', previewPath(b.file, 'frame-b'), auth())).status).toBe(404)
  })

  it('a new picture replaces the old one; a WebP after a PNG removes the PNG', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    await put(b.file, 'frame-a', png(200, 100), { 'Content-Type': 'image/png' })
    expect((await put(b.file, 'frame-a', webp(400, 300), { [PREVIEW_REVISION_HEADER]: b.rev })).status).toBe(200)
    expect(fs.readdirSync(path.join(previewsRoot(), BOARD_ID)).sort()).toEqual(['frame-a.webp', 'index.json'])
    expect(readPreview(dir, BOARD_ID, 'frame-a')?.entry).toEqual({ file: 'frame-a.webp', updatedAt: NOW, revision: b.rev, width: 400, height: 300 })
  })

  it('rule 28: a request without the token, from another origin, or for another folder is refused and writes nothing', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    const before = snapshot(dir)
    const target = previewPath(b.file, 'frame-a')
    const bytes = webp(10, 10)
    expect((await send('PUT', target, { 'Content-Type': 'image/webp' }, bytes)).status).toBe(401)
    expect((await send('PUT', target, { ...auth(), 'Content-Type': 'image/webp', Origin: 'http://evil.example' }, bytes)).status).toBe(403)
    expect((await send('PUT', target, { ...auth(), 'Content-Type': 'image/webp', [VAULT_HEADER]: 'f'.repeat(32) }, bytes)).status).toBe(409)
    expect((await send('GET', target, {})).status).toBe(401)
    expect(snapshot(dir)).toEqual(before)
    // The right key is answered.
    const key = vaultKey(dir, vault.token)
    expect((await send('PUT', target, { ...auth(), 'Content-Type': 'image/webp', [VAULT_HEADER]: key }, bytes)).status).toBe(200)
  })

  it('refuses a frame id or board name that tries to leave the folder, and writes nothing anywhere', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    const before = snapshot(dir)
    const outside = snapshot(parent)
    for (const frameId of ['..%2F..%2Fevil', '%2E%2E', '..%5Cevil', 'frame-a.webp', '%00', '%E0%A4%A']) {
      const res = await send('PUT', `/api/boards/${encodeURIComponent(b.file)}/previews/${frameId}?id=${BOARD_ID}`, { ...auth(), 'Content-Type': 'image/webp' }, webp(10, 10))
      // `%2E%2E` is a dot segment to the address parser: the path loses a segment and no route that writes is reached.
      expect(res.status, frameId).toBe(frameId === '%2E%2E' ? 405 : 400)
    }
    const res = await send('PUT', `/api/boards/..%2F..%2Fx.board.jsonl/previews/frame-a?id=${BOARD_ID}`, { ...auth(), 'Content-Type': 'image/webp' }, webp(10, 10))
    expect(res.status).toBe(400)
    expect(snapshot(dir)).toEqual(before)
    expect(snapshot(parent)).toEqual(outside)
  })

  it('takes only WebP or PNG, sent as what it is', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    const before = snapshot(dir)
    expect((await put(b.file, 'frame-a', webp(10, 10), { 'Content-Type': 'text/plain' })).status).toBe(415)
    expect((await put(b.file, 'frame-a', png(10, 10))).status).toBe(415) // a PNG sent as image/webp
    expect((await put(b.file, 'frame-a', JPEG, { 'Content-Type': 'image/png' })).status).toBe(415)
    expect((await put(b.file, 'frame-a', webp(10, 10), { [PREVIEW_REVISION_HEADER]: '../../x' })).status).toBe(400)
    expect(snapshot(dir)).toEqual(before)
  })

  it('takes a picture of up to 16 MB and refuses a larger one with 413, writing nothing', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    expect(PREVIEW_UPLOAD_LIMIT).toBe(16 * 1024 * 1024)
    const before = snapshot(dir)
    const over = await put(b.file, 'frame-a', webp(10, 10, PREVIEW_UPLOAD_LIMIT + 1))
    expect(over.status).toBe(413)
    expect(snapshot(dir)).toEqual(before)
    expect((await put(b.file, 'frame-a', webp(10, 10, PREVIEW_UPLOAD_LIMIT))).status).toBe(200)
  })

  it('refuses a picture of a frame the board does not hold (404), so a picture never outlives its frame', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    const before = snapshot(dir)
    const res = await put(b.file, 'frame-gone', webp(10, 10))
    expect(res.status).toBe(404)
    expect(res.json).toMatchObject({ ok: false, error: 'no-frame' })
    expect(snapshot(dir)).toEqual(before)
  })

  it('follows the board by its id when its file was renamed by a save', async () => {
    const first = await save(boardWith([frame('frame-a')], 'Before'), null)
    const renamed = await save(boardWith([frame('frame-a')], 'After'), first)
    expect(renamed.file).not.toBe(first.file)
    expect((await put(first.file, 'frame-a', webp(10, 10))).status).toBe(200)
    expect(readPreviewIndex(dir, BOARD_ID)['frame-a']?.file).toBe('frame-a.webp')
  })
})

describe('L7: pictures of removed frames and deleted boards are cleaned up', () => {
  it('a save that removes a frame removes its picture and index entry; other frames keep theirs', async () => {
    const b = await save(boardWith([frame('frame-a'), frame('frame-b', 500)]), null)
    await put(b.file, 'frame-a', webp(10, 10))
    await put(b.file, 'frame-b', png(10, 10), { 'Content-Type': 'image/png' })
    await save(boardWith([frame('frame-b', 500)]), b)
    expect(Object.keys(readPreviewIndex(dir, BOARD_ID))).toEqual(['frame-b'])
    expect(fs.readdirSync(path.join(previewsRoot(), BOARD_ID)).sort()).toEqual(['frame-b.png', 'index.json'])
  })

  it('a save that keeps every frame writes nothing in the previews folder', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    await put(b.file, 'frame-a', webp(10, 10))
    const before = snapshot(previewsRoot())
    await save(boardWith([{ ...frame('frame-a'), name: 'Renamed' }]), b)
    expect(snapshot(previewsRoot())).toEqual(before)
  })

  it('deleting a board removes its preview folder; restoring it does not bring the pictures back', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    await put(b.file, 'frame-a', webp(10, 10))
    expect(fs.existsSync(path.join(previewsRoot(), BOARD_ID))).toBe(true)
    const deleted = await vault.delete(b.file, BOARD_ID)
    expect(deleted.ok).toBe(true)
    expect(fs.existsSync(path.join(previewsRoot(), BOARD_ID))).toBe(false)
    if (!deleted.ok) return
    expect((await vault.restore(deleted.file)).ok).toBe(true)
    expect(fs.existsSync(path.join(previewsRoot(), BOARD_ID))).toBe(false)
  })
})

describe('pictures an earlier version of the drawing code made', () => {
  it('loading a board names them, and only them, until each is replaced; it writes nothing', async () => {
    const b = await save(boardWith([frame('old'), frame('older'), frame('new'), frame('none')]), null)
    const outdated = async () => {
      const answer = await vault.load(b.file)
      return answer.state === 'ok' ? answer.outdatedPictures : answer.state
    }
    expect(await outdated()).toBeUndefined()
    await put(b.file, 'old', png(10, 10), { 'Content-Type': 'image/png' })
    await put(b.file, 'older', webp(10, 10), { [PREVIEW_DRAWING_HEADER]: String(PREVIEW_DRAWING - 1) })
    await put(b.file, 'new', webp(10, 10), { [PREVIEW_DRAWING_HEADER]: String(PREVIEW_DRAWING) })
    const before = snapshot(dir)
    expect(await outdated()).toEqual(['old', 'older'])
    expect(snapshot(dir)).toEqual(before)

    await put(b.file, 'old', webp(10, 10), { [PREVIEW_DRAWING_HEADER]: String(PREVIEW_DRAWING) })
    expect(await outdated()).toEqual(['older'])
    // A tab still running an earlier build puts an old picture back: outdated again.
    await put(b.file, 'new', webp(10, 10))
    expect(await outdated()).toEqual(['older', 'new'])
  })

  it('a number that is not one is taken as none', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    for (const bad of ['two', '-1', '0', '2.5']) {
      expect((await put(b.file, 'frame-a', webp(10, 10), { [PREVIEW_DRAWING_HEADER]: bad })).status).toBe(200)
      expect(readPreviewIndex(dir, BOARD_ID)['frame-a'], bad).not.toHaveProperty('drawing')
    }
  })
})

describe('L7: the offline readers write nothing', () => {
  it('reads index and picture straight from disk, without a running vault, leaving the folder as it was', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    await put(b.file, 'frame-a', webp(64, 48), { [PREVIEW_REVISION_HEADER]: b.rev })
    const before = snapshot(dir)
    expect(readPreviewIndex(dir, BOARD_ID)).toEqual({ 'frame-a': { file: 'frame-a.webp', updatedAt: NOW, revision: b.rev, width: 64, height: 48 } })
    expect(readPreview(dir, BOARD_ID, 'frame-a')?.bytes.equals(webp(64, 48))).toBe(true)
    expect(readPreview(dir, BOARD_ID, 'frame-none')).toBeNull()
    expect(readPreviewIndex(dir, 'no-such-board')).toEqual({})
    expect(readPreview(dir, '../..', 'frame-a')).toBeNull()
    expect(snapshot(dir)).toEqual(before)
  })

  it('leaves out index entries not in the form Yuriful writes, a file outside the folder included', () => {
    const folder = previewDir(dir, BOARD_ID)
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(dir, 'secret.webp'), webp(5, 5))
    fs.writeFileSync(path.join(folder, 'ok.webp'), webp(5, 5))
    fs.writeFileSync(
      path.join(folder, 'index.json'),
      JSON.stringify({
        ok: { file: 'ok.webp', updatedAt: 1, revision: '', width: 5, height: 5 },
        escape: { file: '../../secret.webp', updatedAt: 1, revision: '', width: 5, height: 5 },
        wrong: { file: 'wrong.webp', updatedAt: 'yesterday', revision: '', width: 5, height: 5 },
        '../bad': { file: 'bad.webp', updatedAt: 1, revision: '', width: 5, height: 5 },
      }).replace(/}$/, ',"__proto__":{"file":"proto.webp","updatedAt":1,"revision":"","width":5,"height":5}}'),
    )
    const index = readPreviewIndex(dir, BOARD_ID)
    // `__proto__` is a plain id: kept as an entry of its own, never as the index's prototype.
    expect(Object.keys(index).sort()).toEqual(['__proto__', 'ok'])
    expect(Object.getPrototypeOf(index)).toBeNull()
    expect(readPreview(dir, BOARD_ID, 'escape')).toBeNull()
    fs.writeFileSync(path.join(folder, 'index.json'), 'not json')
    expect(readPreviewIndex(dir, BOARD_ID)).toEqual({})
  })

  it('prunePreviews never throws, even on an index it cannot read', async () => {
    const folder = previewDir(dir, BOARD_ID)
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'index.json'), '{')
    await expect(prunePreviews(dir, BOARD_ID, new Set(), { owner: 'naky', waitMs: 0 })).resolves.toBeUndefined()
    await expect(prunePreviews(dir, '../..', new Set(), { owner: 'naky', waitMs: 0 })).resolves.toBeUndefined()
  })
})

describe('L7: the tab’s store sends a frame picture to the route', () => {
  it('HttpBoardStore.saveFramePreview stores the picture for the board it holds, with the revision', async () => {
    const b = await save(boardWith([frame('frame-a')]), null)
    const store = new HttpBoardStore({ baseUrl: `http://127.0.0.1:${port}`, token: vault.token, board: b.file, views: createViewStore(() => undefined) })
    expect(await store.load()).not.toBeNull()
    await store.saveFramePreview('frame-a', new Blob([new Uint8Array(webp(320, 160))], { type: 'image/webp' }), b.rev)
    expect(readPreview(dir, BOARD_ID, 'frame-a')?.entry).toEqual({ file: 'frame-a.webp', updatedAt: NOW, revision: b.rev, width: 320, height: 160, drawing: PREVIEW_DRAWING })
    await expect(store.saveFramePreview('frame-gone', new Blob([new Uint8Array(webp(10, 10))], { type: 'image/webp' }), b.rev)).rejects.toThrow(/404/)
  })
})
