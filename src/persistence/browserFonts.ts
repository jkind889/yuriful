import { fontFormat, fontName, isLibraryFontId, type FontLibrary, type LibraryFont } from '../model/fontLibrary.ts'
import { request, transactionDone } from './indexedDb.ts'

const DATABASE = 'yuriful-fonts'
const MISSING = 'A saved font is missing or unreadable.'

/** Keep the board's wire version independent. Even looking for a missing font during first copy must not create a database. */
function open(factory: IDBFactory | undefined, create: boolean, deadline: number): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    if (!factory) throw new Error('IndexedDB is not available in this browser.')
    const req = factory.open(DATABASE, 1)
    let abandoned = false
    const timer = setTimeout(() => {
      abandoned = true
      reject(new Error('The font library is busy.'))
    }, deadline)
    req.onupgradeneeded = () => {
      if (!create || abandoned) {
        req.transaction!.abort()
        return
      }
      req.result.createObjectStore('fonts', { keyPath: 'id' })
      req.result.createObjectStore('bytes')
    }
    req.onerror = () => {
      clearTimeout(timer)
      if (!create && req.error?.name === 'AbortError') resolve(null)
      else reject(req.error)
    }
    req.onsuccess = () => {
      clearTimeout(timer)
      if (abandoned) req.result.close()
      else resolve(req.result)
    }
  })
}

async function fontId(bytes: Uint8Array<ArrayBuffer>): Promise<LibraryFont['id']> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return `font-${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')}`
}

export function browserFonts(factory: IDBFactory | undefined, deadline: number): FontLibrary {
  return {
    async list() {
      const db = await open(factory, false, deadline)
      if (!db) return []
      try {
        const fonts: LibraryFont[] = await request(db.transaction('fonts').objectStore('fonts').getAll())
        return fonts.filter((f) => isLibraryFontId(f?.id) && typeof f.name === 'string').sort((a, b) => a.name.localeCompare(b.name))
      } finally {
        db.close()
      }
    },
    async read(id) {
      if (!isLibraryFontId(id)) throw new Error(MISSING)
      const db = await open(factory, false, deadline)
      if (!db) throw new Error(MISSING)
      try {
        const data: ArrayBuffer | undefined = await request(db.transaction('bytes').objectStore('bytes').get(id))
        if (!data) throw new Error(MISSING)
        const bytes = new Uint8Array(data)
        fontFormat(bytes)
        if (await fontId(bytes) !== id) throw new Error(MISSING)
        return bytes
      } finally {
        db.close()
      }
    },
    async importFont(file, input) {
      const name = fontName(file)
      fontFormat(input)
      const bytes = new Uint8Array(input)
      const id = await fontId(bytes)
      const db = await open(factory, true, deadline)
      if (!db) throw new Error('Could not open the font library.')
      try {
        // One transaction also decides which name wins when two tabs import the same bytes.
        const tx = db.transaction(['fonts', 'bytes'], 'readwrite')
        const fonts = tx.objectStore('fonts')
        const put = async () => {
          const saved: LibraryFont | undefined = await request(fonts.get(id))
          if (saved) return saved
          fonts.add({ id, name })
          tx.objectStore('bytes').add(bytes.buffer, id)
          return { id, name }
        }
        const [font] = await Promise.all([put(), transactionDone(tx)])
        return font
      } finally {
        db.close()
      }
    },
  }
}
