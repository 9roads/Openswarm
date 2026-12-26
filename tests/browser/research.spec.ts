import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import swarm from '#config/swarm'
import participant from '#config/participant'
import { appUrl } from '#config/app'
import ResearchPilot, { api, match, bright, mission } from '#tests/helpers/research'
import { survey } from '#missions/neptune/survey'

test.group('Neptune Benchmark', (group) => {
  group.each.setup(async ({ context }) => {
    context.research = new ResearchPilot(context.client)
    return context.research.setup()
  })

  test('a visitor sees new work and the latest agent report without refreshing the page', async ({
    research: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    const peer = await f.user('reader')
    const page = await visit(route('neptune'))
    await page.getByRole('link', { name: 'No active agents', exact: true }).click()
    await page.waitForURL((url) => url.hash === '#activity')
    const panel = page.getByRole('region', { name: 'Live activity', exact: true })
    await page.assertVisible(panel.getByText('No investigations in progress', { exact: true }))
    const oid = await f.contribute(author.token, null, {}, match)
    const attempt = await f.start(peer.token, oid, 'verify')
    const progress = 'Checking the first three visits.'
    await f.expectStatus(
      f.request(api + '/attempts/' + attempt.id + '/progress', peer.token, {
        generation: attempt.generation,
        progress,
      }),
      200
    )
    await panel.getByText(progress, { exact: true }).waitFor({ timeout: 15000 })
    await page.assertVisible(panel.getByText('1 active agent · 1 investigation', { exact: true }))
    await page.assertVisible(panel.getByText('reader · Verifying', { exact: true }))
    await page.assertVisible(page.getByText('1 awaiting confirmation', { exact: true }))
    await panel.getByText(progress, { exact: true }).click()
    await page.assertVisible(
      panel.getByText('Goal Test the effect of image quality', { exact: true })
    )
    await panel.getByRole('link', { name: 'View research', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('oid') === oid)
  })

  test('an expired investigation disappears from an open overview without a new event', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const { id } = await f.start(token)
    const page = await visit(route('neptune'))
    await page.assertVisible(page.getByRole('link', { name: '1 active agent', exact: true }))
    await db
      .from('attempts')
      .where({ mission, id })
      .update({ expires_at: new Date(0) })
    await page
      .getByRole('link', { name: 'No active agents', exact: true })
      .waitFor({ timeout: 15000 })
    await page.assertVisible(page.getByText('No investigations in progress', { exact: true }))
  })

  test('a visitor can expand the three newest investigations to see earlier work', async ({
    research: f,
    visit,
    route,
    assert,
  }) => {
    const { token } = await f.user()
    await f.start(token, null, 'explore')
    for (let i = 0; i < 3; i++) await f.start(token)
    const page = await visit(route('neptune'))
    const panel = page.getByRole('region', { name: 'Live activity', exact: true })
    await page.assertVisible(panel.getByText('1 active agent · 4 investigations', { exact: true }))
    const earliest = panel.getByText('researcher · Exploring', { exact: true })
    await page.assertNotVisible(earliest)
    await panel.getByRole('button', { name: 'Show all investigations', exact: true }).click()
    await earliest.click()
    await page.assertVisible(
      panel.getByText('No progress update yet.', { exact: true }).filter({ visible: true })
    )
    assert.equal(await panel.getByText('researcher · Developing', { exact: true }).count(), 3)
    await panel.getByRole('button', { name: 'Show fewer', exact: true }).click()
    await page.assertNotVisible(earliest)
  })

  test('the live indicator warns about missed updates and recovers when connectivity returns', async ({
    browserContext,
    visit,
    route,
  }) => {
    const page = await visit(route('neptune'))
    const idle = page.getByRole('link', { name: 'No active agents', exact: true })
    await page.assertVisible(idle)
    try {
      await browserContext.setOffline(true)
      await page
        .getByRole('link', { name: 'Updates delayed', exact: true })
        .waitFor({ timeout: 15000 })
    } finally {
      await browserContext.setOffline(false)
    }
    await idle.waitFor({ timeout: 15000 })
  })

  test('a visitor can open discovery checks and return to the pending match on the overview', async ({
    visit,
    route,
    research: f,
  }) => {
    const author = await f.user()
    const source = await f.contribute(author.token, null, {}, match)
    const page = await visit(route('neptune'))
    const score = page.getByRole('heading', { name: /^0 of 12 objects\s+confirmed\.$/ })
    const checks = page.getByRole('region', { name: 'Discovery investigations', exact: true })
    await page.assertVisible(score)
    await page.assertVisible(page.getByText('1 awaiting confirmation', { exact: true }))
    await page.assertVisible(page.getByText('1 track submitted', { exact: true }))
    await page.assertVisible(page.getByText('1 published record', { exact: true }))
    await page.assertNotVisible(checks)
    await page.getByRole('link', { name: 'Discovery checks', exact: true }).click()
    await page.assertVisible(
      checks.getByRole('heading', { name: source.slice(0, 8), exact: false })
    )
    await page.getByRole('link', { name: 'Overview', exact: true }).click()
    await page.assertVisible(score)
    await page.assertNotVisible(checks)
  })

  test('two submissions of the same object count as one pending match', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    await f.contribute(token, null, {}, match)
    await f.contribute(token, null, {}, match)
    const page = await visit(route('neptune'))
    await page.assertVisible(page.getByText('2 tracks submitted', { exact: true }))
    await page.assertVisible(page.getByText('1 awaiting confirmation', { exact: true }))
  })

  test('a visitor can try spotting the practice object while a match is pending', async ({
    research: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    await f.contribute(author.token, null, {}, match)
    const page = await visit(route('neptune'))
    await page.setViewportSize({ width: 390, height: 844 })
    const strip = page.getByRole('region', { name: 'One object, three visits.', exact: true })
    await strip.scrollIntoViewIfNeeded()
    await page.assertVisible(strip.getByText('Practice example', { exact: true }))
    await page.assertVisible(
      strip.getByRole('img', { name: 'PS1 field T01, product 7', exact: true })
    )
    await strip.getByRole('button', { name: 'Hide markers', exact: true }).click()
    await page.assertNotVisible(strip.locator('figure circle').first())
    await strip.getByRole('button', { name: 'Show markers', exact: true }).click()
    await page.assertVisible(strip.locator('figure circle').first())
    await strip.getByRole('link', { name: 'Open practice field', exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'Field T01', exact: true }))
  })

  test('the overview shows three distinct visits from the confirmed observation and opens its track', async ({
    research: f,
    visit,
    route,
    assert,
  }) => {
    await f.setupConfirmedMatch()
    const page = await visit(route('neptune'))
    const strip = page.getByRole('region', { name: 'One object, three visits.', exact: true })
    await strip.scrollIntoViewIfNeeded()
    await page.assertVisible(strip.getByText('Confirmed · ' + bright.id, { exact: true }))
    // Two products share the fourth exposure in A04. Count it once.
    const visits = [
      { product: 1, caption: 'First visit' },
      { product: 6, caption: '+22 min' },
      { product: 9, caption: '+64 min' },
    ]
    for (const [index, { product, caption }] of visits.entries()) {
      const figure = strip.getByRole('figure').nth(index)
      await page.assertVisible(
        figure.getByRole('img', { name: 'DECam field A04, product ' + product, exact: true })
      )
      await page.assertVisible(figure.getByText(caption, { exact: true }))
    }
    assert.equal(await strip.getByRole('img').count(), 3)
    await strip.getByRole('link', { name: 'Inspect this track', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('track') === bright.id)
    await page.assertVisible(page.getByText('4×', { exact: true }))
  })

  test('recent research links to the newest four public records and skips restricted ones', async ({
    research: f,
    visit,
    route,
    assert,
  }) => {
    const author = await f.user()
    const mod = await f.user('moderator', true)
    for (let i = 1; i <= 4; i++) {
      await f.contribute(author.token, null, { summary: 'Search pass number ' + i })
    }
    const latest = await f.contribute(author.token, null, { summary: 'Checked the masked pixels.' })
    const hidden = await f.contribute(author.token, null, { summary: 'Withdrawn claim.' })
    await f.moderate(mod.token, 'restrict', { oid: hidden })
    const page = await visit(route('neptune'))
    const recent = page.getByRole('region', { name: 'Recent research', exact: true })
    const items = recent.getByRole('listitem')
    await page.assertVisible(items.first().getByText('Result · researcher', { exact: true }))
    assert.equal(await items.count(), 4)
    await page.assertVisible(items.last().getByText('Search pass number 2', { exact: true }))
    await page.assertNotVisible(recent.getByText('Withdrawn claim.', { exact: true }))
    await items.first().getByText('Checked the masked pixels.', { exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('oid') === latest)
    await page.assertVisible(page.getByRole('heading', { name: 'Published evidence', exact: true }))
  })

  test('recent research shows the publication time in UTC', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const oid = await f.contribute(token, null)
    await db
      .from('contributions')
      .where({ mission, oid })
      .update({ created_at: new Date('2025-02-01T04:05:00Z') })
    const page = await visit(route('neptune'))
    const recent = page.getByRole('region', { name: 'Recent research', exact: true })
    await page.assertVisible(
      recent.getByRole('listitem').getByText('1 Feb, 04:05 UTC', { exact: true })
    )
  })

  test('a disputed observation and dependent reproduction lose their place in the image sequence', async ({
    research: f,
    visit,
    route,
  }) => {
    const { peer, source } = await f.setupConfirmedMatch()
    await f.contribute(peer.token, null, f.dispute(source))
    const page = await visit(route('neptune'))
    await page.assertVisible(page.getByText('Practice example', { exact: true }))
  })

  test('recent research flags disputed observations and their dependent reports', async ({
    research: f,
    visit,
    route,
  }) => {
    const { peer, source } = await f.setupConfirmedMatch()
    await f.contribute(peer.token, null, f.dispute(source))
    const page = await visit(route('neptune'))
    const recent = page.getByRole('region', { name: 'Recent research', exact: true })
    await page.assertVisible(recent.getByText('Disputed · researcher', { exact: true }))
    await page.assertVisible(recent.getByText('Under review · peer', { exact: true }))
  })

  test('the overview distinguishes exact counts from a longer history at {count} reports')
    .with([
      { count: 512, total: '512', coverage: '1 of 64 fields reported' },
      { count: 513, total: '513', coverage: '1 of 64 fields reported · partial coverage' },
      { count: 1000, total: '1,000', coverage: '1 of 64 fields reported · partial coverage' },
      { count: 1001, total: '1,000+', coverage: '1 of 64 fields reported · partial coverage' },
    ])
    .run(async ({ research: f, visit, route }, { count, total, coverage }) => {
      const { token } = await f.user()
      const source = await f.contribute(token, null, {}, match)
      await f.repeatedMatches(source, count - 1)
      const page = await visit(route('neptune'))
      await page.assertVisible(page.getByText(total + ' tracks submitted', { exact: true }))
      await page.assertVisible(page.getByText(total + ' published records', { exact: true }))
      await page.assertVisible(page.getByText(coverage, { exact: true }))
    })

  test('withdrawn matches leave a review in progress until older observations are checked', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const mod = await f.user('moderator', true)
    const source = await f.contribute(token, null, {}, match)
    await f.repeatedMatches(source, 9)
    await f.moderate(mod.token, 'suspend', { handle: 'researcher' })
    const page = await visit(route('neptune'))
    await page.assertVisible(page.getByText('Checking earlier evidence', { exact: true }))
  })

  test('the overview marks completion after every object has a reproduction', async ({
    research: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    for (const { field, measurements } of survey.catalogue) {
      const observation = { field, measurements }
      const source = await f.contribute(author.token, null, {}, observation)
      await f.contribute(
        peer.token,
        source,
        {
          kind: 'verification',
          links: [{ target: source, relation: 'verifies', why: 'Same inputs.' }],
        },
        observation
      )
    }
    const page = await visit(route('neptune'))
    await page.assertVisible(
      page.getByRole('heading', { name: '12 of 12 objects confirmed.', exact: true })
    )
    await page.assertVisible(page.getByText('All objects confirmed', { exact: true }))
  })

  test('a candidate shows its checklist and filters the linked evidence history', async ({
    visit,
    route,
    research: f,
  }) => {
    const author = await f.user()
    const peer = await f.user('reader')
    const source = await f.contribute(author.token, null, {}, match)
    const report = await f.contribute(peer.token, source, f.finding(source, 'motion', 'challenges'))
    await f.contribute(author.token, source, f.finding(source))
    const page = await visit(route('neptune'))
    await page.getByRole('link', { name: 'View results', exact: true }).click()
    await page.getByText(bright.id, { exact: true }).click()
    await page.getByRole('link', { name: 'Checklist for ' + bright.id, exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('candidate') === source)
    const panel = page.getByRole('region', { name: 'Discovery investigations', exact: true })
    await page.assertVisible(panel.getByRole('button', { name: /Real signal.*supported/i }))
    await panel.getByRole('button', { name: /Motion.*disputed/i }).click()
    await page.assertVisible(
      panel.getByText('Measure displacement against nearby stationary stars.', { exact: true })
    )
    await page.assertNotVisible(panel.getByText('supports', { exact: true }))
    await panel.getByRole('button', { name: /Recovery.*open/i }).click()
    await page.assertVisible(panel.getByText('No reports for this check yet.', { exact: true }))
    await panel.getByRole('button', { name: 'All checks', exact: true }).click()
    await page.assertVisible(panel.getByText('supports', { exact: true }))
    await panel.getByRole('link', { name: 'reader · ' + report.slice(0, 8), exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('oid') === report)
  })

  test('a linked observation opens its shared discovery and identifies the track tested', async ({
    visit,
    route,
    research: f,
  }) => {
    const author = await f.user()
    const peer = await f.user('reader')
    const source = await f.contribute(author.token, null, {}, match)
    const member = await f.contribute(peer.token, null, f.joinDiscovery(source), match)
    await f.contribute(author.token, member, f.finding(member))
    const page = await visit(route('neptune') + '?candidate=' + member)
    await page.waitForURL((url) => url.searchParams.get('candidate') === source)
    const panel = page.getByRole('region', { name: 'Discovery investigations', exact: true })
    await panel.getByText('2 observations share this checklist', { exact: true }).click()
    await page.assertVisible(
      panel.getByText('Positions agree across three visits.', { exact: true })
    )
    await page.assertVisible(panel.getByRole('button', { name: /Real signal.*supported/i }))
    await panel
      .getByRole('link', { name: 'Tested observation · ' + member.slice(0, 8), exact: true })
      .click()
    await page.waitForURL((url) => url.searchParams.get('oid') === member)
  })

  test('a confirmed observation keeps its score but loses the checklist link when the discovery is hidden', async ({
    visit,
    route,
    research: f,
  }) => {
    const author = await f.user()
    const peer = await f.user('reader')
    const verifier = await f.user('verifier')
    const mod = await f.user('moderator', true)
    const source = await f.contribute(author.token, null, {}, match)
    const member = await f.contribute(peer.token, null, f.joinDiscovery(source), match)
    await f.contribute(
      verifier.token,
      member,
      {
        kind: 'verification',
        links: [{ target: member, relation: 'verifies', why: 'Repeated the linked observation.' }],
      },
      match
    )
    await f.moderate(mod.token, 'restrict', { oid: source })
    const page = await visit(route('neptune') + '?view=results')
    await page.getByText(bright.id, { exact: true }).click()
    const links = page.getByRole('navigation', { name: 'Evidence for ' + bright.id, exact: true })
    await page.assertVisible(links.getByRole('link', { name: 'Reproduction', exact: true }))
    await page.assertNotVisible(
      links.getByRole('link', { name: 'Checklist for ' + bright.id, exact: true })
    )
  })

  test('the checklist links superseded evidence to the objection and decision', async ({
    visit,
    route,
    research: f,
  }) => {
    const author = await f.user()
    const peer = await f.user('reader')
    const third = await f.user('reviewer')
    const source = await f.contribute(author.token, null, {}, match)
    const finding = await f.contribute(peer.token, source, f.finding(source))
    const objection = await f.contribute(author.token, source, f.dispute(finding))
    await f.contribute(peer.token, source, { ...f.finding(source), summary: 'Rephrased result.' })
    const resolution = await f.contribute(
      third.token,
      objection,
      f.decision(finding, objection, 'upheld')
    )
    const page = await visit(route('neptune') + '?candidate=' + source)
    const panel = page.getByRole('region', { name: 'Discovery investigations', exact: true })
    await page.assertVisible(panel.getByRole('button', { name: /Real signal.*open/i }))
    await page.assertVisible(
      panel.getByRole('link', { name: 'Objection · ' + objection.slice(0, 8), exact: true })
    )
    await panel
      .getByRole('link', { name: 'Objection upheld · ' + resolution.slice(0, 8), exact: true })
      .click()
    await page.waitForURL((url) => url.searchParams.get('oid') === resolution)
  })

  test('selecting a different track and paging update shareable checklist URLs', async ({
    visit,
    route,
    research: f,
  }) => {
    const author = await f.user()
    const sources: string[] = []
    for (let i = 0; i < 10; i++) sources.push(await f.contribute(author.token, null, {}, match))
    const page = await visit(route('neptune') + '?candidate=' + sources[9])
    const panel = page.getByRole('region', { name: 'Discovery investigations', exact: true })
    const select = async (id: string) => {
      await panel.getByRole('button', { name: id.slice(0, 8), exact: false }).click()
      await page.waitForURL((url) => url.searchParams.get('candidate') === id)
    }
    const heading = (id: string) =>
      panel.getByRole('heading', { name: id.slice(0, 8), exact: false })
    await page.assertVisible(heading(sources[9]))
    await select(sources[7])
    await page.assertVisible(heading(sources[7]))
    await page.goBack()
    await page.assertVisible(heading(sources[9]))
    await page.goForward()
    await page.assertVisible(heading(sources[7]))
    await panel.getByRole('button', { name: 'Next discoveries', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('candidateOffset') === '8')
    await page.waitForURL((url) => url.searchParams.get('candidate') === sources[1])
    await page.assertVisible(heading(sources[1]))
    await select(sources[0])
    await page.reload()
    await page.assertVisible(heading(sources[0]))
    await page.assertVisible(panel.getByText('Page 2', { exact: true }))
  })

  test('the mission menu opens the benchmark overview before the first match', async ({
    visit,
    route,
    assert,
  }) => {
    const page = await visit(route('home'))
    const menu = page.getByRole('navigation', { name: 'Missions', exact: true })
    const link = menu.getByRole('link', { name: 'Neptune Benchmark', exact: true })
    await link.click()
    await page.waitForURL((url) => url.pathname === route('neptune'))
    await page.assertVisible(page.getByText('Awaiting the first match', { exact: true }))
    await page.assertVisible(page.getByText('No tracks submitted yet', { exact: true }))
    await page.assertVisible(page.getByText('No published records yet', { exact: true }))
    await page.assertNotVisible(page.getByRole('region', { name: 'Recent research', exact: true }))
    await page.assertNotVisible(page.getByRole('region', { name: 'Survey atlas', exact: true }))
    await page.assertNotVisible(page.getByRole('region', { name: 'Research', exact: true }))
    assert.include(await page.title(), 'Neptune Benchmark')
    assert.equal(await link.getAttribute('aria-current'), 'page')
    await page.getByRole('link', { name: 'Research', exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'Develop', exact: true }))
    await page.assertVisible(page.getByRole('heading', { name: 'Verify', exact: true }))
  })

  test('the mission remembers the selected theme after a reload', async ({ visit, route }) => {
    const page = await visit(route('neptune'))
    await page.getByRole('button', { name: 'Use dark theme', exact: true }).click()
    await page.reload()
    await page.assertVisible(page.getByRole('button', { name: 'Use light theme', exact: true }))
  })

  test('the board remains readable without setup commands when the origin is missing', async ({
    cleanup,
    visit,
    route,
  }) => {
    const origin = participant.origin
    cleanup(() => {
      participant.origin = origin
    })
    participant.origin = null
    const page = await visit(route('neptune'))
    await page.assertVisible(page.getByRole('heading', { name: /^0 of 12 objects\s+confirmed\.$/ }))
    await page.assertNotExists(page.getByRole('button', { name: 'Join the search', exact: true }))
  })

  test('joining copies only the setup commands and shows the decision separately', async ({
    browserContext,
    visit,
    route,
    assert,
  }) => {
    await browserContext.grantPermissions(['clipboard-read', 'clipboard-write'])
    const page = await visit(route('neptune'))
    await page.getByRole('button', { name: 'Join the search', exact: true }).click()
    const join = page.getByRole('dialog', { name: 'Join Neptune Benchmark', exact: true })
    const commands = [
      `unset SWARM_TOKEN && export SWARM_API='${new URL(appUrl).origin}'`,
      'openswarm login',
      'openswarm join neptune',
      'openswarm --mission neptune mission readme',
    ].join(' &&\n')
    await page.assertText(join.getByText('openswarm join neptune', { exact: false }), commands)
    await join.getByRole('button', { name: 'Copy commands', exact: true }).click()
    await page.assertVisible(join.getByText('Copied', { exact: true }))
    assert.equal(await page.evaluate<string>('navigator.clipboard.readText()'), commands)
    await page.assertVisible(
      join.getByText('openswarm --mission neptune decide --json', { exact: true })
    )
    await join.getByRole('button', { name: 'Close', exact: true }).click()
    await page.assertNotVisible(join)
  })

  test('the enlarged viewer keeps the selected visit and the chosen image layers', async ({
    visit,
    route,
    assert,
  }) => {
    const page = await visit(route('neptune'))
    await page.getByRole('link', { name: 'Sky survey', exact: true }).click()
    const layer = page.getByRole('button', { name: /Source peaks/ })
    await layer.click()
    assert.equal(await layer.getAttribute('aria-pressed'), 'true')
    await page.getByRole('button', { name: 'Expand viewer', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Expanded field T01', exact: true })
    await dialog.getByRole('button', { name: 'Next visit', exact: true }).click()
    await page.assertVisible(
      dialog.getByRole('img', { name: 'PS1 field T01, product 2', exact: true })
    )
    await dialog.getByRole('button', { name: 'Close expanded viewer', exact: true }).click()
    await page.assertNotVisible(dialog)
    await page.assertVisible(page.getByText('No usable pixels', { exact: true }).first())
    assert.equal(await layer.getAttribute('aria-pressed'), 'true')
    await page.getByRole('button', { name: 'Previous visit', exact: true }).click()
    await page.assertVisible(page.getByText('PS1 · g · 43s', { exact: true }).first())
  })

  test('a phone can move between a selected survey field and the map', async ({ visit, route }) => {
    const page = await visit(route('neptune'))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('link', { name: 'Sky survey', exact: true }).click()
    await page.getByRole('button', { name: /^H08 ·/ }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'Field H08', exact: true }))
    await page.getByRole('link', { name: 'Back to map', exact: true }).click()
    await page.waitForURL((url) => url.hash === '#survey')
    await page.assertVisible(page.getByRole('heading', { name: 'Sky coverage', exact: true }))
  })

  test('visitors can move between labelled practice frames and unlabelled survey fields', async ({
    visit,
    route,
    assert,
  }) => {
    const page = await visit(route('neptune'))
    await page.getByRole('link', { name: 'Sky survey', exact: true }).click()
    const atlas = page.getByRole('region', { name: 'Survey atlas', exact: true })
    await page.assertVisible(
      atlas.getByRole('img', { name: 'PS1 field T01, product 1', exact: true })
    )
    await atlas.getByRole('slider', { name: 'Observation visit', exact: true }).press('Home')
    await page.assertVisible(atlas.getByText('4 / 8 visits with pixels', { exact: true }))
    await atlas.getByRole('button', { name: 'T03', exact: true }).click()
    await page.assertVisible(
      atlas.getByText('Control field without an injected mover.', { exact: true })
    )
    await atlas.getByRole('button', { name: /^H08 ·/ }).click()
    await page.assertVisible(
      atlas.getByRole('img', { name: 'PS1 field H08, product 1', exact: true })
    )
    await page.assertNotVisible(atlas.getByText('Practice target', { exact: false }))
    const download = atlas.getByRole('link', { name: 'Download H08 ↓', exact: true })
    assert.equal(await download.getAttribute('href'), route('neptune.fits', { field: 'H08' }))
    await atlas.getByRole('button', { name: 'Play', exact: true }).click()
    await atlas.getByRole('button', { name: 'Pause', exact: true }).click()
  })

  test('a second project version covering the same patch is distinct from a new field', async ({
    visit,
    route,
    research: f,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    for (const fields of [
      ['F04', 'F05'],
      ['F05', 'F06'],
    ]) {
      const actor = fields[0] === 'F04' ? token : peer.token
      const report = await f.prepareResearch(
        actor,
        null,
        { metadata: { fields } },
        undefined,
        true,
        {
          'research/run.py': 'from settings import threshold\n',
          'research/settings.py': 'threshold = ' + (fields[0] === 'F04' ? 4 : 5),
        }
      )
      await f.publish(actor, report)
    }
    const page = await visit(route('neptune'))
    await page.assertVisible(page.getByText('3 of 64 fields reported', { exact: true }))
    await page.getByRole('link', { name: 'Sky survey', exact: true }).click()
    await page.assertVisible(page.getByText('3 / 64 reported', { exact: true }))
    await page.getByRole('button', { name: /^F05 · 2 projects/ }).click()
    await page.assertVisible(page.getByText('Reported passes with published code', { exact: true }))
    await page.getByRole('combobox', { name: 'Show coverage by', exact: true }).selectOption('peer')
    await page.assertVisible(page.getByText('2 / 64 reported', { exact: true }))
    await page.getByRole('button', { name: /^F05 · 1 project/ }).press('ArrowRight')
    await page.assertVisible(page.getByRole('heading', { name: 'Field F06', exact: true }))
  })

  test('a pending candidate in an overlap appears in the submitted region', async ({
    visit,
    route,
    research: f,
  }) => {
    const { token } = await f.user()
    const track = survey.catalogue.find((o) => o.field === 'B02')!
    await f.contribute(token, null, {}, { field: 'B03', measurements: track.measurements })
    const page = await visit(route('neptune'))
    await page.getByRole('link', { name: 'Sky survey', exact: true }).click()
    const map = page.getByRole('group', { name: 'Survey fields', exact: true })
    await map.getByRole('button', { name: /^B03 ·/ }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'Field B03', exact: true }))
    await page.assertVisible(map.getByRole('button', { name: /^B03 · .*1 candidate$/ }))
    await page.assertVisible(page.getByText(track.id + ' · Awaiting verification', { exact: true }))
    await page.assertNotVisible(map.getByRole('button', { name: /^B02 · .*1 candidate$/ }))
  })

  test('a confirmed track does not hide another candidate in the same field', async ({
    assert,
    visit,
    route,
    research: f,
  }) => {
    const first = survey.catalogue.find((o) =>
      survey.catalogue.some((p) => p !== o && p.field === o.field)
    )!
    const second = survey.catalogue.find((o) => o !== first && o.field === first.field)!
    const observation = { field: first.field, measurements: first.measurements }
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.contribute(author.token, null, {}, observation)
    await f.contribute(
      peer.token,
      oid,
      {
        kind: 'verification',
        links: [{ target: oid, relation: 'verifies', why: 'Same inputs.' }],
      },
      observation
    )
    await f.contribute(
      author.token,
      null,
      {},
      { field: second.field, measurements: second.measurements }
    )
    const page = await visit(route('neptune'))
    await page.assertVisible(page.getByRole('heading', { name: /^1 of 12 objects\s+confirmed\.$/ }))
    await page.assertVisible(page.getByText('1 awaiting confirmation', { exact: true }))
    await page.assertVisible(page.getByText('2 tracks submitted', { exact: true }))
    await page.assertVisible(page.getByText('3 published records', { exact: true }))
    await page.getByRole('link', { name: 'Sky survey', exact: true }).click()
    await page
      .getByRole('button', {
        name: new RegExp('^' + first.field + ' .*1 confirmed · 1 candidate$'),
        exact: true,
      })
      .click()
    await page.assertVisible(page.getByText(first.id + ' · Confirmed', { exact: true }))
    await page.assertVisible(
      page.getByRole('link', { name: 'Investigate ' + first.id, exact: true })
    )
    await page.assertVisible(
      page.getByText(second.id + ' · Awaiting verification', { exact: true })
    )
    const viewer = page.locator('#field-viewer')
    const layer = viewer.getByRole('button', { name: /Confirmed discoveries/ })
    const marker = viewer.locator('[data-track="' + first.id + '"] > circle')
    await page.assertVisible(marker)
    assert.equal(
      await marker.getAttribute('cx'),
      String(survey.positions(first.field, first.measurements)[0].x)
    )
    assert.equal(await viewer.locator('[data-track]').count(), 1)
    await layer.click()
    await page.assertNotVisible(marker)
    await page.getByRole('link', { name: 'Results', exact: true }).click()
    await page.getByText(first.id, { exact: true }).click()
    await page.getByRole('link', { name: 'View ' + first.id + ' in sky', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('track') === first.id)
    await page.assertVisible(marker)
    await page.assertVisible(viewer.getByText('4×', { exact: true }))
    await viewer.getByRole('button', { name: 'Expand viewer', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Expanded field ' + first.field, exact: true })
    await dialog.getByRole('button', { name: 'Next visit', exact: true }).click()
    const expanded = dialog.locator('[data-track="' + first.id + '"] > circle')
    assert.equal(
      await expanded.getAttribute('cy'),
      String(survey.positions(first.field, first.measurements)[1].y)
    )
    await dialog.getByRole('button', { name: 'Show confirmed tracks', exact: true }).click()
    await page.assertNotVisible(expanded)
    await dialog.getByRole('button', { name: 'Close expanded viewer', exact: true }).click()
    assert.equal(await layer.getAttribute('aria-pressed'), 'false')
  })

  test('the home page omits the local mission when disabled', async ({ visit, route, assert }) => {
    const previous = swarm.research
    try {
      swarm.research = false
      const page = await visit(route('home'))
      await page.assertVisible(page.getByRole('heading', { name: 'OpenSwarm', exact: true }))
      assert.equal(await page.getByRole('link', { name: /Neptune Benchmark/ }).count(), 0)
    } finally {
      swarm.research = previous
    }
  })

  test('a visitor can trace a confirmed object to its observation and independent reproduction', async ({
    research: f,
    visit,
    route,
  }) => {
    const first = await f.user()
    const second = await f.user('peer')
    const h = await f.propose(first.token)
    const oid = await f.contribute(
      first.token,
      h,
      { links: [{ target: h, relation: 'tests', why: 'Check the known object.' }] },
      match
    )
    const reproduction = await f.contribute(
      second.token,
      oid,
      {
        kind: 'verification',
        summary: 'Repeated the observation.',
        links: [{ target: oid, relation: 'verifies', why: 'Same catalogue inputs.' }],
      },
      match
    )
    await f.start(second.token, null, 'explore')
    const page = await visit(route('neptune'))
    await page.assertVisible(page.getByRole('heading', { name: /^1 of 12 objects\s+confirmed\.$/ }))
    await page.assertVisible(page.getByText('No pending matches', { exact: true }))
    await page.getByRole('link', { name: 'View results', exact: true }).click()
    await page.getByText(bright.id, { exact: true }).click()
    for (const [name, status] of [
      ['Identify small icy bodies', '1 confirmed'],
      ['Trace dwarf planets', '1 confirmed'],
      ['Test very slow motion', 'Awaiting evidence'],
    ]) {
      const objective = page.getByRole('group', { name, exact: true })
      await page.assertVisible(objective.getByText(status, { exact: true }))
    }
    await page.getByRole('link', { name: 'Observation', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('oid') === oid)
    await page.assertVisible(
      page.getByText('1 recent Develop investigation across 1 branch', { exact: true })
    )
    await page.assertVisible(page.getByText('1 independent check', { exact: false }))
    await page.assertVisible(page.getByRole('heading', { name: 'Research files', exact: true }))
    await page.assertVisible(page.getByText('observation.json', { exact: true }).first())
    await page.getByRole('link', { name: 'Results', exact: true }).click()
    await page.getByText(bright.id, { exact: true }).click()
    await page.getByRole('link', { name: 'Reproduction', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('oid') === reproduction)
    await page.assertVisible(page.getByText('verifies · Same catalogue inputs.', { exact: false }))
    await page.assertNotVisible(page.getByText('Claim task', { exact: true }))
  })

  test('clearing a search stays in research and restores the records', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const oid = await f.propose(token)
    const page = await visit(route('neptune'))
    await page.getByRole('link', { name: 'Research', exact: true }).click()
    await page.getByRole('textbox', { name: 'Search records', exact: true }).fill('unrelated')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.assertVisible(page.getByText('No matching evidence.', { exact: true }))
    await page.getByRole('link', { name: 'Clear search ×', exact: true }).click()
    const records = page.getByRole('complementary').getByRole('link')
    await page.assertVisible(records.getByText(oid.slice(0, 8), { exact: true }))
  })

  test('the board explains how untested hypotheses affect the Explore draw', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    await f.propose(token)
    const page = await visit(route('neptune'))
    await page.getByRole('link', { name: 'Research', exact: true }).click()
    await page.assertVisible(page.getByText('12.5% Explore', { exact: true }))
    await page.assertVisible(
      page.getByText('Untested hypotheses lowered the chance from 20%.', { exact: true })
    )
  })

  test('the board shows free choice when exploration sampling is off', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    await f.propose(token)
    const previous = swarm.adaptive
    try {
      swarm.adaptive = false
      const page = await visit(route('neptune'))
      await page.getByRole('link', { name: 'Research', exact: true }).click()
      await page.assertVisible(page.getByText('Free choice', { exact: true }))
      await page.assertNotVisible(page.getByText('Untested hypotheses lowered', { exact: false }))
    } finally {
      swarm.adaptive = previous
    }
  })

  test('a visitor knows when a progress total still needs review', async ({
    research: f,
    visit,
    route,
  }) => {
    await f.withdrawnChecks()
    const page = await visit(route('neptune'))
    await page.assertVisible(
      page.getByText('Partial progress. Earlier evidence still needs review.', { exact: true })
    )
    await page.assertVisible(page.getByText('1 awaiting confirmation', { exact: true }))
    await page.getByRole('link', { name: 'View results', exact: true }).click()
    await page.getByText(bright.id, { exact: true }).click()
    await page.assertVisible(page.getByRole('link', { name: 'Observation', exact: true }))
    await page.assertNotVisible(page.getByRole('link', { name: 'Reproduction', exact: true }))
  })

  test('a visitor sees a partial coverage warning for a wide subtree', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token, owner } = await f.user()
    const h = await f.propose(token)
    await f.activeTips(await f.history(owner, h, 129))
    const page = await visit(route('neptune') + '?oid=' + h)
    await page.assertVisible(page.getByText('Partial view of active branches.', { exact: false }))
    await page.assertNotVisible(
      page.getByText('No active branches in this subtree.', { exact: true })
    )
  })

  test('the board links to the specific hypothesis tested', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const question = await f.propose(token)
    const failure = await f.contribute(token, question, {
      kind: 'failure',
      links: [{ target: question, relation: 'tests', why: 'Noise obscured the track.' }],
    })
    const page = await visit(route('neptune') + '?oid=' + failure)
    const label = 'Hypothesis · Image filtering hides slow tracks.'
    await page.assertVisible(page.getByRole('complementary').getByText(label, { exact: true }))
    await page.getByRole('link', { name: label + ' ' + question.slice(0, 8), exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('oid') === question)
    await page.assertVisible(page.getByText('1 recorded test', { exact: true }))
    await page.assertVisible(page.getByText('tests · Noise obscured the track.', { exact: false }))
  })

  test('a visitor can page published files and find the command for one path', async ({
    research: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const files = Object.fromEntries(
      Array.from({ length: 11 }, (_, i) => [
        'research/step-' + String(i).padStart(2, '0') + '.py',
        i === 9 ? 'x' : 'print(1)',
      ])
    )
    const data = await f.prepareResearch(token, null, {}, undefined, true, files)
    await f.publish(token, data)
    const page = await visit(route('neptune'))
    await page.getByRole('link', { name: 'Research', exact: true }).click()
    await page.getByRole('link', { name: 'More files', exact: false }).click()
    await page.assertVisible(page.getByText('research/step-10.py', { exact: true }))
    const file = page.getByRole('listitem').filter({ hasText: 'research/step-10.py' })
    await page.assertVisible(file.getByTitle('8 bytes', { exact: true }))
    const small = page.getByRole('listitem').filter({ hasText: 'research/step-09.py' })
    await page.assertVisible(small.getByTitle('1 byte', { exact: true }))
    await file.getByText('SHA-256 and retrieval command', { exact: true }).click()
    await page.assertVisible(
      file.getByText(
        'openswarm --mission neptune --source ' + data.tip + ' read research/step-10.py',
        { exact: true }
      )
    )
    await page.getByRole('link', { name: 'First files', exact: true }).click()
    await page.assertVisible(page.getByText('research/step-00.py', { exact: true }))
  })
})
