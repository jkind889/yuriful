/**
 * The `BoardStore` the tab uses with a vault (agent canvas, Slice 2 plan, rules 14 to 19 and 28),
 * talking to the server's routes (`vaultApi.ts`) with `fetch`. No browser-only API: it runs in the
 * tab and, for tests, in Node.
 *
 * It builds the board file's text itself (`writeBoardFile`), so it knows the revision a save will
 * give before the server answers (`textRevision`, worked out without waiting). An ordinary save
 * sends the change in the small form and that revision (rule 14a); the whole board goes only when
 * there is no change to send or the server asks for it. Images the vault lacks are sent before the
 * save that names them, once the server has said which (rule 15). Clean-up does nothing (rule 13).
 */
import { readBoardFile, writeBoardFile } from '../model/boardFile.ts'
import { DEFAULT_VIEWPORT, referencedAssetIds } from '../model/doc.ts'
import { newId } from '../model/id.ts'
import type { BoardState } from '../model/ops.ts'
import { compactOps } from '../model/opsCompact.ts'
import { DOC_VERSION } from '../model/types.ts'
import type { BoardDoc, StoredAsset } from '../model/types.ts'
import { imageTypeOfFileName } from '../model/vaultNames.ts'
import {
  BoardConflictError,
  MissingAssetError,
  NewerBoardError,
  StorageBusyError,
  UnreadableBoardError,
  UnstorableBoardError,
  tokensMatch,
} from './boardStore.ts'
import type { AssetBytes, BoardStore, LoadedBoard, OpEntry, RevisionToken } from './boardStore.ts'
import { textRevision } from './sha256.ts'
import type { ImageAnswer, ImageUpload, LoadAnswer, SaveAnswer, SaveRequest, VaultInfo } from './vaultApi.ts'

/** The server did not answer, or answered in a way that leaves open whether the save was written (rule 29). */
export class VaultUnreachableError extends Error {
  constructor(message = 'Can’t reach Yuriful. Changes stay in this tab and save when it is back.') {
    super(message)
    this.name = 'VaultUnreachableError'
  }
}

export interface HttpBoardStoreOptions {
  /** The server's address, such as `http://127.0.0.1:5173`; the page's own when absent. */
  baseUrl?: string
  /** Sent as `Authorization: Bearer`. The tab leaves it out: its cookie carries the token. */
  token?: string
}

const stateOf = (doc: BoardDoc): BoardState => ({
  title: doc.title,
  frames: doc.frames,
  objects: doc.objects,
  ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
  ...(doc.appearance && { appearance: doc.appearance }),
})

function errorOf(answer: Exclude<SaveAnswer | ImageAnswer, { ok: true }>): Error {
  switch (answer.error) {
    case 'conflict':
      return answer.outside ? new BoardConflictError('This board was changed outside Yuriful.') : new BoardConflictError()
    case 'newer':
      return new NewerBoardError()
    case 'missing':
      return new MissingAssetError()
    case 'unstorable':
      return new UnstorableBoardError()
    case 'busy':
      return new StorageBusyError(`${answer.file} is open in another program. Close it there, then Retry.`)
    case 'need-board':
      return new Error('Yuriful could not take this save.')
    case 'bad-request':
      return new Error(answer.detail)
  }
}

export class HttpBoardStore implements BoardStore {
  private readonly base: string
  private readonly headers: Record<string, string>
  private device: string | null = null
  private boardId: string | null = null
  /** The id a new board is given; kept until a save of it succeeds, so a retry writes the same text. */
  private newBoardId: string | null = null
  /** The revision last loaded or saved, and the revision this build would write for that same board (rule 18). */
  private last: { rev: string; canonical: string } | null = null
  /** Rule 19: revisions sent in saves whose answer never came, by the revision they were made against ('' for none). */
  private readonly lost = new Map<string, Set<string>>()
  /**
   * Rule 15: the images the vault holds in files of their own, as far as this tab knows: loaded from
   * them, or sent and taken. Any other image is sent before the save that first names it, because a
   * file name holds only the beginning of an id and the server cannot tell from names alone that a
   * file which fits a new image is another image's.
   */
  private readonly held = new Set<string>()

  constructor(opts: HttpBoardStoreOptions = {}) {
    this.base = (opts.baseUrl ?? '').replace(/\/+$/, '')
    this.headers = opts.token ? { Authorization: `Bearer ${opts.token}` } : {}
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await globalThis.fetch(`${this.base}${path}`, { ...init, headers: { ...this.headers, ...(init.headers as Record<string, string> | undefined) } })
    } catch {
      throw new VaultUnreachableError()
    }
  }

  private async getJson<T>(path: string): Promise<T> {
    const res = await this.request(path)
    if (!res.ok) throw new Error(`Yuriful refused to answer (${res.status}).`)
    return (await res.json()) as T
  }

  private async fetchInfo(): Promise<void> {
    const info = await this.getJson<VaultInfo>('/api/vault')
    this.device = info.device
    this.boardId ??= info.board?.id ?? null
  }

  async load(): Promise<LoadedBoard | null> {
    const answer = await this.getJson<LoadAnswer>('/api/board')
    this.device = answer.device
    if (answer.state === 'busy') throw new StorageBusyError(`${answer.file} is open in another program. Close it there, then Reload.`)
    this.lost.clear()
    this.held.clear()
    if (answer.state === 'empty') {
      this.last = null
      this.boardId = null
      return null
    }
    if (answer.state !== 'ok') throw answer.state === 'newer' ? new NewerBoardError() : new UnreadableBoardError()
    const read = readBoardFile(answer.text)
    if (!read.ok) throw read.reason === 'newer' ? new NewerBoardError() : new UnreadableBoardError()
    this.boardId = read.meta.id
    const canonical = writeBoardFile(read.board, { id: read.meta.id, savedBy: answer.device })
    this.last = { rev: answer.rev, canonical: canonical === null ? answer.rev : textRevision(canonical) }

    // An image whose file is missing is left out; the editor then opens the board read-only (rule 24).
    const assets = new Map<string, StoredAsset>()
    await Promise.all(
      answer.images.map(async ([id, file]) => {
        if (file === null) return
        const res = await this.request(`/api/assets/${encodeURIComponent(file)}`)
        if (res.status === 404) return
        if (!res.ok) throw new Error(`Yuriful could not send the image ${file} (${res.status}).`)
        assets.set(id, { id, name: file, type: imageTypeOfFileName(file), bytes: await res.arrayBuffer() })
        this.held.add(id)
      }),
    )
    const doc: BoardDoc = { version: DOC_VERSION, ...read.board, viewport: { ...DEFAULT_VIEWPORT } }
    return { doc, assets, token: { kind: 'rev', rev: answer.rev } }
  }

  async save(doc: BoardDoc, expected: RevisionToken, bytes: AssetBytes, entry?: OpEntry): Promise<RevisionToken> {
    if (expected.kind === 'legacy') throw new BoardConflictError() // a browser row never names a vault's board
    const board = stateOf(doc)
    // Rule 9: a board that would not load again is refused before anything is asked of the server.
    if (this.device === null) {
      if (writeBoardFile(board, { id: 'board', savedBy: '' }) === null) throw new UnstorableBoardError()
      await this.fetchInfo()
    }
    if (expected.kind === 'rev' && this.boardId === null) await this.fetchInfo()
    const id = expected.kind === 'absent' ? (this.newBoardId ??= newId()) : (this.boardId ?? newId())
    const text = writeBoardFile(board, { id, savedBy: this.device ?? '' })
    if (text === null) throw new UnstorableBoardError()
    const rev = textRevision(text)
    const base = expected.kind === 'rev' ? expected.rev : null

    // Rule 18: the same board as the one stored (only the view changed) sends nothing.
    if (base !== null && this.last?.rev === base && (rev === base || rev === this.last.canonical)) return expected

    const mine = [...(this.lost.get(base ?? '') ?? [])]
    const withOps = entry !== undefined && entry.ops.length > 0 && tokensMatch(entry.base, expected)
    const request: SaveRequest = {
      base,
      rev,
      ...(mine.length > 0 && { mine }),
      ...(withOps && { ops: compactOps(entry.ops) }),
      // Rule 14a: the whole board only when there is no change to send from a board the server holds.
      ...((!withOps || base === null || mine.length > 0) && { text }),
      ...(entry && { author: entry.author, at: entry.at }),
    }

    // Rule 15: images new to this tab go first, all of them or none (a refusal below then writes nothing).
    const ids = [...referencedAssetIds(board.objects)]
    const fresh = ids.filter((assetId) => !this.held.has(assetId)).map((assetId) => ({ assetId, asset: bytes(assetId) }))
    if (fresh.every((f) => f.asset)) {
      for (const { assetId, asset } of fresh) await this.putImage(assetId, asset!, { name: asset!.name, type: asset!.type, base, ...(mine.length > 0 && { mine }), ids })
    }

    let answer = await this.post(request)
    for (let round = 0; round < 3 && !answer.ok; round++) {
      if (answer.error === 'need-board' && request.text === undefined) {
        request.text = text
      } else if (answer.error === 'missing') {
        // Nothing is sent unless every missing image can be, so a refusal writes nothing.
        const supplied = answer.ids.map((assetId) => ({ assetId, asset: bytes(assetId) }))
        if (supplied.some((s) => !s.asset)) throw new MissingAssetError()
        for (const { assetId, asset } of supplied) await this.putImage(assetId, asset!, { name: asset!.name, type: asset!.type, base, ...(mine.length > 0 && { mine }), ids })
      } else break
      answer = await this.post(request)
    }
    if (!answer.ok) throw errorOf(answer)
    this.lost.clear()
    this.boardId = id
    this.newBoardId = null
    this.last = { rev: answer.rev, canonical: answer.rev }
    return { kind: 'rev', rev: answer.rev }
  }

  private async post(request: SaveRequest): Promise<SaveAnswer> {
    // Rule 19: a save whose answer never comes may have been written; the next save may then find it.
    const lostIt = () => {
      const key = request.base ?? ''
      this.lost.set(key, (this.lost.get(key) ?? new Set()).add(request.rev))
    }
    let res: Response
    try {
      res = await this.request('/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })
    } catch (e) {
      lostIt()
      throw e
    }
    if (res.status === 401 || res.status === 403) throw new Error(`Yuriful refused this tab (${res.status}).`)
    try {
      const answer = (await res.json()) as SaveAnswer
      if (res.status >= 500 && !(res.status === 503 && !answer.ok && answer.error === 'busy')) throw new Error('internal')
      return answer
    } catch {
      lostIt()
      throw new VaultUnreachableError()
    }
  }

  private async putImage(id: string, asset: StoredAsset, upload: ImageUpload): Promise<void> {
    const head = new TextEncoder().encode(`${JSON.stringify(upload)}
`)
    const body = new Uint8Array(head.length + asset.bytes.byteLength)
    body.set(head)
    body.set(new Uint8Array(asset.bytes), head.length)
    const res = await this.request(`/api/assets/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body })
    let answer: ImageAnswer
    try {
      answer = (await res.json()) as ImageAnswer
    } catch {
      throw new VaultUnreachableError()
    }
    if (!answer.ok) throw errorOf(answer)
    this.held.add(id)
  }

  /** Rule 13: an image stays in `assets/` when the board stops using it. Nothing is sent. */
  async pruneAssets(): Promise<void> {}
}
