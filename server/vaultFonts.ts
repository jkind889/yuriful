import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { FONT_MAX_BYTES, fontFormat, fontName, isLibraryFontId, type FontLibrary, type LibraryFont } from '../src/model/fontLibrary.ts'
import { flushDir, tempPath, writeFlushed } from './files.ts'

const MISSING = 'A saved font is missing or unreadable.'
const fontId = (bytes: Uint8Array): LibraryFont['id'] => `font-${createHash('sha256').update(bytes).digest('hex')}`

/** Do not follow a symlink or junction out of the vault, including one in place of fonts/ itself. */
function directory(dir: string): boolean {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory()) throw new Error('Could not open the font library.')
  return true
}

function regular(file: string, limit: number): boolean {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  return !!stat && stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= limit
}

/** The label and original bytes are published together by renaming one complete directory. */
export function vaultFonts(folder: string): FontLibrary & { verifiedName(id: LibraryFont['id']): string } {
  const root = path.join(folder, 'fonts')
  function entry(id: LibraryFont['id']) {
    if (!isLibraryFontId(id) || !directory(root)) throw new Error(MISSING)
    const dir = path.join(root, id)
    const label = path.join(dir, 'name.txt')
    if (!directory(dir) || !regular(label, 1024)) throw new Error(MISSING)
    const file = ['font.ttf', 'font.otf'].map((f) => path.join(dir, f)).find((f) => regular(f, FONT_MAX_BYTES))
    if (!file) throw new Error(MISSING)
    const name = fontName(fs.readFileSync(label, 'utf8') + path.extname(file))
    return { font: { id, name }, file }
  }

  function load(id: LibraryFont['id']) {
    const { font, file } = entry(id)
    const bytes = fs.readFileSync(file)
    fontFormat(bytes)
    if (fontId(bytes) !== id) throw new Error(MISSING)
    return { font, bytes }
  }

  return {
    verifiedName(id) { return load(id).font.name },
    async list() {
      if (!directory(root)) return []
      const fonts: LibraryFont[] = []
      for (const id of fs.readdirSync(root)) {
        if (!isLibraryFontId(id)) continue
        try {
          fonts.push(entry(id).font)
        } catch {
          // A damaged entry must not hide the rest of the library.
        }
      }
      return fonts.sort((a, b) => a.name.localeCompare(b.name))
    },
    async read(id) {
      return load(id).bytes
    },
    async importFont(file, bytes) {
      const name = fontName(file)
      const format = fontFormat(bytes)
      const id = fontId(bytes)
      const target = path.join(root, id)
      if (!directory(root)) fs.mkdirSync(root, { recursive: true })
      if (directory(target)) return load(id).font
      const temp = tempPath(root, 'font')
      fs.mkdirSync(temp)
      let published = false
      try {
        writeFlushed(path.join(temp, 'name.txt'), name)
        writeFlushed(path.join(temp, `font.${format}`), bytes)
        flushDir(temp)
        try {
          fs.renameSync(temp, target)
          published = true
        } catch (e) {
          // A concurrent import (e.g. from the local agent) can win the race.
          if (directory(target)) return load(id).font
          throw e
        }
        flushDir(root)
        return { id, name }
      } finally {
        if (!published) {
          fs.rmSync(path.join(temp, 'name.txt'), { force: true })
          fs.rmSync(path.join(temp, `font.${format}`), { force: true })
          fs.rmdirSync(temp)
        }
      }
    },
  }
}
