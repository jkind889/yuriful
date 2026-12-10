// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseArgs } from './command.ts'

describe('the vault command’s arguments (rules 1 to 3 and 22)', () => {
  it('reads the folder, the port, the device and --init in any order; the port is 5173 unless given', () => {
    expect(parseArgs(['D:/Yuriful'])).toEqual({ folder: 'D:/Yuriful', port: 5173, init: false })
    expect(parseArgs(['--init', '--port', '5300', '/Users/mars/Yuriful vault', '--device', 'yoru'])).toEqual({ folder: '/Users/mars/Yuriful vault', port: 5300, device: 'yoru', init: true })
  })

  it('refuses no folder, two folders, an unknown option and a port that is not one', () => {
    expect(parseArgs([])).toEqual({ error: 'Give the folder to start Yuriful on.' })
    expect(parseArgs(['--port', '5300'])).toEqual({ error: 'Give the folder to start Yuriful on.' })
    expect(parseArgs(['a', 'b'])).toEqual({ error: 'Give one folder. b is a second.' })
    expect(parseArgs(['a', '--open'])).toEqual({ error: '--open is not an option.' })
    for (const port of ['0', '65536', 'abc', '5173x', '']) expect(parseArgs(['a', '--port', port])).toHaveProperty('error')
    expect(parseArgs(['a', '--device'])).toEqual({ error: '--device needs a value.' })
  })
})
