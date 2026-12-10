// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb'
import { createEmptyDoc, serializeDoc } from '../model/doc.ts'
import type { StoredAsset } from '../model/types.ts'
import { IndexedDbBoardStore } from './boardStore.ts'
import { describeBoardStoreContract } from './boardStoreContract.testkit.ts'
import type { StorePlace, StoreSubject } from './boardStoreContract.testkit.ts'

const DB_NAME = 'yuriful'
const BOARDS = 'boards'
const ASSETS = 'assets'
const CURRENT_BOARD = 'current'
const FUTURE_DB_VERSION = 5

const tick = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function ensureStores(db: IDBDatabase) {
  if (!db.objectStoreNames.contains(BOARDS)) db.createObjectStore(BOARDS, { keyPath: 'id' })
  if (!db.objectStoreNames.contains(ASSETS)) db.createObjectStore(ASSETS, { keyPath: 'id' })
}

function openRaw(factory: IDBFactory, version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = version === undefined ? factory.open(DB_NAME) : factory.open(DB_NAME, version)
    req.onupgradeneeded = () => ensureStores(req.result)
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
}

async function rwTx(factory: IDBFactory, store: string, work: (os: IDBObjectStore) => void, version?: number): Promise<void> {
  const db = await openRaw(factory, version)
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite')
      work(tx.objectStore(store))
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

function bytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)))
  }
  return btoa(parts.join(''))
}

async function fingerprintDb(factory: IDBFactory): Promise<string> {
  const dbs = await factory.databases()
  if (!dbs.some((d) => d.name === DB_NAME)) return JSON.stringify({ version: 1, row: null, assets: [] })
  const db = await openRaw(factory)
  try {
    const hasBoards = db.objectStoreNames.contains(BOARDS)
    const hasAssets = db.objectStoreNames.contains(ASSETS)
    const stores = [...(hasBoards ? [BOARDS] : []), ...(hasAssets ? [ASSETS] : [])]
    if (stores.length === 0) return JSON.stringify({ version: db.version, row: null, assets: [] })
    return await new Promise<string>((resolve, reject) => {
      const tx = db.transaction(stores, 'readonly')
      const rowReq = hasBoards ? tx.objectStore(BOARDS).get(CURRENT_BOARD) : null
      const assetsReq = hasAssets ? tx.objectStore(ASSETS).getAll() : null
      tx.oncomplete = () => {
        const assets = ((assetsReq?.result ?? []) as StoredAsset[])
          .map((a) => ({ id: a.id, name: a.name, type: a.type, bytes: bytesToBase64(a.bytes) }))
          .sort((a, b) => a.id.localeCompare(b.id))
        resolve(JSON.stringify({ version: db.version, row: rowReq?.result ?? null, assets }))
      }
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

/**
 * Holds storage busy the way another tab stuck on a pending version upgrade does: keeps a
 * connection ignoring `versionchange`, then queues a version upgrade that aborts on release
 * so the database version and contents stay intact.
 */
async function holdDb(factory: IDBFactory): Promise<() => Promise<void>> {
  const blocker = await openRaw(factory)
  blocker.onversionchange = () => {}

  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })

  await new Promise<void>((resolveBlocked) => {
    const req = factory.open(DB_NAME, blocker.version + 1)
    let settled = false
    const markBlocked = () => {
      if (settled) return
      settled = true
      resolveBlocked()
    }
    req.onblocked = markBlocked
    req.onupgradeneeded = () => req.transaction?.abort()
    req.onerror = (event) => {
      event.preventDefault()
      markBlocked()
      resolveDone()
    }
    req.onsuccess = () => {
      req.result.close()
      markBlocked()
      resolveDone()
    }
    setTimeout(markBlocked, 10)
  })

  let released = false
  return async () => {
    if (released) return
    released = true
    blocker.close()
    await done
    // Let timed-out open requests receive their connection and close themselves cleanly.
    await tick(20)
  }
}

function trackConnections(factory: IDBFactory) {
  const openDbs = new Set<IDBDatabase>()
  const tracked = {
    open: (name: string, version?: number) => {
      const req = version === undefined ? factory.open(name) : factory.open(name, version)
      req.addEventListener('success', () => {
        const db = req.result
        openDbs.add(db)
        db.addEventListener('close', () => openDbs.delete(db))
      })
      return req
    },
    deleteDatabase: (name: string) => factory.deleteDatabase(name),
    cmp: (a: unknown, b: unknown) => factory.cmp(a, b),
    databases: () => factory.databases(),
  } as unknown as IDBFactory
  const closeAll = () => {
    for (const db of [...openDbs]) {
      openDbs.delete(db)
      db.close()
    }
  }
  return { tracked, closeAll }
}

const indexedDbSubject: StoreSubject = {
  name: 'IndexedDbBoardStore',
  async create(): Promise<StorePlace> {
    const factory = new IDBFactory()
    const { tracked, closeAll } = trackConnections(factory)
    const cleanups: Array<() => Promise<void>> = []
    return {
      open: () => new IndexedDbBoardStore(tracked, { deadlineMs: 40, openDeadlineMs: 80 }),
      arrange: {
        newerBuild: () => rwTx(factory, BOARDS, (s) => s.put({ id: CURRENT_BOARD, doc: serializeDoc(createEmptyDoc()), rev: 'future-rev', updatedAt: 1 }), FUTURE_DB_VERSION),
        unreadable: () => rwTx(factory, BOARDS, (s) => s.put({ id: CURRENT_BOARD, doc: { version: 99, junk: true }, updatedAt: 0 })),
        dropImageBytes: (assetId) => rwTx(factory, ASSETS, (s) => s.delete(assetId)),
        hold: async () => {
          const release = await holdDb(factory)
          cleanups.push(release)
          return release
        },
        legacyRow: (doc, updatedAt) => rwTx(factory, BOARDS, (s) => s.put(updatedAt === null ? { id: CURRENT_BOARD, doc } : { id: CURRENT_BOARD, doc, updatedAt })),
      },
      fingerprint: () => fingerprintDb(factory),
      restart: async () => {
        closeAll()
        await tick(0)
      },
      dispose: async () => {
        for (const release of cleanups.splice(0)) await release()
        closeAll()
      },
    }
  },
}

describeBoardStoreContract(indexedDbSubject)
