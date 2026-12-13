/// <reference types="node" />
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import { readBoardFile, writeBoardFile } from '../model/boardFile.ts'
import { referencedAssetIds } from '../model/doc.ts'
import { applyOps, diffBoards } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import {
  boardStateEqual,
  clone,
  createRng,
  generateSequence,
  makeBoard,
  makeCompactText,
  makeImage,
  toBoardDoc,
} from '../model/opsRules.testkit.ts'
import { findImageFile, imageFileName } from '../model/vaultNames.ts'
import { ABSENT, tokensMatch } from './boardStore.ts'
import type { BoardStore, LoadedBoard, RevisionToken } from './boardStore.ts'
import type { HistoryLine, VaultHarness } from './testing/vaultHarness.ts'
import {
  assetForId,
  expectSaveDidNotResolve,
  firstBoardFilePath,
  historyLineCountsUnderLocal,
  listDirEntries,
  makeEntry,
  walkFiles,
  withVault,
} from './vaultRules.testkit.ts'

export const STEPS_PER_SEED = 6

export const STEP_KINDS = [
  'saveEntry',
  'saveNoEntry',
  'saveWrongEntry',
  'saveNoChange',
  'outsideEdit',
  'crlfRewrite',
  'stopImage',
  'stopTemp',
  'stopMove',
  'stopHistory',
  'stopAnswer',
  'plainRestart',
] as const

export type StepKind = (typeof STEP_KINDS)[number]

export const UNRELATED_OPS = diffBoards(
  makeBoard({ title: 'Unrelated A', objects: [makeCompactText('u1', { text: 'Before' })] }),
  makeBoard({ title: 'Unrelated B', objects: [makeCompactText('u1', { text: 'After' })] }),
)

export function ensureAssetsOnDisk(board: BoardState, folder: string): void {
  const assetsDir = path.join(folder, 'assets')
  fs.mkdirSync(assetsDir, { recursive: true })
  const existing = listDirEntries(assetsDir)
  for (const id of referencedAssetIds(board.objects)) {
    if (findImageFile(id, existing)) continue
    const asset = assetForId(id)
    const fileName = imageFileName(asset)
    fs.writeFileSync(path.join(assetsDir, fileName), Buffer.from(asset.bytes))
    existing.push(fileName)
  }
}

export function replayHistory(lines: readonly HistoryLine[], ctx: string): BoardState {
  let board: BoardState = makeBoard()
  let prevRev: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    expect(line.v, `${ctx} line ${i}: v === 1`).toBe(1)
    expect(typeof line.at, `${ctx} line ${i}: numeric at`).toBe('number')
    expect(line.base, `${ctx} line ${i}: base matches previous rev`).toBe(prevRev)
    expect(typeof line.rev, `${ctx} line ${i}: non-empty rev`).toBe('string')
    expect(line.rev.length, `${ctx} line ${i}: non-empty rev`).toBeGreaterThan(0)
    board = applyOps(board, line.ops)
    prevRev = line.rev
  }
  return board
}

export async function assertHistoryInvariant(
  harness: VaultHarness,
  hasBoardFile: boolean,
  ctx: string,
  opts?: { allowCrlfRevDrift?: boolean; observed?: Pick<LoadedBoard, 'doc' | 'token'> | null },
): Promise<HistoryLine[]> {
  const boardPath = firstBoardFilePath(harness.folder)
  if (!hasBoardFile) {
    expect(boardPath, `${ctx}: no board file before first committed save`).toBeNull()
    const lines = await harness.history()
    expect(lines, `${ctx}: empty history before first board`).toEqual([])
    return lines
  }

  expect(boardPath, `${ctx}: board file exists`).not.toBeNull()
  const raw = fs.readFileSync(boardPath!, 'utf8')
  const parsed = readBoardFile(raw)
  expect(parsed.ok, `${ctx}: readBoardFile succeeds`).toBe(true)

  const observed = opts?.observed === undefined ? await harness.store(path.basename(boardPath!)).load() : opts.observed
  expect(observed, `${ctx}: expected an open board`).not.toBeNull()
  const fileRev = createHash('sha256').update(raw).digest('hex')
  expect(observed!.token, `${ctx}: revision matches the bytes on disk`).toEqual({ kind: 'rev', rev: fileRev })

  const lines = await harness.history()
  expect(lines.length, `${ctx}: history has at least one line`).toBeGreaterThan(0)
  const replayed = replayHistory(lines, ctx)
  if (!opts?.allowCrlfRevDrift) {
    expect(lines[lines.length - 1]!.rev, `${ctx}: last line rev equals file hash`).toBe(fileRev)
  }

  if (parsed.ok) {
    expect(boardStateEqual(replayed, parsed.board), `${ctx}: history replay equals board file`).toBe(true)
    expect(boardStateEqual(observed!.doc, parsed.board), `${ctx}: board matches the file`).toBe(true)
  }
  return lines
}

export function totalHistoryBytes(folder: string): number {
  let total = 0
  for (const [rel, buf] of walkFiles(path.join(folder, '.yuriful', 'local'))) {
    if (rel.endsWith('.jsonl') && !rel.endsWith('.board.jsonl')) total += buf.byteLength
  }
  return total
}

export function totalHistoryLines(folder: string): number {
  let total = 0
  for (const count of historyLineCountsUnderLocal(folder).values()) total += count
  return total
}

export type SeedVaultRunner = (seed: number, run: (harness: VaultHarness) => Promise<void>) => Promise<void>

const defaultSeedVaultRunner: SeedVaultRunner = (seed, run) => withVault(`yuriful-hist-s${seed}-`, { device: 'naky' }, run)

export async function runVaultHistorySeeds(
  startSeed: number,
  endSeed: number,
  openVault: SeedVaultRunner = defaultSeedVaultRunner,
): Promise<void> {
  const seenKinds = new Set<StepKind>()

  for (let seed = startSeed; seed <= endSeed; seed++) {
    await openVault(seed, async (harness) => {
      const rng = createRng(seed * 7919 + 17)
      const seq = generateSequence(seed, STEPS_PER_SEED + 8)
      let editIdx = 0
      let store: BoardStore = harness.store()
      let token: RevisionToken = ABSENT
      let current: BoardState = makeBoard()
      let hasBoardFile = false
      let fileHasCrlfRewrite = false
      let now = 1_700_000_000_000 + seed * 1000

      const nextDistinctBoard = (step: number, opts?: { addFreshImage?: boolean; against?: BoardState }): BoardState => {
        const candidate = clone(seq.steps[editIdx % seq.steps.length]!.after)
        editIdx++
        if (opts?.addFreshImage) {
          candidate.objects.push(makeImage(`stopimg-${seed}-${step}`, { assetId: `stopasset-${seed}-${step}`, left: 25 + step * 10 }))
        }
        if (boardStateEqual(opts?.against ?? current, candidate)) {
          candidate.title = `${candidate.title} #${seed}-${step}`
        }
        return candidate
      }

      for (let step = 0; step < STEPS_PER_SEED; step++) {
        let kind: StepKind = step === 0 ? STEP_KINDS[seed % STEP_KINDS.length]! : rng.pick(STEP_KINDS)
        // Steps that require an existing board file fall back to an initial save when the vault is still empty.
        if (!hasBoardFile && (kind === 'saveNoChange' || kind === 'outsideEdit' || kind === 'crlfRewrite' || kind === 'plainRestart' || kind === 'stopAnswer')) {
          kind = STEP_KINDS[seed % 3]! // saveEntry | saveNoEntry | saveWrongEntry
        }
        seenKinds.add(kind)
        const ctx = `seed=${seed} step=${step} (${kind})`
        now += 100

        let loaded: LoadedBoard | null | undefined
        switch (kind) {
          case 'saveEntry': {
            const next = nextDistinctBoard(step)
            token = await store.save(toBoardDoc(next), token, assetForId, makeEntry(current, next, token, harness.device, now))
            current = next
            hasBoardFile = true
            fileHasCrlfRewrite = false
            break
          }
          case 'saveNoEntry': {
            const next = nextDistinctBoard(step)
            token = await store.save(toBoardDoc(next), token, assetForId)
            current = next
            hasBoardFile = true
            fileHasCrlfRewrite = false
            break
          }
          case 'saveWrongEntry': {
            const next = nextDistinctBoard(step)
            token = await store.save(toBoardDoc(next), token, assetForId, {
              ops: UNRELATED_OPS,
              author: { kind: 'person', device: harness.device },
              at: now,
              base: token,
            })
            current = next
            hasBoardFile = true
            fileHasCrlfRewrite = false
            break
          }
          case 'saveNoChange': {
            const beforeCount = (await harness.history()).length
            const sameWithView = toBoardDoc(current, { zoom: 1.75, panX: 40 + step, panY: -20 })
            const nextTok = await store.save(sameWithView, token, assetForId)
            if (!fileHasCrlfRewrite) expect(tokensMatch(nextTok, token), `${ctx}: no-change save keeps token`).toBe(true)
            token = nextTok
            expect((await harness.history()).length, `${ctx}: no-change save adds no line`).toBe(beforeCount)
            break
          }
          case 'outsideEdit': {
            const next = nextDistinctBoard(step)
            ensureAssetsOnDisk(next, harness.folder)
            const boardPath = firstBoardFilePath(harness.folder)!
            const parsed = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
            expect(parsed.ok, `${ctx}: readBoardFile before outside edit`).toBe(true)
            const meta = parsed.ok ? parsed.meta : { id: `b-${seed}`, savedBy: harness.device }
            const written = writeBoardFile(next, { id: meta.id, savedBy: harness.device })
            expect(written, `${ctx}: writeBoardFile non-null`).not.toBeNull()
            fs.writeFileSync(boardPath, written!, 'utf8')
            loaded = await store.load()
            expect(loaded, `${ctx}: load after outside edit`).not.toBeNull()
            token = loaded!.token
            current = next
            fileHasCrlfRewrite = false
            break
          }
          case 'crlfRewrite': {
            const beforeCount = (await harness.history()).length
            const boardPath = firstBoardFilePath(harness.folder)!
            const raw = fs.readFileSync(boardPath, 'utf8')
            const crlf = raw.replace(/\r?\n/g, '\r\n')
            fs.writeFileSync(boardPath, crlf, 'utf8')
            loaded = await store.load()
            expect(loaded, `${ctx}: load after CRLF rewrite`).not.toBeNull()
            expect(boardStateEqual(loaded!.doc, current), `${ctx}: board unchanged after CRLF`).toBe(true)
            expect((await harness.history()).length, `${ctx}: CRLF rewrite adds no history line`).toBe(beforeCount)
            token = loaded!.token
            fileHasCrlfRewrite = true
            break
          }
          case 'stopImage': {
            const next = nextDistinctBoard(step, { addFreshImage: true })
            harness.stopAfter('image')
            await expectSaveDidNotResolve(store.save(toBoardDoc(next), token, assetForId, makeEntry(current, next, token, harness.device, now)))
            await harness.start()
            store = harness.store()
            break
          }
          case 'stopTemp': {
            const next = nextDistinctBoard(step)
            harness.stopAfter('temp')
            await expectSaveDidNotResolve(store.save(toBoardDoc(next), token, assetForId, makeEntry(current, next, token, harness.device, now)))
            await harness.start()
            store = harness.store()
            break
          }
          case 'stopMove': {
            const next = nextDistinctBoard(step)
            harness.stopAfter('move')
            await expectSaveDidNotResolve(store.save(toBoardDoc(next), token, assetForId, makeEntry(current, next, token, harness.device, now)))
            await harness.start()
            store = harness.store()
            loaded = await store.load()
            expect(loaded, `${ctx}: load after stopMove`).not.toBeNull()
            token = loaded!.token
            current = next
            hasBoardFile = true
            fileHasCrlfRewrite = false
            break
          }
          case 'stopHistory': {
            const next = nextDistinctBoard(step)
            harness.stopAfter('history')
            await expectSaveDidNotResolve(store.save(toBoardDoc(next), token, assetForId, makeEntry(current, next, token, harness.device, now)))
            await harness.start()
            store = harness.store()
            loaded = await store.load()
            expect(loaded, `${ctx}: load after stopHistory`).not.toBeNull()
            token = loaded!.token
            current = next
            hasBoardFile = true
            fileHasCrlfRewrite = false
            break
          }
          case 'stopAnswer': {
            const next = nextDistinctBoard(step)
            const sameStore = store
            harness.stopAfter('answer')
            await expectSaveDidNotResolve(sameStore.save(toBoardDoc(next), token, assetForId, makeEntry(current, next, token, harness.device, now)))
            await harness.start()
            hasBoardFile = true
            fileHasCrlfRewrite = false
            await assertHistoryInvariant(harness, true, `${ctx} (after stopAnswer restart)`)

            // Rule 19: the same store carries on from its lost save with one more edit.
            const followUp = nextDistinctBoard(step + 100, { against: next })
            token = await sameStore.save(
              toBoardDoc(followUp),
              token,
              assetForId,
              makeEntry(current, followUp, token, harness.device, now + 50),
            )
            current = followUp
            store = sameStore
            break
          }
          case 'plainRestart': {
            await harness.stop()
            await harness.start()
            store = harness.store()
            break
          }
        }

        // For intermediate saves compare the requested board and returned token directly
        // to disk. Reopen after interruptions and at the end of each sequence. If the
        // step already loaded the board, verify that result without downloading it twice.
        const justSaved = kind.startsWith('save') && step < STEPS_PER_SEED - 1
        const observed = justSaved ? { doc: toBoardDoc(current), token } : loaded
        await assertHistoryInvariant(harness, hasBoardFile, ctx, { allowCrlfRevDrift: fileHasCrlfRewrite, observed })
      }
    })
  }

  for (const kind of STEP_KINDS) {
    expect(seenKinds.has(kind), `missing step kind in seeded sweep (${startSeed}..${endSeed}): ${kind}`).toBe(true)
  }
}
