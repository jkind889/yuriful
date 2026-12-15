import { createEmptyDoc, parseDoc, serializeDoc } from '../doc.ts'
import { plainTextOf } from '../textDoc.ts'
import type {
  BlockNode, BoardDoc, FontId, FrameRecord, FrameWireRecord, ImageRecord,
  InlineRun, ListItemNode, ObjectRecord, TaskItemNode, TextRecord,
} from '../types.ts'
import { imageFileName } from '../vaultNames.ts'
import { FRAME_EDGES, sameWireEndpoints } from '../wires.ts'
import type { ReadingOrder } from './boardToMarkdown.ts'

/** Stand-in ordering function of the shape fixed in docs/agent-canvas-slice-4-plan.md: ids in, the same ids in reading order out. */
export type BlockOrder = ReadingOrder

export interface ReadingFixture {
  doc: BoardDoc
  file: string
  imageFiles: Map<string, string | null>
}

// ---- Stand-in order functions (not rules R2–R6) -------------------------------------------

export const asGivenOrder: BlockOrder = (ids) => [...ids]
export const byIdAscOrder: BlockOrder = (ids) => [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
export const byIdDescOrder: BlockOrder = (ids) => [...ids].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0))
export const reverseGivenOrder: BlockOrder = (ids) => [...ids].reverse()

export function explicitOrder(ranks: readonly string[]): BlockOrder {
  const index = new Map(ranks.map((id, i) => [id, i]))
  return (ids) =>
    ids
      .map((id, i) => ({ id, rank: index.get(id) ?? ranks.length + i }))
      .sort((a, b) => a.rank - b.rank)
      .map((x) => x.id)
}

// ---- Record and block builders ------------------------------------------------------------

export type RunMarks = Omit<InlineRun, 'text'>
export const run = (text: string, marks: RunMarks = {}): InlineRun => ({ text, ...marks })
export const para = (...content: Array<InlineRun | string>): BlockNode =>
  content.length > 0 ? { type: 'paragraph', content: content.map((c) => (typeof c === 'string' ? run(c) : c)) } : { type: 'paragraph' }
export const heading = (level: 1 | 2 | 3, ...content: Array<InlineRun | string>): BlockNode => ({
  type: 'heading',
  level,
  ...(content.length > 0 && { content: content.map((c) => (typeof c === 'string' ? run(c) : c)) }),
})
export const bulletList = (...items: BlockNode[][]): BlockNode => ({ type: 'bulletList', items: items.map((blocks): ListItemNode => ({ blocks })) })
export const orderedList = (start: number | undefined, ...items: BlockNode[][]): BlockNode => ({
  type: 'orderedList',
  ...(start !== undefined && start > 1 && { start }),
  items: items.map((blocks): ListItemNode => ({ blocks })),
})
export const taskList = (...items: Array<[checked: boolean, blocks: BlockNode[]]>): BlockNode => ({
  type: 'taskList',
  items: items.map(([checked, blocks]): TaskItemNode => ({ checked, blocks })),
})
export const quote = (...blocks: BlockNode[]): BlockNode => ({ type: 'blockquote', blocks })
export const codeBlock = (text: string): BlockNode => ({ type: 'codeBlock', text })
export const divider: BlockNode = { type: 'divider' }

export const makeFrame = (id: string, patch: Partial<FrameRecord> = {}): FrameRecord => ({
  id, name: `Frame ${id}`, left: 0, top: 0, width: 400, height: 300, ...patch,
})
export const makeImage = (id: string, patch: Partial<ImageRecord> = {}): ImageRecord => ({
  type: 'image', id, assetId: `asset-${id}`, left: 20, top: 20, angle: 0, scaleX: 1, scaleY: 1, ...patch,
})
export const makeText = (id: string, text: string, patch: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text', id, left: 20, top: 20, angle: 0, text, fontSize: 16, width: 240, ...patch,
})
export function makeBlocksText(id: string, blocks: BlockNode[], patch: Partial<TextRecord> = {}): TextRecord {
  const cloned = structuredClone(blocks)
  return { type: 'text', id, left: 20, top: 20, angle: 0, text: plainTextOf(cloned), fontSize: 16, width: 240, blocks: cloned, ...patch }
}
export const makeCaption = (id: string, imageId: string, text: string, patch: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text', id, left: 20, top: 220, angle: 0, text, fontSize: 14, width: 200, captionOf: imageId, ...patch,
})
export const makeWire = (id: string, fromFrameId: string, toFrameId: string, patch: Partial<FrameWireRecord> = {}): FrameWireRecord => ({
  id, fromFrameId, fromEdge: 'right', toFrameId, toEdge: 'left', ...patch,
})

export function makeDoc(patch: Partial<BoardDoc> = {}): BoardDoc {
  const base = createEmptyDoc()
  return {
    ...base,
    title: patch.title ?? 'Test board',
    frames: patch.frames ? structuredClone(patch.frames) : [],
    objects: patch.objects ? structuredClone(patch.objects) : [],
    ...(patch.wires && patch.wires.length > 0 && { wires: structuredClone(patch.wires) }),
    viewport: patch.viewport ? { ...patch.viewport } : base.viewport,
    ...(patch.appearance && { appearance: structuredClone(patch.appearance) }),
  }
}

export function assertLoadableDoc(doc: BoardDoc, context: string): void {
  if (!parseDoc(serializeDoc(doc))) throw new Error(`${context}: fixture is not loadable by parseDoc`)
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}

// ---- Markdown inspection helpers ----------------------------------------------------------

/** Anchor line for a stored id: `^` plus its letters and digits of any alphabet, and its hyphens. */
export const anchorOf = (id: string): string => `^${id.replace(/[^\p{L}\p{N}-]/gu, '')}`

/** Every line in `markdown` that holds only a standalone anchor (`^<id>`). */
export const standaloneAnchors = (markdown: string): string[] =>
  markdown.split('\n').filter((line) => /^\^[\p{L}\p{N}-]+$/u.test(line))

/** Removes a backslash immediately before any CommonMark ASCII punctuation character in one pass (R15). */
export const unescapeMarkdown = (text: string): string =>
  text.replace(/\\([!"#$%&'()*+,./:;<=>?@[\\\]^_`{|}~-])/g, '$1')

export const openingHeader = (file: string, title: string): string =>
  `<!-- Written by Yuriful from "${file}". Changes made to this file are not read. -->\n\n# ${title}`

// ---- Seeded PRNG and random board generator (200 boards) ----------------------------------

interface Rng {
  next(): number
  int(min: number, max: number): number
  pick<T>(items: readonly T[]): T
  chance(probability: number): boolean
}

function createRng(seed: number): Rng {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p) => next() < p,
  }
}

const TITLES = ['Moodboard', 'Blonde review', 'Issue 04', 'Color study', 'Autumn sleeves']
const FRAME_NAMES = ['Sleeves', 'Notes', 'Typography', 'References', 'Details', 'Outtakes']
const FONTS: readonly FontId[] = ['serif', 'mono', 'hand', 'display']
const WORD_POOL = [
  'warm grain', 'matte sleeve', 'quiet orange', '2 * 3 * 4', 'snake_case', '[bracketed]',
  'a < b &amp; c', '~approx~', 'back\\slash', 'plain & simple', '1. not a list',
  '#tag here', '>not a quote', '-dash start', '=== line',
]
const CODE_SAMPLES = ['const x = 1', 'a * b _ c [d]', 'use ```fence``` here', 'line 1\nline 2', '# not heading &amp;']
const IMAGE_NAMES = ['cover.jpg', 'Train window.png', 'still [draft].png', 'sleeve_01.webp', 'My Photo (2).png']

function randomRuns(rng: Rng, frameIds: readonly string[], inHeading: boolean, allowCode: boolean): InlineRun[] {
  const runs: InlineRun[] = []
  const count = rng.int(1, 3)
  for (let i = 0; i < count; i++) {
    const base = rng.pick(WORD_POOL)
    const r: InlineRun = { text: i > 0 ? ` ${base}` : base }
    if (!inHeading && rng.chance(0.25)) r.bold = true
    if (rng.chance(0.25)) r.italic = true
    if (rng.chance(0.15)) r.underline = true
    if (rng.chance(0.2)) r.strike = true
    if (allowCode && rng.chance(0.2)) r.code = true
    if (rng.chance(0.15)) r.font = rng.pick(FONTS)
    if (frameIds.length > 0 && rng.chance(0.2)) r.link = rng.pick(frameIds)
    runs.push(r)
  }
  return runs
}

function randomBlock(rng: Rng, frameIds: readonly string[], depth: number): BlockNode {
  const kinds = depth < 3
    ? (['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock', 'divider'] as const)
    : (['paragraph', 'heading', 'codeBlock', 'divider'] as const)
  switch (rng.pick(kinds)) {
    case 'paragraph':
      return { type: 'paragraph', content: randomRuns(rng, frameIds, false, true) }
    case 'heading':
      return { type: 'heading', level: rng.pick([1, 2, 3] as const), content: randomRuns(rng, frameIds, true, true) }
    case 'bulletList':
      return { type: 'bulletList', items: Array.from({ length: rng.int(1, 3) }, () => ({ blocks: Array.from({ length: rng.int(1, 2) }, () => randomBlock(rng, frameIds, depth + 1)) })) }
    case 'orderedList': {
      const start = rng.chance(0.4) ? rng.int(2, 12) : undefined
      return { type: 'orderedList', ...(start !== undefined && { start }), items: Array.from({ length: rng.int(1, 3) }, () => ({ blocks: Array.from({ length: rng.int(1, 2) }, () => randomBlock(rng, frameIds, depth + 1)) })) }
    }
    case 'taskList':
      return { type: 'taskList', items: Array.from({ length: rng.int(1, 3) }, () => ({ checked: rng.chance(0.5), blocks: [randomBlock(rng, frameIds, depth + 1)] })) }
    case 'blockquote':
      return { type: 'blockquote', blocks: Array.from({ length: rng.int(1, 2) }, () => randomBlock(rng, frameIds, depth + 1)) }
    case 'codeBlock':
      return { type: 'codeBlock', text: rng.pick(CODE_SAMPLES) }
    case 'divider':
      return { type: 'divider' }
  }
}

/** Deterministic `parseDoc`-valid board generator covering frames, texts, images, captions, wires and loose cards. */
export function generateSeededBoard(seed: number): ReadingFixture {
  const rng = createRng(seed)
  const title = `${rng.pick(TITLES)} ${seed}`
  const file = `${title}.board.jsonl`
  const frames: FrameRecord[] = Array.from({ length: rng.int(0, 4) }, (_, i) =>
    makeFrame(`fr-s${seed}-${i}`, {
      name: `${rng.pick(FRAME_NAMES)} ${i + 1}`,
      left: i * 480,
      top: rng.int(0, 200),
      width: rng.int(260, 520),
      height: rng.int(220, 420),
      ...(rng.chance(0.25) && { locked: true as const }),
    }),
  )
  const frameIds = frames.map((f) => f.id)
  const objects: ObjectRecord[] = []
  const imageFiles = new Map<string, string | null>()
  let captionIdx = 0

  for (let i = 0, cardCount = rng.int(0, 12); i < cardCount; i++) {
    const owner = frameIds.length > 0 && rng.chance(0.72) ? rng.pick(frameIds) : undefined
    const left = rng.int(-200, 1800)
    const top = rng.int(-200, 1000)
    const angle = rng.chance(0.3) ? rng.int(-45, 45) : 0
    const locked = rng.chance(0.2) ? ({ locked: true as const }) : {}

    if (rng.chance(0.38)) {
      const id = `im-s${seed}-${i}`
      const assetId = `ast-s${seed}-${i}`
      objects.push(makeImage(id, {
        assetId, left, top, angle, scaleX: rng.int(5, 20) / 10, scaleY: rng.int(5, 20) / 10,
        ...(owner && { frameId: owner }),
        ...(rng.chance(0.3) && { crop: { x: 4, y: 8, width: 120, height: 90 } }),
        ...locked,
      }))
      if (rng.chance(0.15)) {
        imageFiles.set(assetId, null)
      } else {
        const name = rng.pick(IMAGE_NAMES)
        const type = name.endsWith('.jpg') ? 'image/jpeg' : name.endsWith('.webp') ? 'image/webp' : 'image/png'
        imageFiles.set(assetId, imageFileName({ id: assetId, name, type }))
      }
      if (rng.chance(0.45)) {
        const capWords = rng.pick(WORD_POOL)
        objects.push(makeCaption(`cp-s${seed}-${captionIdx++}`, id, capWords, {
          left: left + rng.int(-50, 50), top: top + 160,
          ...(owner && { frameId: owner }),
          ...(capWords.length >= 4 && rng.chance(0.5) && { spans: [{ start: 0, end: 4, italic: true }] }),
        }))
      }
    } else {
      const id = `tx-s${seed}-${i}`
      const roll = rng.next()
      if (roll < 0.15) {
        objects.push(makeText(id, '', { left, top, angle, ...(owner && { frameId: owner }), ...locked }))
      } else if (roll < 0.5) {
        const line1 = rng.pick(WORD_POOL)
        const text = rng.chance(0.5) ? `${line1}\n${rng.pick(WORD_POOL)}` : line1
        const headings = rng.chance(0.4) ? [rng.pick([1, 2, 3] as const)] : undefined
        const spans = text.length >= 5 && rng.chance(0.6)
          ? [{
              start: 0, end: 4,
              ...(rng.chance(0.5) && !(headings && headings[0]) && { bold: true as const }),
              ...(rng.chance(0.5) && { italic: true as const }),
              ...(rng.chance(0.3) && { underline: true as const }),
              ...(rng.chance(0.3) && { strike: true as const }),
              ...(frameIds.length > 0 && rng.chance(0.3) && { link: rng.pick(frameIds) }),
            }]
          : undefined
        objects.push(makeText(id, text, {
          left, top, angle, ...(owner && { frameId: owner }), ...(headings && { headings }), ...(spans && { spans }),
          ...(rng.chance(0.3) && { font: rng.pick(FONTS) }),
          ...(rng.chance(0.25) && { align: rng.pick(['center', 'right'] as const) }),
          ...(rng.chance(0.25) && { color: '#2f5d8a' }),
          ...(rng.chance(0.25) && { surface: 'card' as const }),
          ...locked,
        }))
      } else {
        const blocks = Array.from({ length: rng.int(1, 3) }, () => randomBlock(rng, frameIds, 1))
        objects.push(makeBlocksText(id, blocks, {
          left, top, angle, ...(owner && { frameId: owner }),
          ...(rng.chance(0.25) && { height: rng.int(80, 260) }),
          ...(rng.chance(0.25) && { surface: 'card' as const }),
          ...locked,
        }))
      }
    }
  }

  const wires: FrameWireRecord[] = []
  if (frameIds.length >= 2) {
    for (let i = 0, attempts = rng.int(0, 4); i < attempts; i++) {
      const fromFrameId = rng.pick(frameIds)
      const toFrameId = rng.pick(frameIds)
      if (fromFrameId === toFrameId) continue
      const candidate = makeWire(`wr-s${seed}-${wires.length}`, fromFrameId, toFrameId, {
        fromEdge: rng.pick(FRAME_EDGES), toEdge: rng.pick(FRAME_EDGES), ...(rng.chance(0.5) && { arrow: true as const }),
      })
      if (!wires.some((w) => sameWireEndpoints(w, candidate))) wires.push(candidate)
    }
  }

  const doc = parseDoc(serializeDoc(makeDoc({ title, frames, objects, wires })))
  if (!doc) throw new Error(`seed=${seed}: generated board failed parseDoc`)
  return { doc, file, imageFiles }
}
