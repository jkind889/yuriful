// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from '../model/boardFile.ts'
import { applyOps } from '../model/ops.ts'
import { boardStateEqual, clone, makeBoard, makeCompactText } from '../model/opsRules.testkit.ts'
import { findImageFile, imageFileName } from '../model/vaultNames.ts'
import { ABSENT } from './boardStore.ts'
import { startVault } from './testing/vaultHarness.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import {
  createTempVaultDir,
  firstBoardFilePath,
  having,
  listDirEntries,
  localSubdirs,
  makeAsset,
  makeEntry,
  none,
  plainDoc,
  removeDirQuietly,
  snapshotTree,
  walkFiles,
  withVault,
} from './vaultRules.testkit.ts'

function readFirstLine(filePath: string): string {
  const raw = fs.readFileSync(filePath, 'utf8')
  const idx = raw.indexOf('\n')
  return idx === -1 ? raw : raw.slice(0, idx)
}

function captureDir(dir: string): Array<[string, Buffer]> {
  return walkFiles(dir).map(([rel, buf]) => [rel, Buffer.from(buf)])
}

function restoreDir(dir: string, files: ReadonlyArray<[string, Buffer]>): void {
  fs.mkdirSync(dir, { recursive: true })
  for (const [rel, buf] of files) {
    const target = path.join(dir, ...rel.split('/'))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, buf)
  }
}

describe('rules 22b to 22g: two computers sharing one vault folder', () => {
  it('rule 22c: board file first line names the saving device and stays byte-identical across further saves on that device', async () => {
    await withVault('yuriful-2pc-22c-', { device: 'naky' }, async (naky) => {
      const store = naky.store()
      const a1 = makeAsset('img-22c-01', 'cover.png', 'image/png', 1)
      const b1 = plainDoc('Shared moodboard', [a1.id])
      const t1 = await store.save(b1, ABSENT, having(a1), makeEntry(makeBoard(), b1, ABSENT, 'naky'))

      const boardPath = firstBoardFilePath(naky.folder)!
      const line1 = readFirstLine(boardPath)
      const header1 = JSON.parse(line1) as { savedBy?: string }
      expect(header1.savedBy).toBe('naky')
      const parsed1 = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      expect(parsed1.ok).toBe(true)
      if (parsed1.ok) expect(parsed1.meta.savedBy).toBe('naky')

      // Further saves on naky without changing the board title leave the first line byte-for-byte unchanged.
      const b2 = clone(b1)
      b2.objects[0]!.left += 45
      const t2 = await store.save(b2, t1, none, makeEntry(b1, b2, t1, 'naky'))
      expect(readFirstLine(boardPath)).toBe(line1)

      const b3 = clone(b2)
      b3.objects.push(makeCompactText('txt-extra', { text: 'Added note' }))
      await store.save(b3, t2, none, makeEntry(b2, b3, t2, 'naky'))
      expect(readFirstLine(boardPath)).toBe(line1)
    })
  })

  it('rules 22b and 22d: handoff naky -> yoru -> naky attributes changes to the other device and writes only under each computer folder', async () => {
    const folder = createTempVaultDir('yuriful-2pc-handoff-')
    let active: VaultHarness | null = null
    try {
      // 1. Save two revisions on naky.
      const naky1 = await startVault(folder, { device: 'naky' })
      active = naky1
      const a1 = makeAsset('img-hand-01', 'sleeve.png', 'image/png', 5)
      const b1 = plainDoc('Vinyl study', [a1.id])
      const t1 = await naky1.store().save(b1, ABSENT, having(a1), makeEntry(makeBoard(), b1, ABSENT, 'naky'))

      const b2 = clone(b1)
      b2.objects.push(makeCompactText('txt-naky', { text: 'From naky' }))
      await naky1.store().save(b2, t1, none, makeEntry(b1, b2, t1, 'naky'))
      expect(await naky1.history()).toHaveLength(2)

      await naky1.stop()
      active = null

      const dirsAfterNaky = localSubdirs(folder)
      expect(dirsAfterNaky).toHaveLength(1)
      const nakyDirName = dirsAfterNaky[0]!
      const nakyDirPath = path.join(folder, '.yuriful', 'local', nakyDirName)
      const nakySnapBeforeYoru = snapshotTree(nakyDirPath)

      // 2. Start as yoru: load gets b2, yoru's history gains 1 line authored by naky from empty, naky's files stay untouched.
      const yoru = await startVault(folder, { device: 'yoru' })
      active = yoru
      const yoruStore = yoru.store()
      const loadedByYoru = await yoruStore.load()
      expect(loadedByYoru).not.toBeNull()
      expect(boardStateEqual(loadedByYoru!.doc, b2)).toBe(true)
      expect(Buffer.from(loadedByYoru!.assets.get(a1.id)!.bytes).equals(Buffer.from(a1.bytes))).toBe(true)

      const yoruHist1 = await yoru.history()
      expect(yoruHist1).toHaveLength(1)
      expect(yoruHist1[0]!.author).toEqual({ kind: 'person', device: 'naky' })
      expect(yoruHist1[0]!.base).toBeNull()
      expect(yoruHist1[0]!.rev).toBe(loadedByYoru!.token.kind === 'rev' ? loadedByYoru!.token.rev : '')
      expect(boardStateEqual(applyOps(makeBoard(), yoruHist1[0]!.ops), b2)).toBe(true)

      const dirsAfterYoru = localSubdirs(folder)
      expect(dirsAfterYoru).toHaveLength(2)
      const yoruDirName = dirsAfterYoru.find((d) => d !== nakyDirName)!
      expect(yoruDirName).toBeDefined()
      expect(snapshotTree(nakyDirPath)).toBe(nakySnapBeforeYoru)

      // 3. Save an edit on yoru: board file first line now says yoru; naky's folder stays untouched.
      const b3 = clone(b2)
      const txt = b3.objects.find((o) => o.id === 'txt-naky')!
      if (txt.type === 'text') {
        txt.text = 'Edited on yoru'
        txt.left += 60
      }
      const t3 = await yoruStore.save(b3, loadedByYoru!.token, none, makeEntry(b2, b3, loadedByYoru!.token, 'yoru'))

      const boardPath = firstBoardFilePath(folder)!
      expect((JSON.parse(readFirstLine(boardPath)) as { savedBy?: string }).savedBy).toBe('yoru')
      expect(snapshotTree(nakyDirPath)).toBe(nakySnapBeforeYoru)

      const yoruHist2 = await yoru.history()
      expect(yoruHist2).toHaveLength(2)
      expect(yoruHist2[1]!.author).toEqual({ kind: 'person', device: 'yoru' })

      await yoru.stop()
      active = null

      const yoruDirPath = path.join(folder, '.yuriful', 'local', yoruDirName)
      const yoruSnapBeforeNaky = snapshotTree(yoruDirPath)

      // 4. Back on naky: one line authored by yoru covering exactly what changed, and yoru's folder untouched.
      const naky2 = await startVault(folder, { device: 'naky' })
      active = naky2
      const loadedByNaky = await naky2.store().load()
      expect(loadedByNaky).not.toBeNull()
      expect(boardStateEqual(loadedByNaky!.doc, b3)).toBe(true)

      const nakyHist = await naky2.history()
      expect(nakyHist).toHaveLength(3)
      const fromYoru = nakyHist[2]!
      expect(fromYoru.author).toEqual({ kind: 'person', device: 'yoru' })
      expect(fromYoru.base).toBe(nakyHist[1]!.rev)
      expect(fromYoru.rev).toBe(t3.kind === 'rev' ? t3.rev : '')
      expect(boardStateEqual(applyOps(b2, fromYoru.ops), b3)).toBe(true)
      // Only the single edited text record changed between b2 and b3.
      expect(fromYoru.ops).toHaveLength(1)
      expect(fromYoru.ops[0]).toMatchObject({ op: 'set', stack: 'object', id: 'txt-naky' })

      let replayed = makeBoard()
      for (const line of nakyHist) replayed = applyOps(replayed, line.ops)
      expect(boardStateEqual(replayed, b3)).toBe(true)
      expect(snapshotTree(yoruDirPath)).toBe(yoruSnapBeforeNaky)
    } finally {
      try {
        if (active) await active.stop()
      } finally {
        removeDirQuietly(folder)
      }
    }
  })

  it('rule 22b: each computer has its own token and can run while the other computer running mark is still on disk', async () => {
    const folder = createTempVaultDir('yuriful-2pc-tokens-')
    let active: VaultHarness | null = null
    try {
      const naky = await startVault(folder, { device: 'naky' })
      active = naky
      const nakyToken = naky.token
      expect(nakyToken.length).toBeGreaterThan(0)

      const b1 = plainDoc('Written on naky')
      await naky.store().save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, 'naky'))

      // Capture naky's local folder while naky is still running (including its running mark).
      const nakyDirName = localSubdirs(folder)[0]!
      const nakyDirPath = path.join(folder, '.yuriful', 'local', nakyDirName)
      const runningSnapshot = captureDir(nakyDirPath)
      expect(runningSnapshot.length).toBeGreaterThan(0)

      await naky.stop()
      active = null

      // Put naky's running-state files back on disk to simulate a synced running mark from another computer.
      restoreDir(nakyDirPath, runningSnapshot)

      const yoru = await startVault(folder, { device: 'yoru' })
      active = yoru
      expect(yoru.token.length).toBeGreaterThan(0)
      expect(yoru.token).not.toBe(nakyToken)

      const loaded = await yoru.store().load()
      expect(loaded).not.toBeNull()
      expect(boardStateEqual(loaded!.doc, b1)).toBe(true)

      const b2 = plainDoc('Saved on yoru despite naky running mark')
      await yoru.store().save(b2, loaded!.token, none, makeEntry(b1, b2, loaded!.token, 'yoru'))
      expect((await yoru.store().load())?.doc.title).toBe('Saved on yoru despite naky running mark')
    } finally {
      try {
        if (active) await active.stop()
      } finally {
        removeDirQuietly(folder)
      }
    }
  })

  it('rules 6, 6a, and 22b: nothing outside boards/, assets/, .yuriful/local/<computer>/, and .gitignore is written', async () => {
    const folder = createTempVaultDir('yuriful-2pc-layout-')
    let active: VaultHarness | null = null
    try {
      const naky = await startVault(folder, { device: 'naky' })
      active = naky
      const a1 = makeAsset('img-lay-01', 'ref.png', 'image/png', 9)
      const b1 = plainDoc('Layout check', [a1.id])
      await naky.store().save(b1, ABSENT, having(a1), makeEntry(makeBoard(), b1, ABSENT, 'naky'))
      await naky.stop()
      active = null

      const yoru = await startVault(folder, { device: 'yoru' })
      active = yoru
      const loaded = await yoru.store().load()
      const a2 = makeAsset('img-lay-02', 'ref2.webp', 'image/webp', 10)
      const b2 = plainDoc('Layout check 2', [a1.id, a2.id])
      await yoru.store().save(b2, loaded!.token, having(a2), makeEntry(b1, b2, loaded!.token, 'yoru'))
      await yoru.stop()
      active = null

      const allFiles = walkFiles(folder).map(([rel]) => rel)
      expect(allFiles.some((f) => f.startsWith('boards/'))).toBe(true)
      expect(allFiles.some((f) => f.startsWith('assets/'))).toBe(true)
      expect(allFiles.some((f) => f === '.yuriful/.gitignore' || f === '.yuriful/local/.gitignore')).toBe(true)

      // No vault-wide format file: each board file carries its own format number, and nothing else lives outside
      // boards/, assets/, .yuriful/local/<computer>/, and .gitignore, but the guide file of Slice 4 (R38).
      const allowed = (rel: string): boolean =>
        rel === 'AGENTS.md' ||
        rel.startsWith('boards/') ||
        rel.startsWith('assets/') ||
        /^(\.yuriful\/local\/[^/]+\/.+)$/.test(rel) ||
        rel === '.gitignore' ||
        rel === '.yuriful/.gitignore' ||
        rel === '.yuriful/local/.gitignore'

      const unexpected = allFiles.filter((rel) => !allowed(rel))
      expect(unexpected).toEqual([])
    } finally {
      try {
        if (active) await active.stop()
      } finally {
        removeDirQuietly(folder)
      }
    }
  })

  it('rules 6, 6a, and 22b: a folder holding only boards/ and assets/ (as synced to a second computer) opens as a vault and loads the board', async () => {
    const folder = createTempVaultDir('yuriful-2pc-synced-only-')
    let yoru: VaultHarness | null = null
    try {
      const a1 = makeAsset('img-sync-only-1', 'cover.png', 'image/png', 17, 128)
      const doc = plainDoc('Synced from naky', [a1.id])
      const boardText = writeBoardFile(doc, { id: 'synced-board-1', savedBy: 'naky' })
      expect(boardText).not.toBeNull()

      fs.mkdirSync(path.join(folder, 'boards'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'assets'), { recursive: true })
      fs.writeFileSync(path.join(folder, 'boards', 'Synced from naky.board.jsonl'), boardText!, 'utf8')
      fs.writeFileSync(path.join(folder, 'assets', imageFileName(a1)), Buffer.from(a1.bytes))

      // No `.yuriful/` directory exists at all: holding `boards/` makes this folder a vault.
      expect(fs.existsSync(path.join(folder, '.yuriful'))).toBe(false)

      yoru = await startVault(folder, { device: 'yoru' })
      const loaded = await yoru.store().load()
      expect(loaded).not.toBeNull()
      expect(boardStateEqual(loaded!.doc, doc)).toBe(true)
      expect(loaded!.assets.has(a1.id)).toBe(true)
      expect(Buffer.from(loaded!.assets.get(a1.id)!.bytes).equals(Buffer.from(a1.bytes))).toBe(true)

      const hist = await yoru.history()
      expect(hist).toHaveLength(1)
      expect(hist[0]!.author).toEqual({ kind: 'person', device: 'naky' })
      expect(hist[0]!.base).toBeNull()
      expect(hist[0]!.rev).toBe(loaded!.token.kind === 'rev' ? loaded!.token.rev : '')
      expect(boardStateEqual(applyOps(makeBoard(), hist[0]!.ops), doc)).toBe(true)

      const edited = plainDoc('Edited on yoru', [a1.id])
      await yoru.store().save(edited, loaded!.token, none, makeEntry(doc, edited, loaded!.token, 'yoru'))
      expect((await yoru.store().load())?.doc.title).toBe('Edited on yoru')
    } finally {
      try {
        if (yoru) await yoru.stop()
      } finally {
        removeDirQuietly(folder)
      }
    }
  })

  it('rule 22g: a second board file in boards/ is left byte-for-byte alone and the store keeps opening the first in name order', async () => {
    const folder = createTempVaultDir('yuriful-2pc-second-board-')
    let active: VaultHarness | null = null
    try {
      const naky = await startVault(folder, { device: 'naky' })
      active = naky
      const alpha = plainDoc('Alpha')
      const t1 = await naky.store().save(alpha, ABSENT, none, makeEntry(makeBoard(), alpha, ABSENT, 'naky'))

      const betaBoard = plainDoc('Beta conflict copy')
      const betaText = writeBoardFile(betaBoard, { id: 'beta-board-id', savedBy: 'yoru' })
      expect(betaText).not.toBeNull()
      const betaPath = path.join(folder, 'boards', 'Beta.board.jsonl')
      fs.writeFileSync(betaPath, betaText!, 'utf8')
      const betaBytes = fs.readFileSync(betaPath)

      // Restart and edit Alpha: store keeps opening Alpha (first in name order) and never touches Beta.board.jsonl.
      await naky.stop()
      await naky.start()

      const loaded = await naky.store().load()
      expect(loaded).not.toBeNull()
      expect(loaded!.doc.title).toBe('Alpha')

      const alphaEdited = plainDoc('Alpha edited')
      await naky.store().save(alphaEdited, t1, none, makeEntry(alpha, alphaEdited, t1, 'naky'))
      expect((await naky.store().load())?.doc.title).toBe('Alpha edited')
      expect(fs.readFileSync(betaPath).equals(betaBytes)).toBe(true)

      await naky.stop()
      active = null

      // A second computer also opens the first file in name order and leaves Beta byte-for-byte alone.
      const yoru = await startVault(folder, { device: 'yoru' })
      active = yoru
      expect((await yoru.store().load())?.doc.title).toBe('Alpha edited')
      expect(fs.readFileSync(betaPath).equals(betaBytes)).toBe(true)
    } finally {
      try {
        if (active) await active.stop()
      } finally {
        removeDirQuietly(folder)
      }
    }
  })

  it('rules 22g and 24: a board whose image file is missing loads without that image bytes, and loads fully after the file is put back', async () => {
    await withVault('yuriful-2pc-missing-img-', { device: 'naky' }, async (naky) => {
      const store = naky.store()
      const a1 = makeAsset('img-sync-01', 'arriving-late.png', 'image/png', 21, 128)
      const a2 = makeAsset('img-sync-02', 'already-here.jpg', 'image/jpeg', 22, 128)
      const doc = plainDoc('Syncing images', [a1.id, a2.id])
      await store.save(doc, ABSENT, having(a1, a2), makeEntry(makeBoard(), doc, ABSENT, 'naky'))

      const assetsDir = path.join(naky.folder, 'assets')
      const missingName = findImageFile(a1.id, listDirEntries(assetsDir))
      expect(missingName).not.toBeNull()
      const missingPath = path.join(assetsDir, missingName!)
      const savedBytes = fs.readFileSync(missingPath)
      fs.unlinkSync(missingPath)

      const partial = await store.load()
      expect(partial).not.toBeNull()
      expect(boardStateEqual(partial!.doc, doc)).toBe(true)
      expect(partial!.assets.has(a1.id)).toBe(false)
      expect(partial!.assets.has(a2.id)).toBe(true)
      expect(Buffer.from(partial!.assets.get(a2.id)!.bytes).equals(Buffer.from(a2.bytes))).toBe(true)

      // Put the image file back (as sync finishing would) and ask the store again.
      fs.writeFileSync(missingPath, savedBytes)
      const full = await store.load()
      expect(full).not.toBeNull()
      expect(boardStateEqual(full!.doc, doc)).toBe(true)
      expect(full!.assets.has(a1.id)).toBe(true)
      expect(Buffer.from(full!.assets.get(a1.id)!.bytes).equals(Buffer.from(a1.bytes))).toBe(true)
      expect(Buffer.from(full!.assets.get(a2.id)!.bytes).equals(Buffer.from(a2.bytes))).toBe(true)
    })
  })
})
