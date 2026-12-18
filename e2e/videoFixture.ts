import type { Page } from '@playwright/test'

export const badMp4 = {
  name: 'bad.mp4',
  mimeType: 'video/mp4',
  buffer: Buffer.from('\x00\x00\x00\x10ftypisom\x00\x00\x00\x00no movie here'),
}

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
