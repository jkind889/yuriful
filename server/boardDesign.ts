import { z } from 'zod'
import { DEFAULT_BOARD_STYLE } from '../src/model/appearance.ts'
import type { OutlineFrame } from '../src/model/agentOutline.ts'
import { MAX_FONT_SIZE, MIN_FONT_SIZE } from '../src/model/doc.ts'
import { DEFAULT_TEXT_COLOR, FONT_IDS } from '../src/model/richText.ts'
import type { TextRecord } from '../src/model/types.ts'
import { NEW_TEXT_FONT_SIZE } from '../src/model/proposals/shared.ts'

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const coordinate = z.number().min(-1_000_000).max(1_000_000)
const size = z.number().min(1).max(100_000)
const type = {
  font: z.enum(FONT_IDS).optional(),
  fontSize: z.number().min(MIN_FONT_SIZE).max(MAX_FONT_SIZE).optional(),
  color: hex.optional(),
}
const position = { left: coordinate.optional(), top: coordinate.optional(), width: size.optional() }
const card = z.strictObject({ ...position, ...type })
const frame = z.strictObject({
  name: z.string().min(1),
  ...position,
  height: size.optional(),
  columns: z.int().min(1).max(8).optional(),
  freeform: z.boolean().optional(),
  cards: z.array(card).optional().describe('In outline order. A picture and its caption count once. In freeform, give every card left, top and width relative to the frame.'),
})
const style = z.strictObject({
  ...type,
  background: hex.optional(),
  pattern: z.enum(['dots', 'grid', 'none']).optional(),
  patternColor: hex.optional(),
  gap: z.number().min(0).max(100_000).optional().describe('Space between automatically positioned frames.'),
  frames: z.array(frame).optional().describe('Match frames by exact heading. Frame positions are absolute canvas coordinates.'),
})

export const styleSchema = z.toJSONSchema(style, { target: 'draft-7' })
type TypeStyle = Pick<z.infer<typeof style>, keyof typeof type>

/** Validate the same choices before fetching pictures and again at the vault boundary. */
export function boardDesign(raw: unknown, outline: OutlineFrame[]) {
  const result = style.safeParse(raw === undefined ? {} : raw)
  if (!result.success) {
    const issue = result.error.issues[0]!
    throw Error(`Check ${['style', ...issue.path].join('.')}. ${issue.message}`)
  }
  const base = result.data
  const frames = new Map<string, z.infer<typeof frame>>()
  for (const f of base.frames ?? []) {
    const section = outline.find(s => s.name === f.name)
    if (!section || frames.has(f.name)) throw Error(`Match each styled frame to one unique heading. Check “${f.name}”.`)
    if (f.columns !== undefined && (f.freeform || section.layout !== 'masonry')) throw Error(`Use columns only for masonry in “${f.name}”.`)
    const cards = f.cards ?? []
    if (cards.length > section.cards.length || (f.freeform && cards.length !== section.cards.length)) {
      throw Error(`Check the card count in “${f.name}”. It has ${section.cards.length} cards including pictures. Captions go with their pictures.`)
    }
    for (const c of cards) {
      if (f.freeform) {
        if (c.left === undefined || c.top === undefined || c.width === undefined) throw Error(`Give each freeform card in “${f.name}” a left, top and width.`)
      } else if (c.left !== undefined || c.top !== undefined || c.width !== undefined) {
        throw Error(`Set freeform to true in “${f.name}” to position individual cards.`)
      }
    }
    frames.set(f.name, f)
  }
  const { background, pattern, patternColor } = base
  const appearance = background || pattern || patternColor ? { style: {
    background: background?.toLowerCase() ?? DEFAULT_BOARD_STYLE.background,
    pattern: pattern ?? DEFAULT_BOARD_STYLE.pattern,
    patternColor: patternColor?.toLowerCase() ?? DEFAULT_BOARD_STYLE.patternColor,
  } } : undefined
  function typography(overrides?: TypeStyle): Pick<TextRecord, 'font' | 'fontSize' | 'color'> {
    const font = overrides?.font ?? base.font
    const color = (overrides?.color ?? base.color)?.toLowerCase()
    return {
      fontSize: overrides?.fontSize ?? base.fontSize ?? NEW_TEXT_FONT_SIZE,
      ...(font && font !== 'sans' && { font }),
      ...(color && color !== DEFAULT_TEXT_COLOR && { color }),
    }
  }
  return { frames, appearance, gap: base.gap ?? 96, typography }
}
