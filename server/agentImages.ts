import path from 'node:path'
import { readingItems } from '../src/model/reading/boardToMarkdown.ts'
import { readingOrderOf } from '../src/model/reading/order.ts'
import { findReadingItem } from '../src/model/reading/readingViews.ts'
import { ask, type Proposer } from './agentProposals.ts'
import type { ImageMatch } from './imageLibrary.ts'
import type { LiveAnswer } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { checkFolder, chooseBoard } from './readingFolder.ts'

interface ImageInput {
  action:'list'|'claim'|'describe'|'similar'
  limit?:number
  asset?:string
  description?:string
  board?:string
  item?:string
}

export async function agentImages(folder:string,input:ImageInput,context:Proposer={}): Promise<LiveAnswer> {
  try {
    const root = checkFolder(folder)
    const running = await findRunningVault(root)
    if (!running) throw Error('Start Yuriful on this folder to use the image library.')
    const {action} = input
    let asset = input.asset
    if (action === 'similar') {
      const {doc} = await chooseBoard(root, input.board ?? '')
      const hit = findReadingItem(readingItems(doc,readingOrderOf(doc)), input.item ?? '')
      if (!hit.found || hit.item.kind !== 'image') throw Error('Choose a picture by its label or id.')
      asset = hit.item.image.assetId
    }
    const response = await ask(running, 'POST', '/api/images/' + action,
      JSON.stringify({...input, asset}), 'application/json',context.agent ?? 'Agent')
    const result = response?.json
    if (!result?.ok) throw Error(String(result?.detail ?? 'Check that Yuriful is still running.'))
    let text: string
    if (action === 'list') {
      text = 'Images awaiting descriptions: ' + result.waiting + '. Available to claim: ' + result.available + '.'
    } else if (action === 'claim') {
      const batch = result.batch as {file:string;item:string;asset:string;name:string}[]
      text = batch.map(r => [r.file + ' ^' + r.item, 'Asset: ' + r.asset, ...(context.remote ? [] : [path.join(root,'assets',r.name)])].join('\n')).join('\n\n') || 'No images available to claim.'
    } else if (action === 'similar') {
      text = (result.matches as ImageMatch[]).map(r => r.file + ' ^' + r.item + ' · ' + r.score.toFixed(3) + ' · ' + r.description).join('\n') || 'No other pictures found.'
      if (result.skipped) text += '\nPictures skipped: ' + result.skipped
    } else text = 'Saved the agent description for ' + asset + '.'
    return {ok:true,text:text + '\n'}
  } catch (e) {
    return {ok:false,sentence:e instanceof Error ? e.message : 'Could not open the image library.'}
  }
}
