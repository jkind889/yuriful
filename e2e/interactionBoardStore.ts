// Resolved by the browser test bundle only. Keeps the real IndexedDB store
// behaviour while letting blocked-upgrade specs shorten the wait deadlines
// via `window.__idbDeadlines`.
import { IndexedDbBoardStore as BaseIndexedDbBoardStore } from '../src/persistence/boardStore.ts'
import type { IndexedDbBoardStoreOptions } from '../src/persistence/boardStore.ts'

export * from '../src/persistence/boardStore.ts'

interface IdbDeadlinesWindow {
  __idbDeadlines?: IndexedDbBoardStoreOptions
}

export class IndexedDbBoardStore extends BaseIndexedDbBoardStore {
  constructor(factory?: IDBFactory, opts?: IndexedDbBoardStoreOptions) {
    const overrides =
      typeof window !== 'undefined' ? (window as unknown as IdbDeadlinesWindow).__idbDeadlines : undefined
    super(factory, overrides ? { ...overrides, ...opts } : opts)
  }
}
