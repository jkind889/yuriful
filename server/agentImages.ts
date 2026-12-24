import path from 'node:path'
import { readingItems } from '../src/model/reading/boardToMarkdown.ts'
import { readingOrderOf } from '../src/model/reading/order.ts'
import { findReadingItem } from '../src/model/reading/readingViews.ts'
import { ask, type Proposer } from './agentProposals.ts'
import { thumbnail } from './vision.ts'
import type { ImageMatch, Reference } from './imageLibrary.ts'
import type { LiveAnswer, VideoStill } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { checkFolder, chooseBoard } from './readingFolder.ts'

interface ImageInput {
  action:'list'|'claim'|'describe'|'similar'
  limit?:number
  asset?:string
  description?:string
  board?:string
  item?:string
  scope?:string
}

/** Where a picture is, in the words the other tools take: a board's file and item, or a Stash capture. */
const whereOf = (r: { file: string; item: string; capture?: string }) =>
  [r.file && r.file + ' ^' + r.item, r.capture && 'Stash capture ' + r.capture].filter(Boolean).join(' · ')

export async function agentImages(folder:string,input:ImageInput,context:Proposer={}): Promise<LiveAnswer> {
  try {
    const root = checkFolder(folder)
    const running = await findRunningVault(root)
    if (!running) throw Error('Start Yuriful on this folder to use the image library.')
    const {action} = input
    let asset = input.asset
    if (action === 'similar' && asset === undefined) {
      const {doc} = await chooseBoard(root, input.board ?? '')
      const hit = findReadingItem(readingItems(doc,readingOrderOf(doc)), input.item ?? '')
      if (!hit.found || hit.item.kind !== 'image') throw Error('Choose a picture by its label or id.')
      asset = hit.item.image.assetId
    }
    const response = await ask(running, 'POST', '/api/images/' + action,
      JSON.stringify({...input, asset, ...(context.run && {run: context.run})}), 'application/json',context.agent ?? 'Agent')
    const result = response?.json
    if (!result?.ok) throw Error(String(result?.detail ?? 'Check that Yuriful is still running.'))
    let text: string
    const stills: VideoStill[] = []
    if (action === 'list') {
      text = 'Images awaiting descriptions: ' + result.waiting + '. Available to claim: ' + result.available + '.'
    } else if (action === 'claim') {
      const entries: string[] = []
      for (const r of result.batch as Reference[]) {
        const lines = [whereOf(r), 'Asset: ' + r.asset]
        if (r.video) {
          lines.push('Kind: video' + (r.video.durationSec ? ' (' + r.video.durationSec + ' s)' : ''))
          for (const { label, file } of r.video.stills) {
            const full = path.join(root, 'assets', file)
            if (!context.remote) lines.push(label + ': ' + full)
            else {
              const preview = await thumbnail(full, 512).catch(() => '')
              if (preview) stills.push({ label: r.asset + ' · ' + label, data: preview.split(',')[1]!, mimeType: 'image/webp' })
              else lines.push(label + ' unavailable.')
            }
          }
        } else if (!context.remote) lines.push(path.join(root, 'assets', r.name))
        entries.push(lines.join('\n'))
      }
      text = entries.join('\n\n') || 'No images available to claim.'
    } else if (action === 'similar') {
      text = (result.matches as ImageMatch[]).map(r => whereOf(r) + ' · ' + r.score.toFixed(3) + ' · ' + r.description).join('\n') || 'No other pictures found.'
      if (result.skipped) text += '\nPictures skipped: ' + result.skipped
    } else text = 'Saved the agent description for ' + asset + '.'
    return {ok:true,text:text + '\n', ...(stills.length && { stills })}
  } catch (e) {
    return {ok:false,sentence:e instanceof Error ? e.message : 'Could not open the image library.'}
  }
}
