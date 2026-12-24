// @vitest-environment node
/// <reference types="node" />
/** The command `drop`: what it takes, where its folder and paths come from, and the launcher run from another project. */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makePng, readStoredProposals, startProposalServer, stubPreviewRenderer, type ProposalServer } from './proposals.testkit.ts'
import { USAGE, run } from './readingCommand.ts'
import { YURIFUL_MJS } from './readingCommand.testkit.ts'
import { removeDir, tempDir } from './testing.ts'
import { mp4 } from './video.testkit.ts'

let project: string
const servers: ProposalServer[] = []
const extraDirs: string[] = []
beforeEach(() => {
  vi.stubEnv('YURIFUL_VAULT', undefined)
  project = tempDir('yuriful-project-')
  for (const [name, width] of [['a.png', 30], ['b.png', 40], ['c.png', 50]] as const) fs.writeFileSync(path.join(project, name), makePng(width, 20))
  fs.writeFileSync(path.join(project, 'demo.mp4'), mp4)
  fs.writeFileSync(path.join(project, 'NOTES.md'), 'Focus ring kept\n')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const s of servers.splice(0)) await s.close()
  for (const dir of extraDirs.splice(0)) removeDir(dir)
  removeDir(project)
})

async function open(checks = { refusals: [] as string[], warnings: [] as string[] }) {
  const renderer = stubPreviewRenderer()
  const plain = renderer.renderProposal.bind(renderer)
  renderer.renderProposal = async (request) => {
    const result = await plain(request)
    return result.ok && request.proposal ? { ...result, checks } : result
  }
  const s = await startProposalServer({ previewGate: true, previewRenderer: renderer })
  servers.push(s)
  return { s, stored: () => readStoredProposals(s.dir, s.boardId) }
}

async function command(argv: string[], cwd: string | undefined = project) {
  let out = ''
  let err = ''
  const code = await run(argv, { out: (text) => { out += text }, err: (text) => { err += text }, cwd })
  return { code, out, err }
}

/** The files of a proposal in order, by the width each picture was made with. */
const shapes = (proposal: ReturnType<typeof readStoredProposals>[number] | undefined) =>
  proposal?.items.map((item) => (item.kind === 'add-image' ? item.sourceWidth : item.kind))

describe('drop: what it takes', () => {
  it('takes several files after one option and the option again, in order', async () => {
    const { s, stored } = await open()
    const res = await command([s.dir, 'drop', 'Studio', '--image', 'c.png', 'a.png', '--title', 'Toolbar', '--video', 'demo.mp4', '--image', 'b.png', '--note', '-- quiet --', '--frame', 'Sleeves'])
    expect(res).toMatchObject({ code: 0, err: '' })
    const [proposal] = stored()
    expect(res.out).toContain(`Proposal ${proposal!.id} waits on “Studio”`)
    expect(shapes(proposal)).toEqual(['add-text', 50, 30, 40, 'add-video'])
    expect(proposal).toMatchObject({ author: { name: 'Command line' }, reason: 'Review this update.', items: [{ words: '## Toolbar\n\n-- quiet --' }, {}, {}, {}, {}] })
  })

  it('passes on the agent, model, run, reason and note file', async () => {
    const { s, stored } = await open()
    const res = await command([s.dir, 'drop', 'Studio', '--note-file', 'NOTES.md', '--agent', 'Builder', '--model', 'Opus', '--run', 'task-1', '--reason', 'Check the ring'])
    expect(res).toMatchObject({ code: 0, err: '' })
    expect(stored()).toMatchObject([{ author: { name: 'Builder' }, model: 'Opus', run: 'task-1', reason: 'Check the ring', items: [{ words: 'Focus ring kept\n' }] }])
  })

  it('keeps an agent’s name as typed, or refuses it', async () => {
    const { s, stored } = await open()
    const name = 'Repo worker 12345678901234567890 toolbar'
    expect(name).toHaveLength(40)
    expect(await command([s.dir, 'drop', 'Studio', '--note', 'x', '--agent', name])).toMatchObject({ code: 0, err: '' })
    for (const agent of [`${name}s`, 'café', 'Worker—1', 'Worker  1']) {
      expect(await command([s.dir, 'drop', 'Studio', '--note', 'x', '--agent', agent]), agent).toEqual({ code: 1, out: '', err: 'Give the agent’s name in up to 40 plain ASCII characters, with single spaces.\n' })
    }
    expect(stored().map((p) => p.author.name)).toEqual([name])
  })

  it('takes --help and -h as the words of an option', async () => {
    const { s, stored } = await open()
    expect(await command([s.dir, 'drop', 'Studio', '--note', '--help'])).toMatchObject({ code: 0, err: '' })
    vi.stubEnv('YURIFUL_VAULT', s.dir)
    expect(await command(['drop', 'Studio', '--title', '-h'])).toMatchObject({ code: 0, err: '' })
    expect(stored().map((p) => p.items.map((item) => item.kind === 'add-text' && item.words))).toEqual(expect.arrayContaining([['--help'], ['## -h']]))
    expect(await command([project, 'rename-board', 'Studio', '--title', '-h'])).toMatchObject({ code: 1, out: '' })
  })

  it('refuses words it cannot use in one sentence', async () => {
    const once = ['--frame', '--note', '--note-file', '--title', '--reason', '--agent', '--model', '--run']
    const cases: Array<[string[], string]> = [
      [[], 'drop needs a board right after it: its file or its title.'],
      [['--image', 'a.png', 'Studio'], 'drop needs a board right after it: its file or its title.'],
      [['Studio', 'Other'], 'drop takes one board. Put a name that holds spaces in quotes.'],
      [['Studio', '--title', 'My', 'title'], 'drop takes one board. Put a name that holds spaces in quotes.'],
      [['Studio', '--image', 'a.png', '--colour', 'red'], '--colour is not an option of drop.'],
      [['Studio', '--image'], '--image needs a value.'],
      [['Studio', '--image', '--title', 'T'], '--image needs a value.'],
      [['Studio', '--video', ''], '--video needs a value.'],
      [['Studio', '--note', 'a', '--note-file', 'NOTES.md'], 'Give either --note or --note-file.'],
      ...once.flatMap((option): Array<[string[], string]> => [
        [['Studio', option], `${option} needs a value.`],
        [['Studio', option, '--image', 'a.png'], `${option} needs a value.`],
        [['Studio', option, 'x', option, 'y'], `drop takes ${option} once.`],
        ...(option === '--note' ? [] : [[['Studio', option, ''], `${option} needs a value.`] as [string[], string]]),
      ]),
    ]
    for (const [words, sentence] of cases) expect(await command([project, 'drop', ...words]), words.join(' ')).toEqual({ code: 1, out: '', err: `${sentence}\n` })
  })

  it('prints a refused preview with the pictures to look at', async () => {
    const { s } = await open({ refusals: ['Text runs past its frame.'], warnings: [] })
    const res = await command([s.dir, 'drop', 'Studio', '--note', 'x'])
    expect(res).toMatchObject({ code: 1, out: '' })
    expect(res.err).toMatch(/^Refused:\n- Text runs past its frame\.\n/)
    const files = [...res.err.matchAll(/^(?:Overview|Close view): Written to (.+)$/gm)].map((m) => m[1]!)
    expect(files).toHaveLength(2)
    for (const file of files) expect(fs.readFileSync(file).subarray(1, 4).toString()).toBe('PNG')
    removeDir(path.dirname(files[0]!))
  })

  it('refuses a stopped vault and missing or invalid paths in one sentence on stderr with empty stdout', async () => {
    const { s } = await open()
    const cases: Array<[string[], string, string | undefined]> = [
      [[s.dir, 'drop', 'Studio', '--image', 'missing.png'], 'missing.png was not found.', undefined],
      [[s.dir, 'drop', 'Studio', '--note-file', 'missing.md'], 'missing.md was not found.', undefined],
      [[s.dir, 'drop', 'Studio', '--image', 'shots-dir'], 'shots-dir is a folder, not an image.', undefined],
    ]
    fs.mkdirSync(path.join(project, 'shots-dir'))
    for (const [argv, expected, envVault] of cases) {
      vi.stubEnv('YURIFUL_VAULT', envVault)
      const res = await command(argv)
      expect(res.code, argv.join(' ')).toBe(1)
      expect(res.out, argv.join(' ')).toBe('')
      expect(res.err, argv.join(' ')).toBe(`${expected}\n`)
      expect(res.err.trim()).not.toContain('\n')
    }

    // Stop the vault: both explicit <folder> and YURIFUL_VAULT refuse cleanly in one sentence.
    s.vault.close()
    for (const [argv, envVault] of [
      [[s.dir, 'drop', 'Studio', '--image', 'a.png'], undefined],
      [['drop', 'Studio', '--image', 'a.png'], s.dir],
    ] as const) {
      vi.stubEnv('YURIFUL_VAULT', envVault)
      const res = await command([...argv])
      expect(res.code, argv.join(' ')).toBe(1)
      expect(res.out, argv.join(' ')).toBe('')
      expect(res.err, argv.join(' ')).toBe('Start Yuriful on this folder to drop an update.\n')
      expect(res.err.trim()).not.toContain('\n')
    }
  })
})

describe('drop: which folder', () => {
  it('uses YURIFUL_VAULT when the folder is left out', async () => {
    const { s, stored } = await open()
    vi.stubEnv('YURIFUL_VAULT', ` ${s.dir} `)
    expect(await command(['drop', 'Studio', '--image', 'a.png'])).toMatchObject({ code: 0, err: '' })
    vi.stubEnv('YURIFUL_VAULT', path.relative(project, s.dir))
    expect(await command(['drop', 'Studio', '--image', 'b.png'])).toMatchObject({ code: 0, err: '' })
    expect(stored().map(shapes).flat().sort()).toEqual([30, 40])
  })

  it('asks for a folder when YURIFUL_VAULT is missing or blank', async () => {
    for (const value of [undefined, '', '  ']) {
      vi.stubEnv('YURIFUL_VAULT', value)
      expect(await command(['drop', 'Studio', '--note', 'x'])).toEqual({ code: 1, out: '', err: 'Set YURIFUL_VAULT or give the folder before drop.\n' })
    }
  })

  it('takes a folder named before the command over YURIFUL_VAULT, also one called drop', async () => {
    const { s, stored } = await open()
    vi.stubEnv('YURIFUL_VAULT', path.join(project, 'nowhere'))
    expect(await command([path.relative(project, s.dir), 'drop', 'Studio', '--note', 'x'])).toMatchObject({ code: 0, err: '' })
    expect(stored()).toHaveLength(1)
    vi.stubEnv('YURIFUL_VAULT', s.dir)
    for (const words of [['boards'], ['drop', 'Studio', '--note', 'x']]) {
      expect(await command(['drop', ...words]), words[0]).toEqual({ code: 1, out: '', err: 'drop is not a Yuriful folder.\n' })
    }
    expect(stored()).toHaveLength(1)
  })

  it('prints the usage for help and for drop alone', async () => {
    vi.stubEnv('YURIFUL_VAULT', project)
    for (const argv of [
      ['--help'], ['-h'], ['drop'], ['drop', '--help'], ['drop', '-h'], [project, 'drop', '-h'], [project, '--help'], [project, 'boards', '--help'], ['drop', 'boards', '-h'],
      ['drop', 'Studio', '--note', 'x', '--help'], ['drop', 'Studio', '--image', 'a.png', '-h'], [project, 'find', '--title', '-h'],
    ]) expect(await command(argv)).toEqual({ code: 0, out: USAGE, err: '' })
    for (const word of ['drop <board>', '--image', '--video', '--note-file', 'YURIFUL_VAULT']) expect(USAGE).toContain(word)
  })
})

describe('drop: the launcher, from another project', () => {
  const launch = (args: string[], cwd: string, env: NodeJS.ProcessEnv) => new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    // Without what npm set when it started these tests. Windows does not mind the case of a name.
    const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(npm_lifecycle_event|init_cwd)$/i.test(name)))
    const child = spawn(process.execPath, [YURIFUL_MJS, ...args], { cwd, env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.once('error', reject)
    child.once('close', (code) => resolve({ code, out, err }))
  })

  it('finds files from the folder it is run in, started by node or through npm', async () => {
    const { s, stored } = await open()
    const direct = await launch(['drop', 'Studio', '--image', 'a.png', '--title', 'Direct'], project, { YURIFUL_VAULT: s.dir })
    expect(direct).toMatchObject({ code: 0, err: '' })
    // npm runs the script in the checkout and gives the caller's folder in INIT_CWD.
    const npm = await launch([s.dir, 'drop', 'Studio', '--image', 'b.png'], path.dirname(path.dirname(YURIFUL_MJS)), { npm_lifecycle_event: 'yuriful', INIT_CWD: project })
    expect(npm).toMatchObject({ code: 0, err: '' })
    // Another script that starts the command has already chosen its folder.
    const other = await launch([s.dir, 'drop', 'Studio', '--image', 'c.png'], project, { npm_lifecycle_event: 'postbuild', INIT_CWD: s.dir })
    expect(other).toMatchObject({ code: 0, err: '' })
    expect(stored().map(shapes)).toHaveLength(3)
  }, 60_000)

  it('resolves nested and parent-relative images and note-file from a foreign cwd containing spaces', async () => {
    const { s, stored } = await open()
    const parent = tempDir('yuriful-foreign-parent-')
    extraDirs.push(parent)
    const repoDir = path.join(parent, 'foreign repo')
    const siblingDir = path.join(parent, 'sibling')
    fs.mkdirSync(path.join(repoDir, 'shots'), { recursive: true })
    fs.mkdirSync(path.join(repoDir, 'notes'), { recursive: true })
    fs.mkdirSync(siblingDir, { recursive: true })
    fs.writeFileSync(path.join(repoDir, 'shots', 'after.png'), makePng(74, 48))
    fs.writeFileSync(path.join(siblingDir, 'pic.png'), makePng(62, 36))
    const noteBody = '- Relative path works\n- Sibling image kept\n'
    fs.writeFileSync(path.join(repoDir, 'notes', 'finding.md'), noteBody, 'utf8')

    const res = await launch(
      [
        'drop', 'Studio',
        '--frame', 'Sleeves',
        '--image', './shots/after.png', '../sibling/pic.png',
        '--title', 'Foreign drop',
        '--note-file', './notes/finding.md',
        '--agent', 'RepoBot',
        '--model', 'Neon',
        '--run', 'foreign-run-1',
        '--reason', 'Check relative paths across spaces',
      ],
      repoDir,
      { YURIFUL_VAULT: s.dir },
    )
    expect(res).toMatchObject({ code: 0, err: '' })
    const [proposal, ...rest] = stored()
    expect(rest).toEqual([])
    expect(proposal).toMatchObject({
      author: { name: 'RepoBot' },
      model: 'Neon',
      run: 'foreign-run-1',
      reason: 'Check relative paths across spaces',
      items: [
        { n: 1, kind: 'add-text', words: `## Foreign drop\n\n${noteBody}`, place: { in: 'f-sleeves' } },
        { n: 2, kind: 'add-image', sourceWidth: 74, sourceHeight: 48, place: { in: 'f-sleeves' } },
        { n: 3, kind: 'add-image', sourceWidth: 62, sourceHeight: 36, place: { in: 'f-sleeves' } },
      ],
    })
  }, 60_000)
})
