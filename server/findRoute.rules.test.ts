// @vitest-environment node
/// <reference types="node" />
/**
 * Rules for `GET /api/find?q=<words>` (agent canvas Slice 4 step 4e:
 * docs/agent-canvas-slice-4-plan.md, rules R24, R30, R42, R44, "Settled before the tests of 4e
 * were written" point 1 and "For the tests"; Slice 2 rule 28).
 *
 * Mounts `createVaultHandler(vault)` on a bare Node `http` server on `127.0.0.1:0` (as
 * `server/handler.test.ts` does) against a temporary folder per test.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { referencedAssetIds } from '../src/model/doc.ts'
import { findIn } from '../src/model/reading/find.ts'
import type { Hit } from '../src/model/reading/find.ts'
import { readingOrderOf } from '../src/model/reading/order.ts'
import { assertExactBoxes } from '../src/model/reading/order.testkit.ts'
import { ORDER_BOARD_ASSETS, ORDER_BOARD_CARDS, ORDER_BOARD_FILE, orderBoardDoc } from '../src/model/reading/orderSurfaces.testkit.ts'
import { makeCaption, makeDoc, makeFrame, makeImage, makeText } from '../src/model/reading/reading.testkit.ts'
import type { BoardDoc } from '../src/model/types.ts'
import { findImageFiles, imageFileName } from '../src/model/vaultNames.ts'
import { VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { createVaultHandler } from './handler.ts'
import { snapshotFolderWithMtimes, writeRawBoardFile, writeVaultAsset, writeVaultBoard } from './readingCommand.testkit.ts'
import { removeDir, tempDir } from './testing.ts'
import { Vault } from './vault.ts'

interface FindResponse {
  ok: true
  hits: Hit[]
  more: boolean
  notSearched: string[]
}

let dir: string
let vault: Vault
let server: http.Server
let port: number

beforeEach(async () => {
  dir = tempDir('yuriful-find-route-')
  vault = await Vault.open(dir, { device: 'naky', busyWaitMs: 200 })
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
  removeDir(dir)
})

function send(
  method: string,
  target: string,
  headers: Record<string, string> = {},
  body?: string | Buffer,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; json: Record<string, unknown> | null; text: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(body)
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: target,
        method,
        headers: { Host: `127.0.0.1:${port}`, ...headers, ...(data && { 'Content-Length': String(data.length) }) },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json: Record<string, unknown> | null = null
          try {
            json = JSON.parse(text) as Record<string, unknown>
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, json, text })
        })
      },
    )
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

const auth = () => ({ Authorization: `Bearer ${vault.token}` })

function assetMapOf(vaultDir: string, doc: BoardDoc): Map<string, string | null> {
  const assetsDir = path.join(vaultDir, 'assets')
  const names = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : []
  return findImageFiles(referencedAssetIds(doc.objects), names)
}

describe('point 1, R24, R42: GET /api/find hits, reading order, limits and board ordering', () => {
  it('point 1, R24: returns exact findIn hits on "Grain study" in reading order (4a-2) and covers all five hit kinds', async () => {
    for (const asset of ORDER_BOARD_ASSETS) writeVaultAsset(dir, imageFileName(asset))
    const grain = writeVaultBoard(dir, ORDER_BOARD_FILE, orderBoardDoc(), {
      id: 'board-grain',
      mtimeMs: Date.UTC(2026, 11, 6, 14, 0, 0),
    })
    assertExactBoxes(grain.doc, ORDER_BOARD_CARDS, 'order board on disk')

    const expected = findIn(
      [{ file: grain.file, id: 'board-grain', changed: grain.changed, doc: grain.doc, imageFiles: assetMapOf(dir, grain.doc) }],
      'grain',
      { orderOf: readingOrderOf, limit: 50 },
    )

    const res = await send('GET', '/api/find?q=grain', auth())
    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    const body = res.json as unknown as FindResponse
    expect(body).toEqual({ ok: true, hits: expected.hits, more: false, notSearched: [] })
    expect(body.hits.map((h) => h.id)).toEqual([
      'board-grain',
      'im-a',
      'tx-a',
      'im-b',
      'tx-right',
      'tx-below',
      'im-c',
      'tx-c',
      'im-d',
    ])

    // Also verify frame names and captions through the route.
    const capAsset = { id: 'cap0001cap0001cap0001cap0001cap1', name: 'quartz-scan.png', type: 'image/png' }
    writeVaultAsset(dir, imageFileName(capAsset))
    const allKindsDoc = makeDoc({
      title: 'Quartz study',
      frames: [makeFrame('fr-quartz', { name: 'Quartz sleeves', left: 0, top: 0, width: 500, height: 400 })],
      objects: [
        makeImage('im-quartz', { assetId: capAsset.id, frameId: 'fr-quartz', left: 20, top: 20, sourceWidth: 200, sourceHeight: 150 }),
        makeCaption('cp-quartz', 'im-quartz', 'Quartz caption text', { frameId: 'fr-quartz', left: 20, top: 180, drawnHeight: 30 }),
        makeText('tx-quartz', 'Quartz loose note', { left: 20, top: 500, drawnHeight: 40 }),
      ],
    })
    writeVaultBoard(dir, 'Quartz study.board.jsonl', allKindsDoc, {
      id: 'board-quartz',
      mtimeMs: Date.UTC(2026, 11, 6, 15, 0, 0),
    })

    const kindsRes = await send('GET', '/api/find?q=quartz', auth())
    expect(kindsRes.status).toBe(200)
    const kindsBody = kindsRes.json as unknown as FindResponse
    expect(kindsBody.ok).toBe(true)
    expect(kindsBody.more).toBe(false)
    expect(kindsBody.notSearched).toEqual([])
    expect(kindsBody.hits).toEqual([
      { file: 'Quartz study.board.jsonl', title: 'Quartz study', frame: null, id: 'board-quartz', kind: 'board', line: 'Quartz study' },
      { file: 'Quartz study.board.jsonl', title: 'Quartz study', frame: 'Quartz sleeves', id: 'fr-quartz', kind: 'frame', line: 'Quartz sleeves' },
      { file: 'Quartz study.board.jsonl', title: 'Quartz study', frame: 'Quartz sleeves', id: 'im-quartz', kind: 'image', line: 'quartz-scan.png' },
      { file: 'Quartz study.board.jsonl', title: 'Quartz study', frame: 'Quartz sleeves', id: 'cp-quartz', kind: 'caption', line: 'Quartz caption text' },
      { file: 'Quartz study.board.jsonl', title: 'Quartz study', frame: null, id: 'tx-quartz', kind: 'text', line: 'Quartz loose note' },
    ])
  })

  it('point 1, R42: enforces the limit of 50 with 49, 50 and 51 hits (more is false, false, true)', async () => {
    const writeCount = (count: number) => {
      const objects = Array.from({ length: count }, (_, i) =>
        makeText(`tx-${String(i).padStart(2, '0')}`, `halftone sample ${i}`, { left: 20, top: i * 100, drawnHeight: 40 }),
      )
      writeVaultBoard(dir, 'Many.board.jsonl', makeDoc({ title: 'Many', objects }), {
        id: 'board-many',
        mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0),
      })
    }

    writeCount(49)
    const res49 = (await send('GET', '/api/find?q=halftone', auth())).json as unknown as FindResponse
    expect(res49.ok).toBe(true)
    expect(res49.hits).toHaveLength(49)
    expect(res49.more).toBe(false)
    expect(res49.notSearched).toEqual([])

    writeCount(50)
    const res50 = (await send('GET', '/api/find?q=halftone', auth())).json as unknown as FindResponse
    expect(res50.ok).toBe(true)
    expect(res50.hits).toHaveLength(50)
    expect(res50.more).toBe(false)
    expect(res50.notSearched).toEqual([])

    writeCount(51)
    const res51 = (await send('GET', '/api/find?q=halftone', auth())).json as unknown as FindResponse
    expect(res51.ok).toBe(true)
    expect(res51.hits).toHaveLength(50)
    expect(res51.more).toBe(true)
    expect(res51.notSearched).toEqual([])
    expect(res51.hits[0]!.id).toBe('tx-00')
    expect(res51.hits[49]!.id).toBe('tx-49')
  })

  it('point 1, R24, R30, R44: orders boards most recently changed first (ties by file name) and reads fresh changes from disk', async () => {
    const tOld = Date.UTC(2026, 11, 5, 10, 0, 0)
    const tTie = Date.UTC(2026, 11, 6, 12, 0, 0)
    const tNew = Date.UTC(2026, 11, 6, 15, 0, 0)

    writeVaultBoard(dir, 'Older.board.jsonl', makeDoc({ title: 'Older', objects: [makeText('t-old', 'velvet old', { left: 20, top: 20 })] }), {
      id: 'b-old',
      mtimeMs: tOld,
    })
    writeVaultBoard(dir, 'Zebra.board.jsonl', makeDoc({ title: 'Zebra', objects: [makeText('t-z', 'velvet zebra', { left: 20, top: 20 })] }), {
      id: 'b-z',
      mtimeMs: tTie,
    })
    writeVaultBoard(dir, 'Alpha.board.jsonl', makeDoc({ title: 'Alpha', objects: [makeText('t-a', 'velvet alpha', { left: 20, top: 20 })] }), {
      id: 'b-a',
      mtimeMs: tTie,
    })
    writeVaultBoard(dir, 'Newer.board.jsonl', makeDoc({ title: 'Newer', objects: [makeText('t-new', 'velvet new', { left: 20, top: 20 })] }), {
      id: 'b-new',
      mtimeMs: tNew,
    })

    const first = (await send('GET', '/api/find?q=velvet', auth())).json as unknown as FindResponse
    expect(first.hits.map((h) => `${h.file}:${h.id}`)).toEqual([
      'Newer.board.jsonl:t-new',
      'Alpha.board.jsonl:t-a',
      'Zebra.board.jsonl:t-z',
      'Older.board.jsonl:t-old',
    ])

    // R30 / R44: a board updated on disk between requests is reflected immediately (nothing cached).
    writeVaultBoard(
      dir,
      'Older.board.jsonl',
      makeDoc({
        title: 'Older',
        objects: [
          makeText('t-old', 'velvet old', { left: 20, top: 20, drawnHeight: 40 }),
          makeText('t-fresh', 'velvet fresh arrival', { left: 20, top: 120, drawnHeight: 40 }),
        ],
      }),
      { id: 'b-old', mtimeMs: Date.UTC(2026, 11, 6, 18, 0, 0) },
    )

    const second = (await send('GET', '/api/find?q=velvet', auth())).json as unknown as FindResponse
    expect(second.hits.map((h) => `${h.file}:${h.id}`)).toEqual([
      'Older.board.jsonl:t-old',
      'Older.board.jsonl:t-fresh',
      'Newer.board.jsonl:t-new',
      'Alpha.board.jsonl:t-a',
      'Zebra.board.jsonl:t-z',
    ])
  })

  it('point 1: reports unreadable and newer-format board files in notSearched in file-name order, ignoring non-board files', async () => {
    writeVaultBoard(dir, 'Good.board.jsonl', makeDoc({ title: 'Good', objects: [makeText('t1', 'cobalt sample', { left: 20, top: 20 })] }), {
      id: 'b-good',
      mtimeMs: Date.UTC(2026, 11, 6, 15, 0, 0),
    })
    writeRawBoardFile(dir, 'Zebra broken.board.jsonl', 'not valid jsonl {{{{\n', Date.UTC(2026, 11, 6, 16, 0, 0))
    writeRawBoardFile(
      dir,
      'Alpha future.board.jsonl',
      '{"yuriful":"board","format":9,"id":"b-future","savedBy":"yoru","title":"Future"}\n',
      Date.UTC(2026, 11, 6, 10, 0, 0),
    )
    // Non-board files and dot-files in boards/ are neither searched nor named in notSearched.
    fs.writeFileSync(path.join(dir, 'boards', 'Notes.md'), 'cobalt in markdown\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'boards', '.hidden.board.jsonl'), 'not json\n', 'utf8')

    const withHits = await send('GET', '/api/find?q=cobalt', auth())
    expect(withHits.status).toBe(200)
    expect(withHits.json).toEqual({
      ok: true,
      hits: [{ file: 'Good.board.jsonl', title: 'Good', frame: null, id: 't1', kind: 'text', line: 'cobalt sample' }],
      more: false,
      notSearched: ['Alpha future.board.jsonl', 'Zebra broken.board.jsonl'],
    })

    const noHits = await send('GET', '/api/find?q=letterpress', auth())
    expect(noHits.status).toBe(200)
    expect(noHits.json).toEqual({
      ok: true,
      hits: [],
      more: false,
      notSearched: ['Alpha future.board.jsonl', 'Zebra broken.board.jsonl'],
    })
  })

  it('point 1: answers no hits for missing q, empty q, only spaces and only quotation marks', async () => {
    writeVaultBoard(dir, 'Seed.board.jsonl', makeDoc({ title: 'Seed', objects: [makeText('t1', 'something searchable', { left: 20, top: 20 })] }), {
      id: 'b-seed',
      mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0),
    })

    for (const target of [
      '/api/find',
      '/api/find?q=',
      '/api/find?q=%20%20%20',
      `/api/find?q=${encodeURIComponent('""')}`,
      `/api/find?q=${encodeURIComponent('\u201C\u201D')}`,
      `/api/find?q=${encodeURIComponent('  "   "  ')}`,
    ]) {
      const res = await send('GET', target, auth())
      expect(res.status, target).toBe(200)
      expect(res.json, target).toEqual({ ok: true, hits: [], more: false, notSearched: [] })
    }
  })

  it('point 1, R24: decodes words with characters an address must escape (&, #, %, +, ?, =, quotes, spaces, non-English)', async () => {
    const doc = makeDoc({
      title: 'Specials',
      objects: [
        makeText('t-amp', 'rock&roll sleeve', { left: 20, top: 20, drawnHeight: 40 }),
        makeText('t-hash', 'issue #42 pressing', { left: 20, top: 100, drawnHeight: 40 }),
        makeText('t-pct', 'cotton 50% rag', { left: 20, top: 180, drawnHeight: 40 }),
        makeText('t-plus', 'cyan+magenta overprint', { left: 20, top: 260, drawnHeight: 40 }),
        makeText('t-space-only', 'cyan magenta separate', { left: 20, top: 340, drawnHeight: 40 }),
        makeText('t-qmark', 'matte? yes=true', { left: 20, top: 420, drawnHeight: 40 }),
        makeText('t-phrase', 'warm grain together', { left: 20, top: 500, drawnHeight: 40 }),
        makeText('t-reversed', 'grain warm reversed', { left: 20, top: 580, drawnHeight: 40 }),
        makeText('t-utf8', 'Café Обложки 日本語', { left: 20, top: 660, drawnHeight: 40 }),
      ],
    })
    writeVaultBoard(dir, 'Specials.board.jsonl', doc, { id: 'b-spec', mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0) })

    const cases: Array<[query: string, expectedIds: string[]]> = [
      ['rock&roll', ['t-amp']],
      ['#42', ['t-hash']],
      ['50%', ['t-pct']],
      ['cyan+magenta', ['t-plus']],
      ['matte? yes=true', ['t-qmark']],
      ['"warm grain"', ['t-phrase']],
      ['warm grain', ['t-phrase', 't-reversed']],
      ['CAFÉ обложки 日本語', ['t-utf8']],
    ]

    for (const [query, expectedIds] of cases) {
      const res = await send('GET', `/api/find?q=${encodeURIComponent(query)}`, auth())
      expect(res.status, query).toBe(200)
      const body = res.json as unknown as FindResponse
      expect(body.ok, query).toBe(true)
      expect(body.hits.map((h) => h.id), query).toEqual(expectedIds)
    }
  })
})

describe('point 1, rule 28, R28: read-only guarantee, refusals and method checks', () => {
  it('point 1, R28: leaves every file, byte, directory and modification time in the folder untouched', async () => {
    for (const asset of ORDER_BOARD_ASSETS) writeVaultAsset(dir, imageFileName(asset))
    writeVaultBoard(dir, ORDER_BOARD_FILE, orderBoardDoc(), { id: 'board-grain', mtimeMs: Date.UTC(2026, 11, 6, 14, 0, 0) })
    writeRawBoardFile(dir, 'Broken.board.jsonl', 'garbage\n', Date.UTC(2026, 11, 6, 13, 0, 0))

    const before = snapshotFolderWithMtimes(dir)

    for (const target of [
      '/api/find?q=grain',
      '/api/find?q=letterpress',
      `/api/find?q=${encodeURIComponent('"warm under"')}`,
      '/api/find?q=',
      '/api/find',
    ]) {
      const res = await send('GET', target, auth())
      expect(res.status, target).toBe(200)
      expect(snapshotFolderWithMtimes(dir), `folder unchanged after ${target}`).toBe(before)
    }
  })

  it('rule 28 and 28d: refuses requests without token, with wrong token, wrong host/port, another site’s page, or another vault’s key, and accepts valid cookie/bearer/host headers', async () => {
    writeVaultBoard(dir, 'Sleeves.board.jsonl', makeDoc({ title: 'Sleeves', objects: [makeText('t1', 'warm grain', { left: 20, top: 20 })] }), {
      id: 'b-sleeves',
      mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0),
    })
    const before = snapshotFolderWithMtimes(dir)

    const refused: Array<[number, Record<string, string>]> = [
      [401, {}],
      [401, { Authorization: 'Bearer wrong' }],
      [401, { Cookie: 'yuriful_token=wrong; other=1' }],
      [403, { ...auth(), Host: `evil.example:${port}` }],
      [403, { ...auth(), Host: `localhost:${port + 1}` }],
      [403, { ...auth(), Host: 'localhost' }],
      [403, { ...auth(), Origin: 'https://evil.example' }],
      [403, { ...auth(), Origin: 'null' }],
      [403, { ...auth(), Origin: `http://localhost:${port + 1}` }],
      [403, { ...auth(), Origin: `https://127.0.0.1:${port}` }],
      [403, { ...auth(), 'Sec-Fetch-Site': 'cross-site' }],
      [403, { ...auth(), Referer: 'https://evil.example/page' }],
      [403, { ...auth(), Referer: `http://localhost:${port + 1}/` }],
      [403, { ...auth(), Referer: 'not an address' }],
      [409, { ...auth(), [VAULT_HEADER]: '00000000000000000000000000000000' }],
    ]
    for (const [status, headers] of refused) {
      const res = await send('GET', '/api/find?q=grain', headers)
      expect(res.status, JSON.stringify(headers)).toBe(status)
      expect(res.json?.ok, JSON.stringify(headers)).toBe(false)
    }

    const accepted: Array<Record<string, string>> = [
      { Cookie: `other=1; yuriful_token=${vault.token}` },
      { ...auth(), Origin: `http://localhost:${port}` },
      { ...auth(), Host: `localhost:${port}`, 'Sec-Fetch-Site': 'same-origin' },
      { ...auth(), Host: `[::1]:${port}`, Origin: `http://[::1]:${port}` },
      { ...auth(), Referer: `http://127.0.0.1:${port}/boards` },
      { ...auth(), Origin: `http://localhost:${port}`, Referer: `http://localhost:${port}/boards?q=grain` },
    ]
    for (const headers of accepted) {
      const res = await send('GET', '/api/find?q=grain', headers)
      expect(res.status, JSON.stringify(headers)).toBe(200)
      expect(res.json).toMatchObject({ ok: true, more: false, notSearched: [] })
      expect((res.json as unknown as FindResponse).hits.map((h) => h.id)).toEqual(['t1'])
    }

    expect(snapshotFolderWithMtimes(dir)).toBe(before)
  })

  it('point 1: refuses methods other than GET with 405 and Allow: GET', async () => {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const res = await send(method, '/api/find?q=grain', auth(), '{}')
      expect(res.status, method).toBe(405)
      expect(res.headers.allow, method).toBe('GET')
      expect(res.json, method).toMatchObject({ ok: false, error: 'bad-request' })
    }
  })
})
