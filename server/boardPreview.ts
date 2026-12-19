import { createRequire } from 'node:module'
import type { SKRSContext2D } from '@napi-rs/canvas'
import { fontStack } from '../src/editor/fonts.ts'
import { DEFAULT_BOARD_STYLE } from '../src/model/appearance.ts'
import { reachOf } from '../src/model/frameLayout.ts'
import { paperPad } from '../src/model/paper.ts'
import { DEFAULT_TEXT_COLOR, HEADING_SCALE } from '../src/model/richText.ts'
import type { BoardDoc, TextRecord } from '../src/model/types.ts'
import { wireCurve } from '../src/model/wires.ts'
import { Scene } from '../src/model/proposals/scene.ts'
import type { LiveAnswer } from './liveReading.ts'
import { imageInfo } from './imageInfo.ts'

const require = createRequire(import.meta.url)

// Measure and paint with the same line breaks. This is a composition proof, not a
// browser: inline marks and rich blocks use their plain-text projection here.
function lines(ctx: SKRSContext2D, card: TextRecord, paint = false) {
  const pad = paperPad(card)
  const width = Math.max(1, card.width - pad.x * 2)
  let y = pad.y
  for (const [index, paragraph] of card.text.split('\n').entries()) {
    const level = card.headings?.[index] as keyof typeof HEADING_SCALE | undefined
    const size = card.fontSize * (level ? HEADING_SCALE[level] : 1)
    ctx.font = `${level ? 'bold ' : ''}${size}px ${fontStack(card.font ?? 'sans')}`
    const draw = (line: string) => {
      if (paint) ctx.fillText(line, pad.x, y + size)
      y += size * 1.4125
    }
    let line = ''
    let used = 0
    for (const word of paragraph.match(/\S+\s*/gu) ?? []) {
      const length = ctx.measureText(word).width
      if (line && used + length > width) {
        draw(line)
        line = ''
        used = 0
      }
      if (length <= width) {
        line += word
        used += length
      } else {
        for (const char of word.trimEnd()) {
          const advance = ctx.measureText(char).width
          if (line && used + advance > width) {
            draw(line)
            line = ''
            used = 0
          }
          line += char
          used += advance
        }
      }
    }
    draw(line)
  }
  return y + pad.y
}

/** The draft never enters a vault. Render only bytes checked by the outline reader. */
export async function renderDraft(board: BoardDoc, pictures: Map<string, Buffer>, fonts = new Map<string, Uint8Array>()): Promise<LiveAnswer> {
  const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas') as typeof import('@napi-rs/canvas')
  for (const [id, bytes] of fonts) {
    if (!GlobalFonts.has(id) && !GlobalFonts.register(Buffer.from(bytes), id)) throw Error('Could not load the imported font for preview.')
  }
  const measure = createCanvas(1, 1).getContext('2d')
  // Reflow as the tab does on open. Keep the columns assigned during creation,
  // replacing one-line estimates even when the card width stays the same.
  const textHeight = (card: TextRecord) => lines(measure, card)
  const objects = board.objects.map(o => o.type === 'text' ? { ...o, drawnHeight: textHeight(o) } : o)
  const scene = new Scene({ ...board, objects }, { textHeight })
  scene.settle(true)
  const doc = scene.state(board)
  const cards = doc.objects.map(card => {
    const scale = card.type === 'text' ? card.scale ?? 1 : 1
    const width = card.type === 'text' ? card.width * scale : card.sourceWidth! * card.scaleX
    const height = card.type === 'text' ? lines(measure, card) * scale : card.sourceHeight! * card.scaleY
    return { id: card.id, left: card.left, top: card.top, width, height, card, scale }
  })
  const frames = doc.frames.map(f => f.layout ? {
    ...f, ...reachOf(f, cards.filter(c => c.card.frameId === f.id)),
  } : f)
  const boxes = [...frames, ...cards]
  const left = Math.min(...boxes.map(b => b.left)) - 40
  const top = Math.min(...boxes.map(b => b.top)) - 72
  const width = Math.max(...boxes.map(b => b.left + b.width)) - left + 40
  const height = Math.max(...boxes.map(b => b.top + b.height)) - top + 40
  const zoom = Math.min(2, 1600 / width, 1600 / height)
  const canvas = createCanvas(Math.ceil(width * zoom), Math.ceil(height * zoom))
  const ctx = canvas.getContext('2d')
  const style = doc.appearance?.style ?? DEFAULT_BOARD_STYLE
  ctx.fillStyle = style.background
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  if (style.pattern !== 'none') {
    ctx.fillStyle = style.patternColor
    const step = Math.max(8, 24 * zoom)
    for (let x = 0; x < canvas.width; x += step) {
      if (style.pattern === 'grid') ctx.fillRect(x, 0, 1, canvas.height)
      else for (let y = 0; y < canvas.height; y += step) ctx.fillRect(x, y, 2, 2)
    }
    if (style.pattern === 'grid') for (let y = 0; y < canvas.height; y += step) ctx.fillRect(0, y, canvas.width, 1)
  }
  ctx.scale(zoom, zoom)
  ctx.translate(-left, -top)
  for (const f of frames) {
    ctx.fillStyle = f.fill ?? '#ffffff'
    ctx.fillRect(f.left, f.top, f.width, f.height)
    ctx.strokeStyle = '#a2adbf'
    ctx.strokeRect(f.left, f.top, f.width, f.height)
    ctx.font = 'bold 18px Arial, sans-serif'
    ctx.fillStyle = '#273344'
    const label = Math.min(f.width, ctx.measureText(f.name).width + 20)
    ctx.fillRect(f.left, f.top - 32, label, 32)
    ctx.fillStyle = '#ffffff'
    ctx.fillText(f.name, f.left + 10, f.top - 10, Math.max(1, label - 20))
  }
  for (const wire of doc.wires ?? []) {
    const from = frames.find(f => f.id === wire.fromFrameId)!
    const to = frames.find(f => f.id === wire.toFrameId)!
    const { p0, cp1, cp2, p3 } = wireCurve(from, wire.fromEdge, to, wire.toEdge)
    ctx.strokeStyle = '#677897'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(p0.x, p0.y)
    ctx.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, p3.x, p3.y)
    ctx.stroke()
  }
  let missing = 0
  for (const { card, scale, width, height } of cards) {
    ctx.save()
    ctx.translate(card.left, card.top)
    if (card.type === 'text') {
      if (card.surface || card.captionBackground) {
        ctx.fillStyle = card.captionBackground ?? (card.color === '#ffffff' ? '#2b2f38' : '#fffdf8')
        ctx.fillRect(0, 0, width, height)
      }
      ctx.scale(scale, scale)
      ctx.fillStyle = card.color ?? DEFAULT_TEXT_COLOR
      lines(ctx, card, true)
    } else {
      const bytes = pictures.get(card.assetId)!
      const meta = imageInfo(bytes)
      // Avoid resolving SVG resources or allocating an unbounded raster.
      const image = meta && meta.type !== 'image/svg+xml' && meta.width * meta.height <= 40_000_000
        ? await loadImage(bytes).catch(() => null) : null
      if (image) ctx.drawImage(image, 0, 0, width, height)
      else {
        missing++
        ctx.fillStyle = '#d4dae4'
        ctx.fillRect(0, 0, width, height)
        ctx.fillStyle = DEFAULT_TEXT_COLOR
        ctx.font = '16px Arial, sans-serif'
        ctx.fillText('Picture unavailable', 0, height / 2, width)
      }
    }
    ctx.restore()
  }
  const warning = missing ? ` ${missing} unavailable picture(s) shown as placeholders.` : ''
  return {
    ok: true,
    text: `Draft only. Text wrapping and rich formatting are approximate.${warning}`,
    image: { data: (await canvas.encode('png')).toString('base64'), mimeType: 'image/png' },
  }
}
