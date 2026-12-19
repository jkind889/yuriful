/** Only a fresh agent upload gets a receipt. A draft alone never authorises deleting a library file. */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parseProposal, type Proposal, type ProposalItem } from '../src/model/proposals/index.ts'
import { findImageFile, reducedId } from '../src/model/vaultNames.ts'
import { companionPath } from './imageCompanion.ts'

function plainDir(dir: string): boolean {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory()) throw Error('Unexpected directory or link')
  return true
}

function read(file: string): Buffer {
  if (!fs.lstatSync(file).isFile()) throw Error('Unexpected file or link')
  return fs.readFileSync(file)
}

function receipts(folder: string, local: string): string {
  for (const dir of [path.join(folder, '.yuriful'), path.dirname(local), local, path.join(folder, 'assets')]) {
    if (!plainDir(dir)) throw Error('Missing vault directory')
  }
  return path.join(local, 'proposal-uploads')
}

// Bind the receipt to the exact name, bytes and generated Markdown. Never take a path from a receipt.
function fingerprint(file: string, picture: Uint8Array, companion: string | Buffer): string {
  return createHash('sha256').update(file).update('\0').update(createHash('sha256').update(picture).digest()).update(companion).digest('hex')
}

export function rememberUpload(folder: string, local: string, id: string, file: string, picture: Uint8Array, companion: string): void {
  try {
    const key = reducedId(id)
    if (!/^[a-f0-9]{32}$/.test(key)) return
    const dir = receipts(folder, local)
    if (!plainDir(dir)) fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, key), fingerprint(file, picture, companion), { flag: 'wx' })
  } catch {
    // No trustworthy receipt means keeping the picture.
  }
}

function* files(dir: string, pattern: RegExp): Generator<string> {
  if (!plainDir(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) throw Error('Cannot check linked content')
    if (entry.isDirectory()) yield* files(file, pattern)
    else if (pattern.test(entry.name)) yield file
  }
}

function protectProposal(p: Proposal, candidates: Set<string>): void {
  for (const row of p.items) {
    if (row.kind === 'add-image' && (p.inbox || row.outcome?.state !== 'rejected')) candidates.delete(reducedId(row.asset))
  }
}

/** Check all candidates together. Unlike the normal lists, unreadable content must stop cleanup. */
function protectReferences(folder: string, candidates: Set<string>, replay: (file: string) => unknown): void {
  const internal = path.join(folder, '.yuriful')
  for (const file of files(path.join(internal, 'proposals'), /\.json$/i)) {
    const p = parseProposal(JSON.parse(read(file).toString('utf8')))
    if (!p) throw Error('Cannot check proposal')
    protectProposal(p, candidates)
  }
  if (!candidates.size) return

  // Markdown can embed the filename, and ids on disk can have different punctuation.
  const protect = (text: string) => {
    const normal = reducedId(text).toLowerCase()
    for (const key of candidates) if (normal.includes(key)) candidates.delete(key)
  }
  const check = (file: string, history = false) => {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(read(file))
    if (/\.md$/i.test(file)) return protect(text)
    if (/\.json$/i.test(file)) return protect(JSON.stringify(JSON.parse(text)))
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      const record = JSON.parse(line)
      // Plain operations carry the entire id. Only a compact set of assetId may split it.
      if (history && record.ops.some((op: { d?: object }) => op.d && Object.hasOwn(op.d, 'assetId'))) {
        return protect(JSON.stringify(replay(file)))
      }
      protect(JSON.stringify(record))
    }
  }
  for (const name of ['boards', 'notes', 'stash', 'inbox']) {
    for (const file of files(path.join(folder, name), /\.(md|jsonl|json)$/i)) {
      if (!candidates.size) return
      check(file)
    }
  }
  const devices = path.join(internal, 'local')
  for (const device of fs.readdirSync(devices, { withFileTypes: true })) {
    if (device.isSymbolicLink()) throw Error('Cannot check linked history')
    if (!device.isDirectory()) continue
    for (const name of ['boards', 'bin', 'history', 'note-bin']) {
      for (const file of files(path.join(devices, device.name, name), /\.(md|jsonl)$/i)) {
        if (!candidates.size) return
        check(file, name === 'history' || /\.history\.jsonl$/i.test(file))
      }
    }
  }
}

/** Called after durable outcomes, inside the board queues. No awaits between checking and unlinking. */
export function settleUploads(folder: string, local: string, rows: ProposalItem[], drafting: Iterable<Proposal>, replay: (file: string) => unknown): void {
  const dir = receipts(folder, local)
  if (!plainDir(dir)) return
  const candidates = new Set<string>()
  for (const row of rows) {
    if (row.kind !== 'add-image') continue
    const key = reducedId(row.asset)
    if (!/^[a-f0-9]{32}$/.test(key)) continue
    const receipt = path.join(dir, key)
    if (!fs.existsSync(receipt)) continue
    if (row.outcome?.state === 'accepted') {
      if (/^[a-f0-9]{64}$/.test(read(receipt).toString())) fs.unlinkSync(receipt)
      candidates.delete(key)
    } else if (row.outcome?.state === 'rejected') candidates.add(key)
  }
  for (const p of drafting) protectProposal(p, candidates)
  if (!candidates.size) return
  protectReferences(folder, candidates, replay)
  const assets = path.join(folder, 'assets')
  const names = fs.readdirSync(assets)
  for (const key of candidates) {
    const file = findImageFile(key, names)
    if (!file) continue
    const receipt = path.join(dir, key)
    const picture = path.join(assets, file)
    const companion = companionPath(folder, file)
    if (read(receipt).toString() !== fingerprint(file, read(picture), read(companion))) continue
    fs.unlinkSync(picture)
    fs.unlinkSync(companion)
    fs.unlinkSync(receipt)
  }
}
