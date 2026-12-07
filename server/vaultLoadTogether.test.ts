// @vitest-environment node
/// <reference types="node" />
/**
 * A load matches a board's images to files all together (Sol's review of 2c-2): `a-1` and `a1`
 * read the same in a file name, so the one file `leaf-a1.png` fits both. It is given to neither,
 * rather than showing one picture in the place of another.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { board, picture, removeDir, tempDir } from './testing.ts'
import { Vault } from './vault.ts'

let dir: string | null = null
let vault: Vault | null = null

afterEach(() => {
  vault?.close()
  if (dir) removeDir(dir)
  vault = null
  dir = null
})

it('a board naming images a-1 and a1 beside one file leaf-a1.png: the load gives neither image a file', async () => {
  dir = tempDir('yuriful-load-together-')
  fs.mkdirSync(path.join(dir, 'boards'))
  fs.mkdirSync(path.join(dir, 'assets'))
  // Written by hand, not by Yuriful: two pictures whose ids differ only by a hyphen.
  const text = writeBoardFile(board('Leaves', [picture('p1', 'a-1'), picture('p2', 'a1')]), { id: 'hand-written', savedBy: 'by hand' })
  expect(text).not.toBeNull()
  fs.writeFileSync(path.join(dir, 'boards', 'Leaves.board.jsonl'), text!)
  fs.writeFileSync(path.join(dir, 'assets', 'leaf-a1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

  vault = await Vault.open(dir, { device: 'naky' })
  const answer = await vault.load('Leaves.board.jsonl')
  expect(answer.state).toBe('ok')
  if (answer.state !== 'ok') return
  expect(answer.images).toEqual([
    ['a-1', null],
    ['a1', null],
  ])
})
