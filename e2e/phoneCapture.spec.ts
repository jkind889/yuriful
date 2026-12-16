import { expect, test } from './fixtures.ts'

// Keep this off the real network. Exercise the actual textarea (maxlength
// silently truncates pasted text), draft restoration and save acknowledgement.
test('a long phone paste stays whole through a photo and a refused save', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  try {
    const received: string[] = []
    await page.route('https://capture.test/**', route => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (['/', '/phone.css', '/phone.js'].includes(path)) {
        return route.fulfill({ path: 'server/phone' + (path === '/' ? '/index.html' : path) })
      }
      if (path !== '/capture') return route.abort()
      if (req.headers()['content-type'] === 'application/octet-stream') {
        return route.fulfill({ body: 'Saved to Inbox.' })
      }
      received.push(req.postData() ?? '')
      return received.length === 1
        ? route.fulfill({ status: 503, contentType: 'text/plain', body: 'Open your folder.' })
        : route.fulfill({ body: 'Saved to Inbox.' })
    })
    await page.goto('https://capture.test/')
    const draft = page.getByRole('textbox')
    const save = page.getByRole('button', { name: 'Save to Inbox' })
    const message = page.getByRole('status')
    const text = 'a'.repeat(50_000) + 'last line'
    await draft.focus()
    await page.keyboard.insertText(text)
    expect((await draft.inputValue()).endsWith('last line')).toBe(true)
    await save.click()
    await expect(message).toContainText('50,000')
    expect(received).toEqual([])
    await page.locator('input[type=file]').setInputFiles({
      name: 'reference.png', mimeType: 'image/png', buffer: await page.screenshot(),
    })
    await save.click()
    await expect(message).toHaveText('Saved to Inbox.')
    expect((await draft.inputValue()).length).toBe(text.length)
    await draft.fill('last line')
    await save.click()
    await expect(message).toHaveText('Open your folder.')
    await expect(draft).toHaveValue('last line')
    await save.click()
    await expect(draft).toHaveValue('')
    expect(received).toEqual(['last line', 'last line'])
  } finally {
    await page.close()
  }
})
