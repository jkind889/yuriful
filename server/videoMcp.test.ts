import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { startVault } from '../src/persistence/testing/vaultHarness.ts'
import { startMcpServer } from './mcp.testkit.ts'
import { removeDir } from './testing.ts'
import { videoBoard, webm } from './video.testkit.ts'

it('reads, claims and describes video stills through MCP without changing a board revision', async () => {
  const vault = await startVault()
  const { folder } = vault
  const mcp = startMcpServer(folder, 'streams')
  try {
    const { board, frames, text } = videoBoard(folder)
    await mcp.initialize()
    const tool = async (name: string, args = {}) => {
      const rpc = await mcp.request('tools/call', { name, arguments: args })
      const answer = rpc.result as { isError: boolean; content: { text: string }[] }
      expect(answer.isError, JSON.stringify(rpc)).toBe(false)
      return answer.content[0]!.text
    }
    const item = { board, item: 'clip' }
    for (const words of [await tool('read_board', { board }), await tool('read_item', item)]) {
      for (const line of ['Video: [Waves.mp4](<../assets/Waves-ocean.mp4>)', '640 × 360', 'Length: 12.4 s', 'Trim: 1.5 s – 6.0 s',
        'Poster: [poster](<../assets/still-poster.png>)', 'Keyframes:', '[frame 3](<../assets/still-last.png>)']) expect(words).toContain(line)
    }
    expect(await tool('board_outline', { board })).toContain('1 video')
    expect(await tool('find', { query: 'Waves.mp4' })).toContain('^clip')
    const waiting = async () => Number((await tool('list_undescribed')).match(/awaiting descriptions: (\d+)/)?.[1])
    const before = await waiting()
    expect(before).toBeGreaterThan(0)
    const batch = await tool('claim_images')
    for (const line of [board + ' ^clip', 'Asset: ocean', 'Kind: video (12.4 s)', ...frames.map(f => path.join(folder, 'assets', 'still-' + f + '.png'))]) {
      expect(batch).toContain(line)
    }
    const description = 'Moonlit surf rolling in'
    await tool('describe_image', { asset: 'ocean', description })
    expect(await waiting()).toBe(before - 1)
    expect(await tool('read_board', { board })).toContain('Description: ' + description)
    expect(await tool('read_item', item)).toContain(description)
    expect(await tool('find', { query: 'moonlit waves' })).toContain('^clip')
    expect(fs.readFileSync(path.join(folder, 'boards', board), 'utf8')).toBe(text)
    expect(fs.readFileSync(path.join(folder, 'boards', 'Moving.md'), 'utf8')).toContain(description)
    const video = path.join(folder, 'Film.webm')
    fs.writeFileSync(video, webm)
    expect(await tool('capture', { video })).toContain('[video] Film.webm')
    expect(await tool('list_inbox')).toContain('[video] Film.webm')
  } finally {
    await mcp.closeInputAndWait()
    await vault.stop()
    removeDir(folder)
  }
})
