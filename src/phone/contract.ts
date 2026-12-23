/**
 * What the parts of the phone view hand each other. The phone view shows a board to look at and to
 * decide on: nothing on it can be selected, moved or edited (`docs/expected-behavior.md`).
 *
 * `Editor` draws the board and gives a `PhoneBoard`; `PhoneApp` owns the gestures and which sheet is
 * open; `CardView`, `BoardPicker` and `DecisionSheet` only show what they are given.
 */
import type { ListedProposal, Proposal } from '../model/proposals/index.ts'
import type { Viewport } from '../model/types.ts'
import type { TextRecord } from '../model/types.ts'
import type { Point } from '../model/viewport.ts'

interface CardBase {
  id: string
  /** The frame that owns it, or null for a loose card. */
  frameId: string | null
}
export interface PhonePicture extends CardBase {
  kind: 'image' | 'video'
  assetId: string
  /** The file in `assets/`, which the picture is shown from; null when not known. Its details are asked for by `assetId`. */
  fileName: string | null
  /** What the picture shows, for a screen reader. */
  alt: string
  /** The words of its attached caption. */
  caption: string | null
}
export interface PhoneText extends CardBase {
  kind: 'text'
  record: TextRecord
}
export type PhoneCard = PhonePicture | PhoneText

/** What a tap landed on. A card in front wins over the frame behind it. */
export type PhoneHit = { kind: 'card' | 'frame'; id: string } | null

/** The part of the screen left clear by the bars, as margins in CSS pixels. */
export interface PhoneInsets {
  top: number
  right: number
  bottom: number
  left: number
}

/** The board as the phone view reads it. Every point is in CSS pixels from the canvas's top left corner. */
export interface PhoneBoard {
  view(): Viewport
  /** Moves the view. Never saved to the board. */
  setView(view: Viewport): void
  /** The view that shows the whole board. */
  wholeView(insets: PhoneInsets): Viewport
  /** The view that fits a frame, or null when it is gone. */
  frameView(id: string, insets: PhoneInsets): Viewport | null
  /** Frame ids in Frame tour's order. */
  frameOrder(): string[]
  hitAt(point: Point): PhoneHit
  /** The cards of the frame that owns `id` (or the loose cards), in reading order. A picture's caption is part of the picture. */
  cardsWith(id: string): PhoneCard[]
  /** An address the page can show the original from, or null while there is none. */
  pictureUrl(card: PhonePicture): string | null
}

/** One change of a proposal. */
export interface PhoneChange {
  /** The line that says what it does. */
  says: string
  /** The words it writes, as plain text, when it writes any. */
  words?: string
  /** They take the place of words that are on the board now. */
  replaces?: true
}

/** One thing waiting for an answer, already put into words. */
export type PhoneDecision =
  | {
      kind: 'proposal'
      id: string
      agent: string
      /** The proposals this one took the place of, when it was combined from several. */
      replaces?: string[]
      model?: string
      run?: string
      checks?: Proposal['checks']
      contributors?: ListedProposal['contributors']
      /** The agent's own reason. */
      reason: string
      changes: PhoneChange[]
      warnings: string[]
      /** Why it can't be accepted here, for example because it edits a note. Reject still works. */
      acceptBlocked: string | null
    }
  | { kind: 'question'; id: string; agent: string; words: string; choices: string[] }

export type DecisionAnswer = { kind: 'accept' } | { kind: 'reject' } | { kind: 'choose'; choice: string }

/**
 * What became of an answer: null once it is saved, or the sentence that says why it was not. In `gone` the
 * sentence is for good: the item was answered elsewhere or is no longer there, so trying again can't help.
 */
export type AnswerResult = null | string | { gone: string }
