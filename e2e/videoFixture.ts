import type { Page } from '@playwright/test'

export const badMp4 = {
  name: 'bad.mp4',
  mimeType: 'video/mp4',
  buffer: Buffer.from('\x00\x00\x00\x10ftypisom\x00\x00\x00\x00no movie here'),
}

/** Encode a solid-colour W×H GIF frame with minCodeSize=8 (9-bit codes, Clear every 250 pixels). */
function gifFrameBytes(width: number, height: number, colorIndex: number): number[] {
  const out: number[] = [8] // LZW minimum code size
  const data: number[] = []
  let bits = 0
  let count = 0
  const emit = (code: number) => {
    bits |= code << count
    count += 9
    while (count >= 8) {
      data.push(bits & 0xff)
      bits >>= 8
      count -= 8
    }
  }
  const total = width * height
  emit(256) // Clear
  for (let i = 0; i < total; i++) {
    emit(colorIndex)
    if (i > 0 && i % 250 === 0) emit(256) // Keep code width fixed at 9 bits
  }
  emit(257) // EOI
  if (count > 0) data.push(bits & 0xff)
  for (let i = 0; i < data.length; i += 255) {
    const chunk = data.slice(i, i + 255)
    out.push(chunk.length, ...chunk)
  }
  out.push(0) // Block terminator
  return out
}

/** Valid 120×80 2-frame animated GIF89a (frame 1 red, frame 2 blue, looping). */
export const animatedGif = (() => {
  const w = 120
  const h = 80
  const gct = new Array<number>(256 * 3).fill(0)
  gct[0] = 0xe5; gct[1] = 0x39; gct[2] = 0x35 // index 0: red
  gct[3] = 0x1e; gct[4] = 0x88; gct[5] = 0xe5 // index 1: blue
  const frame = (idx: number, delayCs: number) => [
    0x21, 0xf9, 0x04, 0x04, delayCs & 0xff, (delayCs >> 8) & 0xff, 0x00, 0x00,
    0x2c, 0x00, 0x00, 0x00, 0x00, w & 0xff, (w >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff, 0x00,
    ...gifFrameBytes(w, h, idx),
  ]
  const bytes = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    w & 0xff, (w >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff, 0xf7, 0x00, 0x00, // 256-colour GCT
    ...gct,
    0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00,
    ...frame(0, 10),
    ...frame(1, 10),
    0x3b,
  ]
  return { name: 'Loop.gif', mimeType: 'image/gif', buffer: Buffer.from(bytes) }
})()

let recording: Buffer | undefined

/** Record once per worker. Keep the whole recording in one chunk so Chromium
 * can finalise the duration and seek table when the recorder stops. */
export async function videoFile(page: Page) {
  if (!recording) {
    const bytes = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 180
      const ctx = canvas.getContext('2d')!
      const stream = canvas.captureStream(15)
      try {
        const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
        const done = new Promise<Blob>((resolve, reject) => {
          recorder.ondataavailable = event => resolve(event.data)
          recorder.onerror = () => reject(Error('Could not record the WebM fixture'))
        })
        recorder.start()
        for (let i = 0; i < 18; i++) {
          ctx.fillStyle = i < 9 ? '#e53935' : '#1e88e5'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          await new Promise(resolve => setTimeout(resolve, 1000 / 15))
        }
        recorder.stop()
        return Array.from(new Uint8Array(await (await done).arrayBuffer()))
      } finally {
        for (const track of stream.getTracks()) track.stop()
      }
    })
    const buffer = Buffer.from(bytes)
    if (buffer.subarray(0, 4).toString('hex') !== '1a45dfa3') throw Error('Missing WebM EBML header')
    recording = buffer
  }
  return { name: 'Colours.webm', mimeType: 'video/webm', buffer: recording }
}
