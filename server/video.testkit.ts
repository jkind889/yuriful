import fs from 'node:fs'
import path from 'node:path'
import { wholeSave } from './testing.ts'
import { makePng } from './proposals.testkit.ts'

export const mp4 = Buffer.concat([Buffer.from('000000146674797069736f6d', 'hex'), Buffer.alloc(1024)])
export const webm = Buffer.from('1a45dfa342868101', 'hex')

export function videoBoard(folder: string) {
  const board = 'Moving.board.jsonl'
  const assets = path.join(folder, 'assets')
  fs.mkdirSync(assets, { recursive: true })
  fs.writeFileSync(path.join(assets, 'Waves-ocean.mp4'), mp4)
  const frames = ['poster', 'first', 'middle', 'last']
  for (const [i, name] of frames.entries()) fs.writeFileSync(path.join(assets, 'still-' + name + '.png'), makePng(30 + i, 20))
  const text = wholeSave({
    title: 'Moving', frames: [], objects: [{
      type: 'video', assetId: 'ocean', id: 'clip', left: 20, top: 20, angle: 0, scaleX: 1, scaleY: 1,
      sourceWidth: 640, sourceHeight: 360, durationSec: 12.4, trimStartSec: 1.5, trimEndSec: 6,
      posterAssetId: 'poster', keyframeAssetIds: frames.slice(1),
    }],
  }, null, 'test', 'moving-id').text
  fs.writeFileSync(path.join(folder, 'boards', board), text)
  return { board, frames, text }
}
