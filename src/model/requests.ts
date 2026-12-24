import type { CropRect, ImageRecord } from './types.ts'
import type { Point, Rect, Size } from './viewport.ts'
import { remapRegion } from './imagePins.ts'

export interface RequestTarget {
  ids: string[]
  region?: CropRect
  source?: Size
}

// Derive from the original mark, so Replace and Undo never edit a conversation.
export function requestRegion(target: RequestTarget, image?: ImageRecord) {
  if (!target.region || !target.source || !image?.sourceWidth || !image.sourceHeight) return target.region
  return remapRegion(target.region, target.source, {width:image.sourceWidth, height:image.sourceHeight})
}

export interface RequestCard extends Point {
  id: string
  version: number
  at: number
  target: RequestTarget
  words: string
  claimed?: string
  /** The owner asked for three arrangements to compare. */
  arrangements?: true
  /** `arrangements` names three of the agent's proposals, each a version to compare. */
  answer?: { agent: string; at: number; words: string; proposal?: string; arrangements?: string[]; run?: string; model?: string }
  /** `proposal`: the agent's waiting proposal the question is about. `model` is what the agent says it runs on. */
  question?: { agent: string; choices: string[]; reply?: string; proposal?: string; run?: string; model?: string }
}

/** An agent's question that waits for the owner: it offers choices and has no reply. */
export const isOpenQuestion = (card: RequestCard): card is RequestCard & { question: NonNullable<RequestCard['question']> } =>
  card.question !== undefined && Array.isArray(card.question.choices) && card.question.choices.length > 0 && !card.question.reply

export type CardAction =
  | { action: 'create'; target: RequestTarget; words: string; x: number; y: number; arrangements?: true }
  | { action: 'move'; id: string; version: number; x: number; y: number }
  | { action: 'delete'; id: string; version: number }
  | { action: 'choose'; id: string; version: number; choice: string }

export type AgentAction =
  | { action: 'claim'; id: string }
  | { action: 'answer'; id: string; words: string; proposal?: string; arrangements?: string[]; run?: string; model?: string }
  | { action: 'ask'; items: string[]; words: string; choices: string[]; proposal?: string; run?: string; model?: string }

export function boundsOfTargets(boxes: Rect[]): Rect | null {
  if (!boxes.length) return null
  return boxes.reduce((a, b) => ({
    left: Math.min(a.left, b.left), right: Math.max(a.right, b.right),
    top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom),
  }))
}

export function edgeToward(box: Rect, p: Point): Point {
  const x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2
  const dx = p.x - x, dy = p.y - y
  const r = Math.max(Math.abs(dx) / Math.max(.01, box.right - x), Math.abs(dy) / Math.max(.01, box.bottom - y))
  return r ? { x: x + dx / r, y: y + dy / r } : { x, y }
}
