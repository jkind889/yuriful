/**
 * Rules 28a to 28e (2c review round) in a real browser: a tab left open saves only into the folder
 * it opened. Yuriful is started on one folder, then, at the same address, on another, whose page is
 * opened in a second tab of the same browser; an edit in the first tab writes nothing in the second
 * folder and waits, as for a Yuriful that is not running, until Yuriful runs on its own folder again.
 */
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { APP_READY_MS, AUTOSAVE_QUIET_MS, sceneToPage } from './helpers.ts'
import { startFastVaultServer } from './fastVaultServer.ts'
import { claimVaultCache, getFreePort, headerSaveFull, headerSaveStatus, leaveNewBoardName, readVaultBoard, waitVaultSaved } from './vaultProcess.ts'

test.describe.configure({ mode: 'default' })

const REPO = path.resolve(import.meta.dirname, '..')

/** Rebind the same port to a fresh vault. The open tab must recognize the folder change. */
async function startYuriful(folder: string, port: number): Promise<{ stop: () => Promise<void> }> {
  if (process.env.YURIFUL_E2E_VAULT_MODE !== 'process') {
    const server = await startFastVaultServer(folder, test.info().project.use.baseURL!, port)
    return { stop: server.close }
  }
  const cache = claimVaultCache()
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, ['server/vault.mjs', folder, '--port', String(port)], { cwd: REPO, env: cache.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  void exited.then(() => cache.release())
  let out = ''
  let err = ''
  child.stderr.on('data', (c: Buffer) => (err += c.toString('utf8')))
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Yuriful did not start.\n${out}\n${err}`)), 60_000)
    child.stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8')
      if (out.includes(`http://127.0.0.1:${port}`)) {
        clearTimeout(timer)
        resolve()
      }
    })
    void exited.then(() => reject(new Error(`Yuriful stopped before it was ready.\n${out}\n${err}`)))
  })
  return {
    stop: async () => {
      if (child.exitCode !== null) return
      child.stdin.write('\x03') // a program's Ctrl+C (rule 5)
      await Promise.race([exited, new Promise((r) => setTimeout(r, 8_000))])
      if (child.exitCode === null) child.kill('SIGKILL')
      await exited
    },
  }
}

/** Every file under `folder`, with its bytes. */
function snapshot(folder: string): string {
  const out: string[] = []
  const visit = (dir: string, rel: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) visit(full, `${rel}${e.name}/`)
      else out.push(`${rel}${e.name}:${fs.readFileSync(full).toString('base64')}`)
    }
  }
  visit(folder, '')
  return out.join('\n')
}

async function addText(page: Page, x: number, y: number, text: string) {
  const at = await sceneToPage(page, { zoom: 1, panX: 0, panY: 0 })
  const p = at(x, y)
  await page.keyboard.press('t')
  await page.mouse.click(p.x, p.y)
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
}

test('rules 28a to 28e: a tab left open writes nothing into the folder Yuriful runs on now, and saves into its own when Yuriful is back on it', async ({ browser }) => {
  test.setTimeout(150_000)
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-e2e-folders-'))
  const morning = path.join(parent, 'Morning references')
  const afternoon = path.join(parent, 'Afternoon references')
  fs.mkdirSync(morning)
  fs.mkdirSync(afternoon)
  const port = await getFreePort()
  const url = `http://127.0.0.1:${port}`
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  let yuriful: { stop: () => Promise<void> } | null = null
  try {
    yuriful = await startYuriful(morning, port)
    const first = await context.newPage()
    const errors: string[] = []
    first.on('pageerror', (e) => errors.push(e.message))
    await first.goto(url)
    await expect(first.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    // As Sol did it: the first tab is left open on the new, empty board, with nothing typed yet.
    await expect(headerSaveStatus(first)).toContainText('Not saved yet')
    await leaveNewBoardName(first)

    // Yuriful stopped, then started on the other folder at the same address; its page opened in a second tab.
    await yuriful.stop()
    yuriful = await startYuriful(afternoon, port)
    const second = await context.newPage()
    await second.goto(url)
    await expect(second.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect(headerSaveStatus(second)).toContainText('Not saved yet')
    const afternoonBefore = snapshot(afternoon)

    // The edit in the first tab: nothing reaches the afternoon folder; the tab waits as for a Yuriful that is not running.
    await addText(first, 200, 340, 'Edit in the morning tab')
    await expect(headerSaveStatus(first)).toContainText('Can’t reach Yuriful', { timeout: 15_000 })
    await expect
      .poll(() => headerSaveFull(first))
      .toContain('Yuriful is running on Afternoon references now. This tab’s changes will save when it runs on Morning references again.')
    await expect(first.getByTestId('readonly-banner')).toHaveCount(0)
    await expect(first.getByLabel('Board title')).toBeEnabled() // still editable
    await first.waitForTimeout(AUTOSAVE_QUIET_MS + 4_500) // the first two tries by itself (2 s, then 4 s) are refused too
    await expect(headerSaveStatus(first)).toContainText('Can’t reach Yuriful')
    expect(snapshot(afternoon)).toBe(afternoonBefore)
    expect(fs.readdirSync(path.join(afternoon, 'boards'))).toEqual([])
    expect(fs.readdirSync(path.join(afternoon, 'assets'))).toEqual([])
    expect(fs.readdirSync(path.join(morning, 'boards'))).toEqual([])

    // Yuriful back on the first folder at the same address: the first tab saves by itself, with no reload.
    await first.evaluate(() => {
      ;(window as unknown as { samePage?: boolean }).samePage = true
    })
    await yuriful.stop()
    yuriful = await startYuriful(morning, port)
    await waitVaultSaved(first, 'Morning references', 45_000)
    expect(await first.evaluate(() => (window as unknown as { samePage?: boolean }).samePage)).toBe(true)
    expect(readVaultBoard(morning)!.parsed.board.objects.map((o) => (o as { text?: string }).text)).toEqual(['Edit in the morning tab'])
    expect(fs.readdirSync(path.join(afternoon, 'boards'))).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await context.close()
    await yuriful?.stop()
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
