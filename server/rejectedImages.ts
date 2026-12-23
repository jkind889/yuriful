/** Only a fresh agent upload gets a receipt. A draft alone never authorises deleting a library file. */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parseProposal, supersessions, type Proposal, type ProposalItem } from '../src/model/proposals/index.ts'
import { findImageFiles, reducedId } from '../src/model/vaultNames.ts'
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

// Receipt checks and removal run together under the board queues. Bound memory even for a 250 MB original.
function fileDigest(full: string) {
  if (!fs.lstatSync(full).isFile()) throw Error('Unexpected file or link')
  const fd = fs.openSync(full, 'r')
  try {
    const hash = createHash('sha256')
    const block = Buffer.allocUnsafe(256 * 1024)
    for (;;) {
      const size = fs.readSync(fd, block)
      if (!size) return hash.digest()
      hash.update(block.subarray(0, size))
    }
  } finally { fs.closeSync(fd) }
}

// Bind the receipt to the exact name, bytes and generated Markdown. Never take a path from a receipt.
function fingerprint(file: string, digest: Buffer, companion: string | Buffer | null): string {
  return createHash('sha256').update(file).update('\0').update(digest).update(companion ?? '\0video').digest('hex')
}

export function rememberUpload(folder: string, local: string, id: string, file: string, picture: Uint8Array | { digest: Buffer } | null, companion: string | null): void {
  try {
    const key = reducedId(id)
    if (!/^[a-f0-9]{32}$/.test(key)) return
    const dir = receipts(folder, local)
    if (!plainDir(dir)) fs.mkdirSync(dir)
    const digest = picture === null ? fileDigest(path.join(folder, 'assets', file))
      : 'digest' in picture ? picture.digest : createHash('sha256').update(picture).digest()
    fs.writeFileSync(path.join(dir, key), fingerprint(file, digest, companion), { flag: 'wx' })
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

export function proposalAssets(row: ProposalItem): string[] {
  if (row.kind === 'add-video') return [row.asset, row.posterAsset, ...row.keyframeAssets ?? []]
  return row.kind === 'add-image' ? [row.asset] : []
}

/** `replaced`: another proposal took this one's place, so a row nobody decided can never be accepted. */
function protectProposal(p: Proposal, candidates: Set<string>, replaced = false): void {
  for (const row of p.items) {
    const gone = row.outcome ? row.outcome.state === 'rejected' : replaced
    if (p.inbox || p.captures?.some(c => c.n === row.n) || !gone) {
      for (const id of proposalAssets(row)) candidates.delete(reducedId(id))
    }
  }
}

/** Check all candidates together. Unlike the normal lists, unreadable content must stop cleanup. */
function protectReferences(folder: string, candidates: Set<string>, replay: (file: string) => unknown): void {
  const internal = path.join(folder, '.yuriful')
  const boards = new Map<string, Proposal[]>()
  for (const file of files(path.join(internal, 'proposals'), /\.json$/i)) {
    const p = parseProposal(JSON.parse(read(file).toString('utf8')))
    if (!p) throw Error('Cannot check proposal')
    const list = boards.get(p.board)
    if (list) list.push(p)
    else boards.set(p.board, [p])
  }
  for (const proposals of boards.values()) {
    const replaced = supersessions(proposals)
    for (const p of proposals) protectProposal(p, candidates, replaced.has(p.id))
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
      if (history && record.ops.some((op: { d?: object }) => op.d && ['assetId', 'posterAssetId', 'keyframeAssetIds'].some(k => Object.hasOwn(op.d!, k)))) {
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
  settleReceipts(folder, local, rows.flatMap(row => proposalAssets(row).map(id => ({ id, state: row.outcome?.state }))), drafting, replay)
}

export function settleReceipts(folder: string, local: string, uploads: { id: string; state?: string }[], drafting: Iterable<Proposal>, replay: (file: string) => unknown): void {
  const dir = receipts(folder, local)
  if (!plainDir(dir)) return
  const candidates = new Set<string>()
  for (const { id, state } of uploads) {
    const key = reducedId(id)
    if (!/^[a-f0-9]{32}$/.test(key)) continue
    const receipt = path.join(dir, key)
    if (!fs.existsSync(receipt)) continue
    if (state === 'accepted') {
      if (/^[a-f0-9]{64}$/.test(read(receipt).toString())) fs.unlinkSync(receipt)
      candidates.delete(key)
    } else if (state === 'rejected') candidates.add(key)
  }
  for (const p of drafting) protectProposal(p, candidates)
  if (!candidates.size) return
  protectReferences(folder, candidates, replay)
  const assets = path.join(folder, 'assets')
  const filesById = findImageFiles(candidates, fs.readdirSync(assets))
  for (const key of candidates) {
    const file = filesById.get(key)
    if (!file) continue
    const receipt = path.join(dir, key)
    const picture = path.join(assets, file)
    const companion = companionPath(folder, file)
    const video = /\.(mp4|webm)$/i.test(file)
    if (video && fs.lstatSync(companion, { throwIfNoEntry: false })) continue
    if (read(receipt).toString() !== fingerprint(file, fileDigest(picture), video ? null : read(companion))) continue
    fs.unlinkSync(picture)
    if (!video) fs.unlinkSync(companion)
    fs.unlinkSync(receipt)
  }
}
