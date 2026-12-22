import path from 'node:path'
import fs from 'node:fs'
import { findImageFiles, imageNameOfFile, imageTypeOfFileName } from '../src/model/vaultNames.ts'
import { referencedAssetIds } from '../src/model/doc.ts'
import { ensureCompanion, readCompanion, updateCompanion } from './imageCompanion.ts'
import { readableBoards } from './readingFolder.ts'
import { listNames } from './files.ts'
import { embedding, model, similarity, thumbnail } from './vision.ts'
import type { Vault } from './vault.ts'

export interface Reference {
  video?: { durationSec?: number; stills: { label: string; file: string }[] }
  file: string
  title: string
  item: string
  asset: string
  name: string
  description: string
  seed?: string
}

// Only pictures still on a readable board. An upload from a rejected
// proposal, a deleted board or a previous Undo state is not a reference.
async function references(folder: string) {
  const boards = await readableBoards(folder)
  const names = listNames(path.join(folder, 'assets'))
  const seen = new Map<string, Reference>()
  for (const board of boards) {
    const files = findImageFiles(referencedAssetIds(board.doc.objects), names)
    for (const obj of board.doc.objects) {
      if (obj.type === 'text') continue
      const name = files.get(obj.assetId)
      const video = obj.type === 'video'
      if (!name || !imageTypeOfFileName(name).startsWith(video ? 'video/' : 'image/')) continue
      const stills: { label: string; file: string }[] = []
      if (video) {
        const add = (id: string, label: string) => {
          const file = files.get(id)
          if (file && imageTypeOfFileName(file).startsWith('image/') && fs.lstatSync(path.join(folder, 'assets', file), { throwIfNoEntry: false })?.isFile()) {
            stills.push({ label, file })
          }
        }
        if (obj.posterAssetId) add(obj.posterAssetId, 'Poster')
        obj.keyframeAssetIds?.forEach((id, i) => add(id, 'Frame ' + (i + 1)))
      }
      const known = seen.get(obj.assetId)
      if (known && (!known.video || known.video.stills.length >= stills.length)) {
        if (!known.description && obj.agentDescription) known.description = known.seed = obj.agentDescription
        continue
      }
      const info = readCompanion(folder, name)
      seen.set(obj.assetId, { file: board.file, title: board.doc.title, item: obj.id, asset: obj.assetId, name,
        description: info.owner || info.agent || known?.description || obj.agentDescription || '', seed:known?.seed || obj.agentDescription,
        ...(video && { video: { stills, durationSec: obj.durationSec } }) })
    }
  }
  return seen
}

export interface ImageMatch {
  file:string; title:string; asset:string; item:string; description:string; score:number; thumbnail:string
}

async function matches(folder: string, all: Map<string, Reference>, ref: Reference, withPictures: boolean, closed: () => boolean) {
  await model()
  const query = await embedding(folder, ref.name)
  const ranked: ImageMatch[] = []
  let skipped = 0
  for (const r of all.values()) {
    if (closed()) throw Error('Search stopped.')
    if (r.video || r.asset === ref.asset || r.name === ref.name) continue
    try {
      const score = similarity(query, await embedding(folder, r.name))
      ranked.push({file:r.file, title:r.title, item:r.item, asset:r.asset, description:r.description || imageNameOfFile(r.name), score, thumbnail:''})
    } catch { skipped++ }
  }
  ranked.sort((a,b) => b.score - a.score)
  const found = ranked.slice(0, 12)
  if (withPictures) {
    for (const hit of found) {
      if (closed()) break
      hit.thumbnail = await thumbnail(path.join(folder,'assets',all.get(hit.asset)!.name)).catch(() => '')
    }
  }
  return { matches:found, skipped }
}

interface Claim { agent:string; until:number }
const claims = new WeakMap<Vault, Map<string, Claim>>()

// Claiming is synchronous once the catalogue has been read. Leases are
// deliberately transient. A server restart makes unfinished work available.
export async function imageAction(vault: Vault, action: string, input: Record<string, unknown>, agent: string | null, closed: () => boolean) {
  const folder = vault.folder
  const all = await references(folder)
  const leases = claims.get(vault) ?? new Map<string, Claim>()
  claims.set(vault, leases)
  const now = Date.now()
  for (const [asset, lease] of leases) if (lease.until <= now || !all.has(asset)) leases.delete(asset)
  if (action === 'list' || action === 'claim') {
    if (!agent) throw Error('Connect an agent to take a batch.')
    const waiting = [...all.values()].filter(r => !r.description && (!r.video || r.video.stills.length > 0) && fs.lstatSync(path.join(folder,'assets',r.name), {throwIfNoEntry:false})?.isFile())
    const available = waiting.filter(r => !leases.has(r.asset))
    if (action === 'list') return { waiting:waiting.length, available:available.length }
    const limit = input.limit === undefined ? 5 : input.limit
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 10) throw Error('Choose 1 to 10 images.')
    const batch = available.slice(0, limit)
    for (const r of batch) leases.set(r.asset, {agent,until:now + 15 * 60_000})
    return { batch }
  }
  const ref = typeof input.asset === 'string' && all.get(input.asset)
  if (!ref) throw Error('Save this picture to a board first.')
  if (ref.video && action !== 'describe') throw Error('Choose a picture.')
  if (action === 'similar') return matches(folder, all, ref, !agent, closed)
  const source = imageNameOfFile(ref.name)
  if (action === 'describe') {
    if (!agent || leases.get(ref.asset)?.agent !== agent) throw Error('Claim this picture first. Claims last 15 minutes.')
    if (typeof input.description !== 'string' || !input.description.trim() || input.description.length > 2000) throw Error('Give a description of up to 2,000 characters.')
    if (ref.video && ref.description) throw Error('This video already has a description.')
    if (!ref.video) await ensureCompanion(folder,ref.name,source,ref.seed)
    await updateCompanion(folder,ref.name,{agent:input.description})
    leases.delete(ref.asset)
    vault.refreshPicture(ref.asset)
    return {}
  }
  if (agent || action !== 'details') throw Error('Open Image details in Yuriful.')
  if (input.look === true) {
    // The phone view reads what is known and makes no file.
    const known = readCompanion(folder, ref.name)
    return { details: { ...known, source: known.source || source, agent: known.agent || (ref.seed ?? '') } }
  }
  const details = await ensureCompanion(folder,ref.name,source,ref.seed)
  if (!('owner' in input)) return {details}
  if (typeof input.owner !== 'string' || input.owner.length > 2000 || typeof input.revision !== 'string') throw Error('Give a description of up to 2,000 characters.')
  const saved = await updateCompanion(folder,ref.name,{owner:input.owner,revision:input.revision})
  vault.refreshPicture(ref.asset)
  return {details:saved}
}
