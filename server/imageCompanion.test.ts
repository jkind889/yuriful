// @vitest-environment node
/// <reference types="node" />
/**
 * An image's companion file (agent canvas Slice 11, rules 11 to 13 and 76): `server/imageCompanion.ts`.
 * Every test uses its own temporary folder and removes it afterwards.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_HEADING, OWNER_HEADING, companionPath, ensureCompanion, forgetColoursForTests, paletteOf, readCompanion, updateCompanion } from './imageCompanion.ts'
import { createTempDir, removeDirQuietly, writeVaultAsset } from './readingCommand.testkit.ts'

const FILE = 'hero-ref-3f2a.png'
const dirs: string[] = []
beforeEach(() => forgetColoursForTests())
afterEach(() => {
  for (const d of dirs.splice(0)) removeDirQuietly(d)
})

/** A picture three quarters red (left) and one quarter blue (right). */
async function redAndBlue(width = 400, height = 200): Promise<Buffer> {
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = 'rgb(255,0,0)'
  ctx.fillRect(0, 0, (width * 3) / 4, height)
  ctx.fillStyle = 'rgb(0,0,255)'
  ctx.fillRect((width * 3) / 4, 0, width / 4, height)
  return canvas.encode('png')
}

async function plain(colour: string): Promise<Buffer> {
  const canvas = createCanvas(50, 50)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = colour
  ctx.fillRect(0, 0, 50, 50)
  return canvas.encode('png')
}

/** A folder with `picture` stored as `assets/<FILE>`. */
function vault(picture: Buffer | null): string {
  const dir = createTempDir('yuriful-companion-')
  dirs.push(dir)
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
  if (picture) writeVaultAsset(dir, FILE, picture)
  return dir
}

const companionText = (dir: string): string => fs.readFileSync(companionPath(dir, FILE), 'utf8')
const writeCompanion = (dir: string, text: string): void => fs.writeFileSync(companionPath(dir, FILE), text)
const assetNames = (dir: string): string[] => fs.readdirSync(path.join(dir, 'assets')).sort()

describe('readCompanion', () => {
  it('gives empty details and writes nothing when there is no companion', () => {
    const dir = vault(null)
    expect(readCompanion(dir, FILE)).toEqual({ owner: '', agent: '', source: '', colours: [], revision: '' })
    expect(assetNames(dir)).toEqual([])
  })

  it('gives empty details when the folder has no assets/ at all', () => {
    const dir = createTempDir('yuriful-companion-')
    dirs.push(dir)
    expect(readCompanion(dir, FILE).owner).toBe('')
    expect(fs.existsSync(path.join(dir, 'assets'))).toBe(false)
  })

  it('reads a companion a person wrote by hand, with Windows line endings', () => {
    const dir = vault(null)
    writeCompanion(dir, ['---', `image: ${FILE}`, 'source: https://example.com/a', "colours: ['#AABBCC', '#112233']", '---', '', OWNER_HEADING, '', 'Warm grain.', '', AGENT_HEADING, '', 'A red sleeve.', ''].join('\r\n'))
    const d = readCompanion(dir, FILE)
    expect(d).toMatchObject({ owner: 'Warm grain.', agent: 'A red sleeve.', source: 'https://example.com/a', colours: ['#aabbcc', '#112233'] })
    expect(d.revision).toMatch(/^[0-9a-f]{12}$/)
  })

  it('treats a .md file that is not this picture’s companion as none', () => {
    const dir = vault(null)
    writeCompanion(dir, '# My own notes\n\n## Your description\n\nnot a companion\n')
    expect(readCompanion(dir, FILE).owner).toBe('')
    writeCompanion(dir, `---\nimage: "other-1234.png"\n---\n\n${OWNER_HEADING}\n\nsomeone else\n`)
    expect(readCompanion(dir, FILE).owner).toBe('')
  })

  it('refuses a name that is not a plain picture name', () => {
    const dir = vault(null)
    expect(() => readCompanion(dir, '../boards/x.png')).toThrow(/file name alone/)
    expect(() => readCompanion(dir, 'notes.md')).toThrow(/not a picture/)
  })
})

describe('ensureCompanion', () => {
  it('makes a readable companion with the main colours, most of the picture first, and leaves the picture alone', async () => {
    const bytes = await redAndBlue()
    const dir = vault(bytes)
    const d = await ensureCompanion(dir, FILE)
    expect(d).toEqual({ owner: '', agent: '', source: '', colours: ['#ff0000', '#0000ff'], revision: '' })
    expect(readCompanion(dir, FILE)).toEqual(d)
    expect(fs.readFileSync(path.join(dir, 'assets', FILE)).equals(bytes)).toBe(true)
    expect(assetNames(dir)).toEqual(['hero-ref-3f2a.md', FILE])
    const text = companionText(dir)
    expect(text).toContain(`image: "${FILE}"`)
    expect(text).toContain(OWNER_HEADING)
    expect(text).toContain(AGENT_HEADING)
  })

  it('remembers the source and first agent description only when the companion has none', async () => {
    const dir = vault(await redAndBlue())
    await ensureCompanion(dir, FILE, 'https://example.com/first\n', 'First look.')
    const d = await ensureCompanion(dir, FILE, 'https://example.com/second', 'Second look.')
    expect(d.source).toBe('https://example.com/first')
    expect(d.agent).toBe('First look.')
  })

  it('keeps stored colours rather than decoding the picture again', async () => {
    const dir = vault(await redAndBlue())
    await ensureCompanion(dir, FILE)
    writeVaultAsset(dir, FILE, await plain('rgb(0,255,0)'))
    expect((await ensureCompanion(dir, FILE)).colours).toEqual(['#ff0000', '#0000ff'])
  })

  it('does not rewrite a companion with nothing to fill, however the person laid it out', async () => {
    const dir = vault(await redAndBlue())
    const hand = ['---', `image: ${FILE}`, 'source: "x"', 'colours: ["#ff0000"]', '---', OWNER_HEADING, 'Mine.', AGENT_HEADING, 'Theirs.'].join('\r\n')
    writeCompanion(dir, hand)
    const d = await ensureCompanion(dir, FILE, 'y', 'z')
    expect(d).toMatchObject({ owner: 'Mine.', agent: 'Theirs.', source: 'x', colours: ['#ff0000'] })
    expect(companionText(dir)).toBe(hand)
  })

  it('makes a readable companion for a picture that cannot be decoded', async () => {
    const dir = vault(Buffer.from('not really a png'))
    const d = await ensureCompanion(dir, FILE, 'https://example.com/broken')
    expect(d).toMatchObject({ colours: [], source: 'https://example.com/broken' })
    expect(readCompanion(dir, FILE)).toEqual(d)
    await expect(ensureCompanion(dir, FILE)).resolves.toEqual(d)
  })

  it('leaves someone else’s file at the companion’s path exactly as it was', async () => {
    const dir = vault(await redAndBlue())
    const theirs = '# Shopping\n\n- eggs\n'
    writeCompanion(dir, theirs)
    const d = await ensureCompanion(dir, FILE, 'https://example.com', 'words')
    expect(d).toEqual({ owner: '', agent: '', source: '', colours: ['#ff0000', '#0000ff'], revision: '' })
    expect(companionText(dir)).toBe(theirs)
  })

  it('says so when there is no such picture', async () => {
    const dir = vault(null)
    await expect(ensureCompanion(dir, FILE)).rejects.toThrow(/no picture named hero-ref-3f2a\.png/)
    await expect(ensureCompanion(dir, 'a/b.png')).rejects.toThrow(/file name alone/)
    expect(assetNames(dir)).toEqual([])
  })
})

describe('updateCompanion', () => {
  it('saves, changes and clears your description against the current revision, keeping the agent’s', async () => {
    const dir = vault(await redAndBlue())
    await ensureCompanion(dir, FILE, 'https://example.com', 'Agent words.')
    const first = await updateCompanion(dir, FILE, { owner: 'Mine.\r\n\r\nSecond paragraph.  ', revision: '' })
    expect(first).toMatchObject({ owner: 'Mine.\n\nSecond paragraph.', agent: 'Agent words.', source: 'https://example.com', colours: ['#ff0000', '#0000ff'] })
    expect(first.revision).not.toBe('')
    const second = await updateCompanion(dir, FILE, { owner: 'Changed.', revision: first.revision })
    expect(second.owner).toBe('Changed.')
    expect(second.revision).not.toBe(first.revision)
    const cleared = await updateCompanion(dir, FILE, { owner: '', revision: second.revision })
    expect(cleared).toMatchObject({ owner: '', agent: 'Agent words.', revision: '' })
    expect(readCompanion(dir, FILE)).toEqual(cleared)
  })

  it('refuses an edit of your description made against older words, and changes nothing', async () => {
    const dir = vault(await redAndBlue())
    const first = await updateCompanion(dir, FILE, { owner: 'One.', revision: '' })
    await updateCompanion(dir, FILE, { owner: 'Two.', revision: first.revision })
    const before = companionText(dir)
    await expect(updateCompanion(dir, FILE, { owner: 'Stale.', revision: first.revision })).rejects.toThrow(/changed since this edit began/)
    await expect(updateCompanion(dir, FILE, { owner: 'Stale.', revision: '' })).rejects.toThrow(/changed since this edit began/)
    expect(companionText(dir)).toBe(before)
  })

  it('treats a description edited by hand as a change, so an edit begun before it is refused', async () => {
    const dir = vault(await redAndBlue())
    const first = await updateCompanion(dir, FILE, { owner: 'Typed in Yuriful.', revision: '' })
    writeCompanion(dir, companionText(dir).replace('Typed in Yuriful.', 'Typed in Obsidian.'))
    await expect(updateCompanion(dir, FILE, { owner: 'Late.', revision: first.revision })).rejects.toThrow(Error)
    expect(readCompanion(dir, FILE).owner).toBe('Typed in Obsidian.')
  })

  it('lets an agent fill a missing agent description only, never yours', async () => {
    const dir = vault(await redAndBlue())
    const mine = await updateCompanion(dir, FILE, { owner: 'Mine.', revision: '' })
    await expect(updateCompanion(dir, FILE, { agent: '   ' })).rejects.toThrow(/needs some words/)
    const filled = await updateCompanion(dir, FILE, { agent: 'Red with blue.' })
    expect(filled).toMatchObject({ owner: 'Mine.', agent: 'Red with blue.', revision: mine.revision })
    await expect(updateCompanion(dir, FILE, { agent: 'Overwrite?' })).rejects.toThrow(/already has an agent description/)
    expect(readCompanion(dir, FILE)).toMatchObject({ owner: 'Mine.', agent: 'Red with blue.' })
  })

  it('refuses to write someone else’s file at the companion’s path', async () => {
    const dir = vault(await redAndBlue())
    writeCompanion(dir, 'my own file\n')
    await expect(updateCompanion(dir, FILE, { owner: 'x', revision: '' })).rejects.toThrow(/not Yuriful's companion/)
    await expect(updateCompanion(dir, FILE, { agent: 'x' })).rejects.toThrow(/not Yuriful's companion/)
    expect(companionText(dir)).toBe('my own file\n')
  })

  it('keeps the person’s own lines, front matter and heading order when it writes', async () => {
    const dir = vault(await redAndBlue())
    writeCompanion(dir, ['---', 'tags: [sleeve, warm]', `image: "${FILE}"`, '---', '', '# Hero ref', '', 'Shot on the 12th.', '', AGENT_HEADING, '', OWNER_HEADING, '', 'Old.', ''].join('\n'))
    const d = await updateCompanion(dir, FILE, { agent: 'Agent words.' })
    expect(d).toMatchObject({ owner: 'Old.', agent: 'Agent words.', colours: ['#ff0000', '#0000ff'] })
    const text = companionText(dir)
    expect(text).toContain('tags: [sleeve, warm]')
    expect(text).toContain('# Hero ref\n\nShot on the 12th.')
    expect(text.indexOf(AGENT_HEADING)).toBeLessThan(text.indexOf(OWNER_HEADING))
  })

  it('reads back a description holding a line that looks like a heading', async () => {
    const dir = vault(await redAndBlue())
    const words = `Before\n${AGENT_HEADING}\n\\${OWNER_HEADING}\nAfter`
    const d = await updateCompanion(dir, FILE, { owner: words, revision: '' })
    expect(d.owner).toBe(words)
    expect(readCompanion(dir, FILE)).toMatchObject({ owner: words, agent: '' })
    await updateCompanion(dir, FILE, { agent: 'Theirs.' })
    expect(readCompanion(dir, FILE)).toMatchObject({ owner: words, agent: 'Theirs.' })
  })

  it('keeps both parties’ words when their edits arrive together, and leaves no temporary files', async () => {
    const dir = vault(await redAndBlue())
    const [owner, agent] = await Promise.all([updateCompanion(dir, FILE, { owner: 'Mine.', revision: '' }), updateCompanion(dir, FILE, { agent: 'Theirs.' }), ensureCompanion(dir, FILE, 'https://example.com')])
    expect(owner.owner).toBe('Mine.')
    expect(agent.agent).toBe('Theirs.')
    expect(readCompanion(dir, FILE)).toMatchObject({ owner: 'Mine.', agent: 'Theirs.', source: 'https://example.com' })
    expect(assetNames(dir)).toEqual(['hero-ref-3f2a.md', FILE])
  })

  it('keeps a source with quotes and colons as written', async () => {
    const dir = vault(await redAndBlue())
    const source = 'C:\\Pictures\\"best": one.png'
    await ensureCompanion(dir, FILE, source)
    expect(readCompanion(dir, FILE).source).toBe(source)
  })
})

describe('paletteOf', () => {
  it('ignores see-through pixels and colours under 2% of the picture', () => {
    const px = (r: number, g: number, b: number, a = 255, n = 1) => Array.from({ length: n }, () => [r, g, b, a]).flat()
    const data = Uint8ClampedArray.from([...px(10, 20, 30, 255, 90), ...px(250, 250, 250, 255, 9), ...px(0, 255, 0, 255, 1), ...px(255, 0, 255, 0, 500)])
    expect(paletteOf(data)).toEqual(['#0a141e', '#fafafa'])
    expect(paletteOf(Uint8ClampedArray.from(px(1, 2, 3, 0, 4)))).toEqual([])
  })
})
