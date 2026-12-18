import type { FrameRecord, Scene, TextRecord } from './types.ts'
import { foldCase } from './vaultNames.ts'
import { cardWikiLinks, rewriteWikiCard, type WikiRename, type WikiTarget } from './wikiLinks.ts'

/** X1, X3, X5. A directory of destinations and edges, without board geometry or note bodies. */
export interface WikiBoard {
  id: string
  file: string
  title: string
  frames: { id: string; name: string }[]
  cards: { id: string; label: string; noteFile?: string; links: WikiTarget[] }[]
  wires: { from: string; to: string }[]
}

export interface WikiIndex {
  notes: { path: string; links: WikiTarget[] }[]
  boards: WikiBoard[]
}

export function sameWikiTarget(a: WikiTarget, b: WikiTarget): boolean {
  return a.kind === b.kind && foldCase(a.name) === foldCase(b.name)
    && (a.kind !== 'frame' || (b.kind === 'frame' && foldCase(a.board) === foldCase(b.board)))
}

const noteName = (path: string) => path.replace(/\.md$/i, '')

export function wikiBoard(id: string, file: string, title: string, scene: Scene): WikiBoard {
  const captions = new Map(scene.objects.flatMap(o => o.type === 'text' && o.captionOf ? [[o.captionOf, o.text] as const] : []))
  return {
    id, file, title,
    frames: scene.frames.map(({ id, name }) => ({ id, name })),
    cards: scene.objects.map(o => {
      const noteFile = o.type === 'text' ? o.noteFile : undefined
      const words = o.type === 'text' ? o.text : captions.get(o.id) || o.agentDescription || ''
      const label = noteFile ? noteName(noteFile) : words.trim().split('\n', 1)[0]!.slice(0, 100) || (o.type === 'image' ? 'Picture' : o.type === 'video' ? 'Video' : 'Text') + (o.code ? ' ' + o.code : '')
      return { id: o.id, label, ...(noteFile && { noteFile }), links: o.type === 'text' && o.text.includes('[[') ? cardWikiLinks(o).map(l => l.target) : [] }
    }),
    wires: (scene.wires ?? []).map(w => ({ from: w.fromFrameId, to: w.toFrameId })),
  }
}

export function noteRename(from: string, to: string): WikiRename {
  return { from: { kind: 'note', name: noteName(from) }, to: { kind: 'note', name: noteName(to) } }
}

/** Only rename a named frame which had a single destination. A removal or a new frame is not a rename. */
export function frameRenames(board: string, before: readonly FrameRecord[], after: readonly FrameRecord[]): WikiRename[] {
  if (!board) return []
  const names = new Map<string, number>()
  const next = new Map(after.map(f => [f.id, f.name]))
  for (const f of before) names.set(foldCase(f.name), (names.get(foldCase(f.name)) ?? 0) + 1)
  return before.flatMap(f => {
    const name = next.get(f.id)
    if (!f.name || !name || name === f.name || names.get(foldCase(f.name)) !== 1) return []
    return [{ from: { kind: 'frame', board, name: f.name }, to: { kind: 'frame', board, name } }]
  })
}

/** Shared by the writer, live canvas, revision check and undo snapshots. */
export function followWikiCard(card: TextRecord, changes: readonly WikiRename[]): TextRecord {
  const rewritten = card.text.includes('[[') ? rewriteWikiCard(card, changes) : card
  if (!card.noteFile) return rewritten
  const target: WikiTarget = { kind: 'note', name: noteName(card.noteFile) }
  const next = changes.find(c => sameWikiTarget(c.from, target))?.to
  return next?.kind === 'note' ? { ...rewritten, noteFile: next.name + '.md' } : rewritten
}

export function followWikiLinks<T extends Scene>(scene: T, changes: readonly WikiRename[]): T {
  let changed = false
  const objects = scene.objects.map(o => {
    if (o.type !== 'text') return o
    const next = followWikiCard(o, changes)
    if (next !== o) changed = true
    return next
  })
  return changed ? { ...scene, objects } : scene
}
