// @vitest-environment node
/// <reference types="node" />
import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { sha256Hex, textRevision } from './sha256.ts'

const node = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')

describe('the revision worked out without waiting gives the same answers as Node’s crypto', () => {
  it('for every length around the block edges, and random bytes of many lengths', () => {
    expect(sha256Hex(new Uint8Array())).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    for (let n = 0; n <= 300; n++) {
      const bytes = new Uint8Array(randomBytes(n))
      expect(sha256Hex(bytes), `length ${n}`).toBe(node(bytes))
    }
    const big = new Uint8Array(randomBytes(1_000_003))
    expect(sha256Hex(big)).toBe(node(big))
  })

  it('for board text in any script, emoji included, hashed as UTF-8', () => {
    for (const text of ['', '{"yuriful":"board"}\n', 'ジャケット写真 — 🎧 Blonde\r\n', 'ελληνικά ß ẞ', 'x'.repeat(125_000)]) {
      expect(textRevision(text)).toBe(node(Buffer.from(text, 'utf8')))
    }
  })
})
