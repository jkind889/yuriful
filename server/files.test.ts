// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { placeNew, removeStrayTemps, replaceWithRetry, tempPath } from './files.ts'
import { removeDir, tempDir } from './testing.ts'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) removeDir(d)
})
const folder = () => {
  const d = tempDir('yuriful-files-')
  dirs.push(d)
  return d
}

describe('moving a file into place (rules 16 and 17)', () => {
  it('replaces the target in one step when nothing holds it', async () => {
    const dir = folder()
    fs.writeFileSync(path.join(dir, 'board'), 'old')
    fs.writeFileSync(path.join(dir, 'temp'), 'new')
    expect(await replaceWithRetry(path.join(dir, 'temp'), path.join(dir, 'board'), 100)).toBe('moved')
    expect(fs.readdirSync(dir)).toEqual(['board'])
    expect(fs.readFileSync(path.join(dir, 'board'), 'utf8')).toBe('new')
  })

  it('rule 17: tries again while another program holds the target, and goes through once it lets go', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows refuses to replace a file another program holds open')
    const dir = folder()
    fs.writeFileSync(path.join(dir, 'board'), 'old')
    fs.writeFileSync(path.join(dir, 'temp'), 'new')
    const fd = fs.openSync(path.join(dir, 'board'), 'r')
    setTimeout(() => fs.closeSync(fd), 300)
    const started = Date.now()
    expect(await replaceWithRetry(path.join(dir, 'temp'), path.join(dir, 'board'), 2000)).toBe('moved')
    expect(Date.now() - started).toBeGreaterThanOrEqual(250)
    expect(fs.readFileSync(path.join(dir, 'board'), 'utf8')).toBe('new')
  })

  it('rule 17: gives up after the wait, leaving the target and the temporary file as they were', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows refuses to replace a file another program holds open')
    const dir = folder()
    fs.writeFileSync(path.join(dir, 'board'), 'old')
    fs.writeFileSync(path.join(dir, 'temp'), 'new')
    const fd = fs.openSync(path.join(dir, 'board'), 'r')
    try {
      expect(await replaceWithRetry(path.join(dir, 'temp'), path.join(dir, 'board'), 200)).toBe('busy')
    } finally {
      fs.closeSync(fd)
    }
    expect(fs.readFileSync(path.join(dir, 'board'), 'utf8')).toBe('old')
    expect(fs.readFileSync(path.join(dir, 'temp'), 'utf8')).toBe('new')
  })

  it('rule 14: asks before every try whether the file is unchanged, and moves nothing once it has changed', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows refuses to replace a file another program holds open')
    const dir = folder()
    fs.writeFileSync(path.join(dir, 'board'), 'old')
    fs.writeFileSync(path.join(dir, 'temp'), 'new')
    const fd = fs.openSync(path.join(dir, 'board'), 'r+')
    setTimeout(() => {
      fs.ftruncateSync(fd, 0)
      fs.writeSync(fd, 'arrived', 0)
      fs.closeSync(fd)
    }, 200)
    let asked = 0
    const unchanged = () => {
      asked++
      return fs.readFileSync(path.join(dir, 'board'), 'utf8') === 'old'
    }
    expect(await replaceWithRetry(path.join(dir, 'temp'), path.join(dir, 'board'), 2000, unchanged)).toBe('changed')
    expect(asked).toBeGreaterThan(2)
    expect(fs.readFileSync(path.join(dir, 'board'), 'utf8')).toBe('arrived')
    expect(fs.readFileSync(path.join(dir, 'temp'), 'utf8')).toBe('new')
  })

  it('places a new file only where none is, and never over one', () => {
    const dir = folder()
    fs.writeFileSync(path.join(dir, 'temp'), 'new')
    fs.writeFileSync(path.join(dir, 'taken'), 'theirs')
    expect(placeNew(path.join(dir, 'temp'), path.join(dir, 'taken'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'taken'), 'utf8')).toBe('theirs')
    expect(placeNew(path.join(dir, 'temp'), path.join(dir, 'free'))).toBe(true)
    expect(fs.readdirSync(dir).sort()).toEqual(['free', 'taken'])
  })

  it('removes only the temporary files of the same owner', () => {
    const dir = folder()
    const mine = tempPath(dir, 'naky')
    const theirs = tempPath(dir, 'yoru')
    const longer = tempPath(dir, 'naky-laptop') // begins with this device's name and a dash
    for (const f of [mine, theirs, longer, path.join(dir, 'Moodboard.board.jsonl')]) fs.writeFileSync(f, 'x')
    removeStrayTemps(dir, 'naky')
    expect(fs.readdirSync(dir).sort()).toEqual([path.basename(theirs), path.basename(longer), 'Moodboard.board.jsonl'].sort())
    removeStrayTemps(dir, 'naky-laptop')
    expect(fs.readdirSync(dir).sort()).toEqual([path.basename(theirs), 'Moodboard.board.jsonl'].sort())
  })
})
