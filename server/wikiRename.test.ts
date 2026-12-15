// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { makeDoc, makeFrame, makeText } from '../src/model/reading/reading.testkit.ts'
import { writeVaultBoard } from './readingCommand.testkit.ts'
import { removeDir, sha, tempDir } from './testing.ts'
import { Vault, type SaveStep } from './vault.ts'

const held: Vault[] = []

afterEach(async () => {
  for (const vault of held.splice(0)) {
    await vault.idle()
    vault.close()
    removeDir(vault.folder)
  }
})

async function fixture(onStep?: (step: SaveStep) => void) {
  const root = tempDir('yuriful-wiki-')
  const vault = await Vault.open(root, { device: 'studio', busyWaitMs: 150, onStep })
  held.push(vault)
  const file = (name: string) => path.join(root, 'notes', name + '.md')
  fs.mkdirSync(path.dirname(file('Card')), { recursive: true })
  fs.writeFileSync(file('Old'), 'Self [[Old]]\r\n')
  fs.writeFileSync(file('Other'), '\uFEFF# Notes\r\n\r\n**See** [[Old|label]] and [[Source#Ink]].  \r\n`[[Old]]`\r\n')
  const source = writeVaultBoard(root, 'Source.board.jsonl', makeDoc({
    title: 'Source', frames: [makeFrame('frame', { name: 'Ink' })],
  }), { id: 'original', savedBy: 'studio' })
  const linked = writeVaultBoard(root, 'Linked.board.jsonl', makeDoc({
    title: 'Linked', objects: [makeText('cross', '[[Old]] and [[New]] · [[Source#Ink]]')],
  }), { id: 'linked', savedBy: 'studio' })
  const original = fs.readFileSync(source.fullPath, 'utf8')
  const next = writeBoardFile({ ...source.doc, frames: [makeFrame('frame', { name: 'Paper' })] }, {id:'original',savedBy:'studio'})!
  const save = () => vault.save(source.file, { id: 'original', base: sha(original), rev: sha(next), text: next })
  const linkedText = () => {
    const b = readBoardFile(fs.readFileSync(linked.fullPath, 'utf8'))
    if (!b.ok || b.board.objects[0]?.type !== 'text') throw Error('Lost linked card')
    return b.board.objects[0].text
  }
  return { vault, file, save, linkedText, linked, source }
}

it('X2 updates a link-only board, an unplaced note and a self-link, preserving unrelated bytes', async () => {
  const { vault, file, save, linkedText } = await fixture()
  expect(await vault.renameNote('Old.md', 'New.md')).toMatchObject({ ok: true, updatedBoards: ['Linked.board.jsonl'] })
  expect(fs.readFileSync(file('New'), 'utf8')).toBe('Self [[New]]\r\n')
  expect(linkedText()).toBe('[[New]] and [[New]] · [[Source#Ink]]')
  expect(await save()).toMatchObject({ok: true})
  expect(linkedText()).toBe('[[New]] and [[New]] · [[Source#Paper]]')
  expect(fs.readFileSync(file('Other'), 'utf8')).toBe('\uFEFF# Notes\r\n\r\n**See** [[New|label]] and [[Source#Paper]].  \r\n`[[Old]]`\r\n')
})

it('X2 preserves an outside edit to the initiating board and restores the exact earlier links on refusal', async () => {
  let interrupt: (() => void) | null = null
  const { save, source, file, linked } = await fixture(step => {
    if (step === 'move' && interrupt) {
      const fn = interrupt
      interrupt = null
      fn()
    }
  })
  const oldBoard = fs.readFileSync(linked.fullPath)
  const oldNote = fs.readFileSync(file('Other'))
  interrupt = () => {
    writeVaultBoard(path.dirname(path.dirname(source.fullPath)), source.file, makeDoc({
      title: 'Source', objects: [makeText('external', 'Changed elsewhere')],
    }), {id: 'original', savedBy: 'other'})
  }
  expect(await save()).toMatchObject({ ok: false, error: 'conflict' })
  expect(fs.readFileSync(source.fullPath, 'utf8')).toContain('Changed elsewhere')
  expect(fs.readFileSync(linked.fullPath)).toEqual(oldBoard)
  expect(fs.readFileSync(file('Other'))).toEqual(oldNote)
})

it('X2 a refused note rename keeps a pre-existing link to the new name intact', async () => {
  let fail = true
  const { vault, file, linked } = await fixture(step => {
    if (step === 'move' && fail) {
      fail = false
      throw Error('Interrupted just after the first rename write')
    }
  })
  const before = fs.readFileSync(linked.fullPath)
  const beforeOther = fs.readFileSync(file('Other'))
  expect(await vault.renameNote('Old.md', 'New.md')).toMatchObject({ ok:false })
  expect(fs.readFileSync(linked.fullPath)).toEqual(before)
  expect(fs.readFileSync(file('Old'), 'utf8')).toBe('Self [[Old]]\r\n')
  expect(fs.readFileSync(file('Other'))).toEqual(beforeOther)
  expect(fs.existsSync(file('New'))).toBe(false)
})
