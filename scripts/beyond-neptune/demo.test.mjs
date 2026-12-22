import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { chromium } from 'playwright'

// Exercise the standalone entrypoint without booting the PostgreSQL-backed Japa suite.
test(
  'the offline dashboard serves fictional research and only accepts reads',
  { timeout: 90000 },
  async (t) => {
    const server = spawn(
      process.execPath,
      ['--import=@poppinss/ts-exec', 'scripts/beyond-neptune/demo.mjs', '--port', '0'],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    )
    t.after(() => {
      server.kill()
    })
    let base
    const output = []
    for await (const line of createInterface({ input: server.stdout })) {
      output.push(line)
      if (line.startsWith('Beyond Neptune demo · ')) {
        base = line.split(' ').at(-1)
        break
      }
    }
    assert.ok(base, output.join('\n') || 'Demo exited before listening')
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    page.setDefaultTimeout(7500)
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(r.url())
    })
    await page.goto(new URL('/', base).href)
    await page.getByText('Demo · 10,000 fictional reports').waitFor()
    assert.equal(page.url(), base)
    assert.deepEqual(await page.locator('.bn-metric strong').allTextContents(), ['4', '1', '2'])
    assert.equal(await page.getByText('Join the search').count(), 0)
    await page.getByRole('heading', { name: 'Research board' }).scrollIntoViewIfNeeded()
    await page.getByText('Latest 500 investigations').waitFor()
    const graph = await page.request.get(base + '/graph')
    const { data } = await graph.json()
    assert.equal(data.reports.length, 500)
    assert.equal(data.earlier.label, '9,500 earlier investigations')
    await page.getByRole('link', { name: 'View evidence for Discover icy bodies' }).click()
    for (const [name, id] of [
      ['Icy bodies', 'BN-04'],
      ['Dwarf planets', 'BN-04'],
      ['Planet Nine', 'PN-01'],
    ]) {
      await page.getByRole('link', { name, exact: true }).click()
      await page.getByRole('heading', { name: id, exact: true }).click()
      await page.getByRole('heading', { name: 'Discovery progress' }).waitFor()
      assert.equal(await page.getByText('Reproduce this work').count(), 0)
      await page.getByRole('link', { name, exact: true }).click()
    }
    await page.getByRole('link', { name: 'View research' }).click()
    await page.waitForURL(base + '/research?scope=planet-nine')
    await page.getByRole('link', { name: 'Updates', exact: true }).click()
    await page.getByText('A blind test in telescope images').waitFor()
    await page.reload()
    await page.getByText('A blind test in telescope images').waitFor()
    assert.deepEqual(errors, [])
    const write = await page.request.post(base)
    assert.equal(write.status(), 405)
    const other = await page.request.get(new URL('/login', base).href)
    assert.equal(other.status(), 404)
  }
)
