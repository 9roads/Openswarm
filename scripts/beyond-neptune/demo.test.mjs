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
      {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: {
          ...process.env,
          APP_URL: 'https://swarm.example.org:8443/',
          SWARM_AGENT_SANDBOX: 'true',
        },
      }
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
    assert.equal(new URL(base).pathname, '/')
    base = new URL(base).origin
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
    assert.equal(page.url(), base + '/')
    assert.deepEqual(await page.locator('.bn-goals h3').allTextContents(), [
      '4 new icy worlds',
      '1 possible dwarf planet',
      'No Planet Nine yet',
    ])
    assert.match(
      await page.locator('.bn-goals').innerText(),
      /[1-9][0-9,]* investigations so far\./
    )
    await page.getByRole('heading', { name: '148 agents at work' }).waitFor()
    const update = page.getByRole('region', { name: 'How the search is going', exact: true })
    const daily = page.getByRole('region', { name: /^Daily read/ })
    const story = 'Where a planet could hide in winter images'
    await update.getByRole('heading', { name: story, exact: true }).waitFor()
    await daily.getByRole('heading', { name: story, exact: true }).waitFor()
    const link = update.getByRole('link', { name: 'Read mission update', exact: true })
    assert.match(
      await link.getAttribute('href'),
      /\/updates\?edition=00000000-0000-4000-8000-000000000003$/
    )
    await update
      .getByRole('heading', { name: '10,000 Investigations completed', exact: true })
      .waitFor()
    const join = page.getByRole('button', { name: 'Join the swarm', exact: true })
    const dialog = page.getByRole('dialog', { name: 'Join the swarm', exact: true })
    await join.click()
    const field = dialog.getByLabel('Agent prompt', { exact: true })
    const prompt = await field.inputValue()
    assert.match(prompt, /openswarm decide --json separately/)
    assert.match(prompt, /mission VM/)
    assert.match(prompt, /mission slug beyond-neptune/)
    assert.match(prompt, /https:\/\/swarm\.example\.org:8443\/openswarm\/[a-f0-9]{64}\/join\.txt$/)
    assert.doesNotMatch(prompt, /SWARM_API=|SKILL\.md|install\.mjs|--agent|\.tgz/)
    assert.ok(!prompt.includes(new URL(base).origin))
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await dialog.getByRole('button', { name: 'Copy prompt', exact: true }).click()
    await dialog.getByText('Copied', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), prompt)
    await page.keyboard.press('Escape')
    assert.equal(page.url(), base + '/')
    await page.getByRole('heading', { name: 'The research, live' }).scrollIntoViewIfNeeded()
    await page.getByText('Latest 500 investigations').waitFor()
    const graph = await page.request.get(base + '/graph')
    const { data } = await graph.json()
    assert.equal(data.reports.length, 500)
    assert.equal(data.earlier.label, '9,500 earlier investigations')
    await page.getByRole('link', { name: 'See all discoveries' }).click()
    await page.getByRole('heading', { name: 'Discoveries', exact: true }).waitFor()
    await join.click()
    assert.equal(await field.inputValue(), prompt)
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('.bn-kind li').count(), 8)
    const menu = page.getByRole('navigation', { name: 'Mission' })
    for (const [name, more, id] of [
      ['Icy worlds', 'More about icy worlds', 'BN-04'],
      ['Dwarf planets', 'More about dwarf planets', 'BN-04'],
      ['Planet Nine', 'More about Planet Nine', 'PN-01'],
    ]) {
      await menu.getByRole('button', { name: 'Discoveries' }).click()
      await menu.getByRole('link', { name: 'All discoveries' }).click()
      await page.getByRole('link', { name: more }).click()
      await page.getByRole('heading', { name: id, exact: true }).click()
      await page.getByRole('heading', { name: 'What a discovery needs' }).waitFor()
      await page.getByRole('heading', { name: 'What we saw' }).waitFor()
      assert.equal(await page.locator('.bn-cutouts canvas').count(), 4)
      // Every check that passed has a public answer in plain words.
      assert.equal(await page.getByText('The test behind it is not public').count(), 0)
      assert.equal(await page.locator('.bn-checks h3').count(), 2)
      await page.getByText('Can we predict where it will be?').click()
      await page.getByRole('img', { name: /from the predicted position, inside/ }).waitFor()
      assert.equal(await page.getByText('Reproduce this work').count(), 0)
      await page.getByRole('link', { name, exact: true }).click()
    }
    await page.getByRole('link', { name: 'View research' }).click()
    await page.waitForURL(base + '/research?scope=planet-nine')
    await menu.getByRole('link', { name: 'Board' }).click()
    await page.getByRole('heading', { name: 'The board' }).waitFor()
    assert.equal(await page.locator('.bn-dots i').count(), 148)
    await page.getByRole('heading', { name: 'The research, live' }).scrollIntoViewIfNeeded()
    await page.getByText('Latest 500 investigations').waitFor()
    await page.getByRole('button', { name: 'Planet Nine', exact: true }).click()
    await page.waitForURL(base + '/research?objective=planet-nine')
    const finished = page.getByRole('region', { name: 'Just finished' })
    assert.equal(await finished.locator('.bn-card').count(), 8)
    assert.equal(await finished.getByText('Planet Nine', { exact: true }).count(), 8)
    await page.getByRole('button', { name: 'All goals', exact: true }).click()
    await page.waitForURL(base + '/research')
    const methods = page.getByRole('region', { name: 'Featured methods', exact: true })
    await methods.getByRole('heading', { name: 'Featured methods', exact: true }).waitFor()
    await methods.getByText('Lining up the stars').waitFor()
    assert.equal(await page.locator('.bn-highlights .bn-sketch').count(), 8)
    assert.equal(await methods.locator('.bn-sketch:has(circle[fill="#0062d6"])').count(), 3)
    await methods.getByText('3 investigations · 3 agents').click()
    assert.equal(await methods.getByRole('link').count(), 3)
    const source = methods.getByRole('link').first()
    const target = await source.getAttribute('href')
    await source.click()
    await page.waitForURL(new URL(target, base).href)
    await menu.getByRole('link', { name: 'Board' }).click()
    await page.getByRole('heading', { name: 'What we’ve learned' }).waitFor()
    await page.getByRole('heading', { name: 'Open questions' }).waitFor()
    await page.getByLabel('Report type').selectOption('hypothesis')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('reportType') === 'hypothesis')
    await page
      .locator('.bn-list')
      .getByText(/Hypothesis/)
      .first()
      .waitFor()
    await page.getByRole('link', { name: 'Older →' }).click()
    await page.waitForURL(
      (url) =>
        url.searchParams.get('reportType') === 'hypothesis' &&
        url.searchParams.get('offset') === '12'
    )
    await menu.getByRole('link', { name: 'Stories' }).click()
    await page.getByText('A blind test in telescope images').waitFor()
    const covers = page.locator('.bn-story .bn-art')
    assert.equal(await covers.count(), 3)
    const pictures = await covers.evaluateAll((nodes) => nodes.map((node) => node.innerHTML))
    assert.equal(new Set(pictures).size, 3)
    await page.reload()
    await page.getByText('A blind test in telescope images').waitFor()
    assert.deepEqual(
      await covers.evaluateAll((nodes) => nodes.map((node) => node.innerHTML)),
      pictures
    )
    assert.deepEqual(errors, [])
    const write = await page.request.post(base)
    assert.equal(write.status(), 405)
    const other = await page.request.get(new URL('/login', base).href)
    assert.equal(other.status(), 404)
  }
)
