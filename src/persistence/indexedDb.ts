export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
  })
}

/**
 * Resolves on commit. A failing request first raises `error` (when the transaction has
 * no error of its own yet) and then aborts the transaction, so the rejection waits for
 * `abort` and reports the most specific cause it saw.
 */
export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    let cause: unknown = null
    tx.oncomplete = () => resolve()
    tx.onerror = (event) => {
      cause ??= (event.target as IDBRequest | null)?.error ?? null
    }
    tx.onabort = () => reject(tx.error ?? cause ?? new Error('IndexedDB transaction aborted'))
  })
}
