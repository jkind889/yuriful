import { expect, it, vi } from 'vitest'
import * as proposals from '../src/model/proposals/index.ts'
import { apiRequest, startProposalServer, stubPreviewRenderer } from './proposals.testkit.ts'
import { remoteTools, TOOLS } from './readingTools.ts'

it('describes placement and styling directly on additions in every proposal tool', () => {
  for (const name of ['preview_proposal', 'propose_changes', 'follow_up']) {
    const changes = TOOLS.find(t => t.name === name)!.inputSchema.properties.changes!.description
    expect(changes).toMatch(/"add-video".*MP4 or WebM.*250 MB.*"caption".*"place".*"name"/)
    const mac = remoteTools(true).find(t => t.name === name)!.inputSchema.properties.changes!.description
    expect(mac).toMatch(/"add-video".*absolute Mac path.*100 MB/)
    expect(remoteTools().find(t => t.name === name)!.inputSchema.properties.changes!.description).not.toContain('add-video')
    const text = changes.slice(changes.indexOf('"add-text"'), changes.indexOf('"add-image"'))
    const frame = changes.slice(changes.indexOf('"add-frame"'), changes.indexOf('"add-wire"'))
    for (const field of ['words', 'note', 'width', 'font', 'fontSize', 'color', 'align', 'background', 'surface']) {
      expect(text).toContain(`"${field}"`)
    }
    expect(text).toMatch(/list_fonts.*6 to 400/)
    expect(text).toContain('freeform')
    for (const field of ['title', 'width', 'height', 'fill', 'layout', 'column', 'grid', 'masonry', 'rows', 'columns']) {
      expect(frame).toContain(`"${field}"`)
    }
    expect(frame).toMatch(/1 to 8.*only.*masonry/)
    for (const row of [text, frame]) {
      expect(row).toContain('"left"')
      expect(row).toContain('"top"')
      expect(row).toContain('"transparent"')
    }
  }
})

it('passes imported faces from new text and style rows to the proposal renderer once each', async () => {
  const renderer = stubPreviewRenderer()
  const draw = vi.spyOn(renderer, 'renderProposal')
  const s = await startProposalServer({ previewRenderer: renderer })
  try {
    const font = `font-${'a'.repeat(64)}` as const
    const other = `font-${'b'.repeat(64)}` as const
    // Exercise the route from the validated draft onward, independently of draft parsing.
    const items: proposals.ProposalItem[] = [
      { n: 1, kind: 'add-text', words: 'Title', font, fontName: 'Poster' },
      { n: 2, kind: 'add-text', words: 'Subtitle', font, fontName: 'Poster' },
      { n: 3, kind: 'add-text', words: 'Credit', font: 'mono' },
      { n: 4, kind: 'style', item: 'tx-front', target: 'text', style: { font: other }, saw: { font: 'sans' }, fontName: 'Book' },
    ]
    vi.spyOn(proposals, 'readDraft').mockReturnValueOnce({ ok: true, items })
    const url = `/api/boards/${encodeURIComponent(s.boardFile)}/preview-proposal`
    expect((await apiRequest(s, 'POST', url, { changes: items })).status).toBe(200)
    expect(draw.mock.calls[0]![0].fontIds).toEqual([font, other])
  } finally {
    await s.close()
  }
})
