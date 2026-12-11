// @vitest-environment node
/// <reference types="node" />
/**
 * Rules for naming missing notes across all five reading surfaces (agent canvas Slice 7, Step 7b:
 * rule B19; plan rule A34, spec P12).
 *
 * The first suite pins today's exact output for an existing note and for the reading `.md` file
 * written beside the board (these pass before implementation). The second suite asserts that a
 * missing note carries `(missing; last known words)` after its path in `read_board`, `read_item`,
 * `find`, `live_context` and `read_picture`, while leaving existing notes and `boards/<name>.md`
 * untouched.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LiveContext, LiveLegendEntry, LiveServerMessage } from '../src/persistence/vaultApi.ts'
import {
  EXISTING_NOTE_FILE,
  MISSING_NOTE_CARD_WORDS,
  MISSING_NOTE_FILE,
  connectTab,
  startProposalServer,
  writeNoteOnDisk,
} from './proposals.testkit.ts'
import type { ProposalServer, TabSocket } from './proposals.testkit.ts'
import { run } from './readingCommand.ts'
import { runInProcess } from './readingCommand.testkit.ts'
import { CONTENT_NOTICE, callTool } from './readingTools.ts'

const servers: ProposalServer[] = []
const tabs: TabSocket[] = []

async function start(): Promise<ProposalServer> {
  const srv = await startProposalServer()
  servers.push(srv)
  return srv
}

async function openReadyTab(
  srv: ProposalServer,
  opts: { selectedIds?: string[]; visibleIds?: string[]; legend?: LiveLegendEntry[] } = {},
): Promise<TabSocket> {
  const tab = await connectTab(srv, srv.boardFile, 'tab-notes')
  tabs.push(tab)
  const ctx: LiveContext & { type: 'context' } = {
    type: 'context',
    boardFile: srv.boardFile,
    boardId: srv.boardId,
    selectedIds: opts.selectedIds ?? ['nt-pressing'],
    visibleIds: opts.visibleIds ?? ['nt-pressing'],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    canvasSize: { width: 1024, height: 768 },
    active: true,
    at: Date.now(),
  }
  tab.send(ctx)
  for (let i = 0; i < 100; i++) {
    const cur = srv.hub.context()
    if (cur.ok && cur.context.boardFile === srv.boardFile) break
    await new Promise((r) => setTimeout(r, 10))
  }
  if (opts.legend !== undefined) {
    const legend = opts.legend
    tab.ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as LiveServerMessage
      if (m.type === 'render-request') {
        tab.send({
          type: 'render-response',
          requestId: m.requestId,
          ok: true,
          mimeType: 'image/webp',
          dataBase64: 'UklGRg==',
          width: m.width,
          height: 400,
          legend,
        })
      }
    })
  }
  return tab
}

afterEach(async () => {
  for (const t of tabs.splice(0)) t.close()
  for (const s of servers.splice(0)) await s.close()
})

const SUFFIX = '(missing; last known words)'

// ---- 1. Pinned today: existing notes and the board's .md reading file ----------------------------

describe('B19 (pinned today): existing notes read exactly as today across all five surfaces, and boards/<name>.md is unchanged', () => {
  it('B19: existing note reads exactly as today in read_board and read_item', async () => {
    const srv = await start()
    const expectedBlock = `Note: notes/${EXISTING_NOTE_FILE}\n\n# Test pressing due 14 March\n\nWarm grain on side B\n[GQ] ^nt-pressing`

    const board = await callTool(srv.dir, 'read_board', { board: 'Studio' })
    expect(board.isError).toBe(false)
    expect(board.text).toContain(expectedBlock)
    expect(board.text).not.toContain(`Note: notes/${EXISTING_NOTE_FILE} ${SUFFIX}`)

    const item = await callTool(srv.dir, 'read_item', { board: 'Studio', item: 'GQ' })
    expect(item).toEqual({
      isError: false,
      text: `${CONTENT_NOTICE}\n\n${expectedBlock}\n`,
    })
  })

  it('B19: existing note reads exactly as today in find', async () => {
    const srv = await start()
    const found = await callTool(srv.dir, 'find', { query: 'Test pressing due 14 March' })
    expect(found.isError).toBe(false)
    expect(found.text).toContain('- Text in “Notes” [GQ] (^nt-pressing): Test pressing due 14 March')
    expect(found.text).not.toContain(SUFFIX)
  })

  it('B19: existing note reads exactly as today in live_context (Selected and In view)', async () => {
    const srv = await start()
    await openReadyTab(srv, { selectedIds: ['nt-pressing'], visibleIds: ['nt-pressing'] })

    const ctx = await callTool(srv.dir, 'live_context', {})
    expect(ctx.isError).toBe(false)
    expect(ctx.text).toContain(`Note: notes/${EXISTING_NOTE_FILE}, "Stale card copy of pressing"\n[GQ] ^nt-pressing`)
    expect(ctx.text).toContain(`- text [GQ] (^nt-pressing): Note: notes/${EXISTING_NOTE_FILE}, "Stale card copy of pressing"`)
    expect(ctx.text).not.toContain(SUFFIX)
  })

  it('B19: existing note reads exactly as today in read_picture legend', async () => {
    const srv = await start()
    await openReadyTab(srv, {
      selectedIds: ['nt-pressing'],
      visibleIds: ['nt-pressing'],
      legend: [{ code: 'GQ', id: 'nt-pressing', kind: 'text' }],
    })

    const pic = await callTool(srv.dir, 'read_picture', { target: 'viewport', labels: true })
    expect(pic.isError).toBe(false)
    expect(pic.text).toContain(`- GQ: text [GQ] (^nt-pressing): Note: notes/${EXISTING_NOTE_FILE}, "Stale card copy of pressing"`)
    expect(pic.text).not.toContain(SUFFIX)
  })

  it('B19: the Markdown file written beside the board keeps one-line note references and never adds the missing suffix', async () => {
    const srv = await start()
    const mdPath = path.join(srv.dir, 'boards', srv.boardFile.replace(/\.board\.jsonl$/, '.md'))
    const md = fs.readFileSync(mdPath, 'utf8')
    expect(md).toContain(`Note: notes/${EXISTING_NOTE_FILE}, "Stale card copy of pressing"\n[GQ] ^nt-pressing`)
    expect(md).toContain(`Note: notes/${MISSING_NOTE_FILE}, "${MISSING_NOTE_CARD_WORDS}"\n[GM] ^nt-missing`)
    expect(md).not.toContain(SUFFIX)
  })
})

// ---- 2. Missing notes in all five reading surfaces -----------------------------------------------

describe('B19: a missing note carries "(missing; last known words)" after its path in all five surfaces', () => {
  it('B19: read_board marks the missing note and leaves the existing note unchanged', async () => {
    const srv = await start()
    const res = await callTool(srv.dir, 'read_board', { board: 'Studio' })
    expect(res.isError).toBe(false)
    expect(res.text).toContain(
      `Note: notes/${MISSING_NOTE_FILE} ${SUFFIX}\n\n${MISSING_NOTE_CARD_WORDS}\n[GM] ^nt-missing`,
    )
    expect(res.text).toContain(
      `Note: notes/${EXISTING_NOTE_FILE}\n\n# Test pressing due 14 March\n\nWarm grain on side B\n[GQ] ^nt-pressing`,
    )
    expect(res.text).not.toContain(`Note: notes/${EXISTING_NOTE_FILE} ${SUFFIX}`)
  })

  it('B19: read_item (card and enclosing frame) and CLI read mark the missing note with (missing; last known words)', async () => {
    const srv = await start()
    const expected = `Note: notes/${MISSING_NOTE_FILE} ${SUFFIX}\n\n${MISSING_NOTE_CARD_WORDS}\n[GM] ^nt-missing\n`

    const item = await callTool(srv.dir, 'read_item', { board: 'Studio', item: 'GM' })
    expect(item).toEqual({
      isError: false,
      text: `${CONTENT_NOTICE}\n\n${expected}`,
    })

    const cli = await runInProcess(run, [srv.dir, 'read', 'Studio', 'GM'])
    expect(cli).toEqual({ code: 0, out: expected, err: '' })

    const frame = await callTool(srv.dir, 'read_item', { board: 'Studio', item: 'Notes' })
    expect(frame.isError).toBe(false)
    expect(frame.text).toContain(`Note: notes/${MISSING_NOTE_FILE} ${SUFFIX}`)
    expect(frame.text).not.toContain(`Note: notes/${EXISTING_NOTE_FILE} ${SUFFIX}`)
  })

  it('B19: find names the missing note with its path and (missing; last known words) on the hit line', async () => {
    const srv = await start()
    const res = await callTool(srv.dir, 'find', { query: 'Last known pressing' })
    expect(res.isError).toBe(false)
    const hitLine = res.text.split('\n').find((l) => l.includes('^nt-missing'))
    expect(hitLine, 'missing note hit line present').toBeDefined()
    expect(hitLine).toContain(`notes/${MISSING_NOTE_FILE} ${SUFFIX}`)
    expect(hitLine).toContain(MISSING_NOTE_CARD_WORDS)
  })

  it('B19: live_context names the missing note with (missing; last known words) in both Selected and In view', async () => {
    const srv = await start()
    await openReadyTab(srv, {
      selectedIds: ['nt-missing', 'nt-pressing'],
      visibleIds: ['nt-missing', 'nt-pressing'],
    })

    const res = await callTool(srv.dir, 'live_context', {})
    expect(res.isError).toBe(false)

    const [selectedSection, inViewSection] = res.text.split('## In view')
    expect(selectedSection, 'Selected section').toContain(`Note: notes/${MISSING_NOTE_FILE} ${SUFFIX}`)
    expect(selectedSection, 'Selected keeps existing note unmarked').not.toContain(`Note: notes/${EXISTING_NOTE_FILE} ${SUFFIX}`)

    expect(inViewSection, 'In view section').toBeDefined()
    const missingLine = inViewSection!.split('\n').find((l) => l.includes('^nt-missing'))
    const existingLine = inViewSection!.split('\n').find((l) => l.includes('^nt-pressing'))
    expect(missingLine, 'In view missing note line').toContain(`Note: notes/${MISSING_NOTE_FILE} ${SUFFIX}`)
    expect(existingLine, 'In view existing note line').not.toContain(SUFFIX)
  })

  it('B19: read_picture legend names the missing note with (missing; last known words)', async () => {
    const srv = await start()
    await openReadyTab(srv, {
      selectedIds: ['nt-missing'],
      visibleIds: ['nt-missing', 'nt-pressing'],
      legend: [
        { code: 'GM', id: 'nt-missing', kind: 'text' },
        { code: 'GQ', id: 'nt-pressing', kind: 'text' },
      ],
    })

    const res = await callTool(srv.dir, 'read_picture', { target: 'viewport', labels: true })
    expect(res.isError).toBe(false)
    const missingLegend = res.text.split('\n').find((l) => l.includes('^nt-missing'))
    const existingLegend = res.text.split('\n').find((l) => l.includes('^nt-pressing'))
    expect(missingLegend, 'legend missing note line').toContain(`Note: notes/${MISSING_NOTE_FILE} ${SUFFIX}`)
    expect(existingLegend, 'legend existing note line').not.toContain(SUFFIX)
  })

  it('B19: deleting a note file turns on (missing; last known words) at once and restoring it removes the suffix, leaving boards/<name>.md unchanged', async () => {
    const srv = await start()
    const mdPath = path.join(srv.dir, 'boards', srv.boardFile.replace(/\.board\.jsonl$/, '.md'))
    const mdBefore = fs.readFileSync(mdPath, 'utf8')

    // Initially present: no missing suffix.
    const before = await callTool(srv.dir, 'read_item', { board: 'Studio', item: 'GQ' })
    expect(before.text).not.toContain(SUFFIX)

    // Delete the note file outside Yuriful.
    fs.rmSync(path.join(srv.dir, 'notes', EXISTING_NOTE_FILE))
    const gone = await callTool(srv.dir, 'read_item', { board: 'Studio', item: 'GQ' })
    expect(gone.isError).toBe(false)
    expect(gone.text).toContain(`Note: notes/${EXISTING_NOTE_FILE} ${SUFFIX}\n\nStale card copy of pressing\n[GQ] ^nt-pressing`)

    // Restore the note file.
    writeNoteOnDisk(srv.dir, EXISTING_NOTE_FILE, 'Restored pressing notes\n')
    const back = await callTool(srv.dir, 'read_item', { board: 'Studio', item: 'GQ' })
    expect(back.isError).toBe(false)
    expect(back.text).toContain(`Note: notes/${EXISTING_NOTE_FILE}\n\nRestored pressing notes\n[GQ] ^nt-pressing`)
    expect(back.text).not.toContain(SUFFIX)

    // Reading .md file beside the board never changed.
    expect(fs.readFileSync(mdPath, 'utf8')).toBe(mdBefore)
  })
})
