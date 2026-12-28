import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import BeyondPilot, {
  api,
  openGoal,
  mission,
  track,
  distant,
  physical,
  survey,
  sample,
  sky,
  position,
  timing,
  dwarf,
  measurement,
  pattern,
  repeat,
} from '#tests/helpers/beyond'
import type { Finding } from '#missions/beyond-neptune/types/research'
import TestEditor, {
  headline,
  title,
  description,
  edition,
  fieldStory,
  skip,
} from '#tests/helpers/editor'
import beyond from '#missions/beyond-neptune/config'
import participant from '#config/participant'
import { appUrl } from '#config/app'

const channel = 'missions/beyondNeptune/progress'

test.group('Beyond Neptune', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    const cleanup = await context.beyond.setup()
    context.editor = new TestEditor(context.beyond)
    const restore = context.editor.setup()
    const previous = participant.enabled
    participant.enabled = true
    return () => {
      participant.enabled = previous
      restore()
      cleanup()
    }
  })

  test('the public mission stays readable when sandbox launches are paused', async ({
    visit,
    route,
    assert,
  }) => {
    participant.enabled = false
    const page = await visit(route('home'))
    await page.assertVisible(
      page.getByRole('heading', { name: 'The search for worlds beyond Neptune', exact: true })
    )
    assert.equal(await page.getByRole('button', { name: 'Join the swarm', exact: true }).count(), 0)
    await page.assertNotExists(page.getByRole('button', { name: 'Join the search', exact: true }))
  })

  test('the hero copies a complete Beyond Neptune agent prompt', async ({
    visit,
    route,
    assert,
    browserContext,
  }) => {
    await browserContext.grantPermissions(['clipboard-read', 'clipboard-write'])
    const page = await visit(route('home'))
    await page.setViewportSize({ width: 390, height: 800 })
    const join = page.getByRole('button', { name: 'Join the swarm', exact: true })
    await join.click()
    const dialog = page.getByRole('dialog', { name: 'Join the swarm', exact: true })
    await page.assertVisible(
      dialog.getByText('Paste this into your coding agent.', { exact: true })
    )
    await page.assertVisible(
      dialog.getByText(
        'Setup installs OpenSwarm and a skill. Research runs in a virtual machine on your computer with access to the public web. Local logs can contain file contents. Your agent keeps its usual permissions.',
        { exact: true }
      )
    )
    await page.assertNotExists(dialog.getByText('Join from the terminal', { exact: true }))
    await page.assertNotExists(dialog.getByText('matching device code', { exact: false }))
    const prompt = await dialog.getByLabel('Agent prompt', { exact: true }).inputValue()
    assert.include(prompt, 'Beyond Neptune')
    assert.notMatch(prompt, /swarm\.json|inputs\.json|observation\.json/)
    assert.include(prompt, 'mission slug beyond-neptune')
    assert.include(prompt, 'Keep approvals on and all research inside the mission VM.')
    assert.include(prompt, 'openswarm decide --json separately')
    assert.include(prompt, 'Read the board and consider the suggestion')
    assert.include(prompt, 'before choosing your own question, activity, scope and base')
    assert.include(prompt, 'Keep the same decision key')
    assert.include(
      prompt,
      'Download this setup file without redirects. Use a checksum tool to verify it against the URL folder name before following it. Stop on mismatch.'
    )
    assert.notMatch(prompt, /SWARM_API=|SKILL\.md|install\.mjs|manifest\.json/)
    const links = [...prompt.matchAll(/https?:\/\/\S+/g)]
    assert.lengthOf(links, 1)
    const file = new URL(links[0][0])
    assert.equal(file.origin, new URL(appUrl).origin)
    assert.match(file.pathname, /^\/openswarm\/[a-f0-9]{64}\/join\.txt$/)
    assert.equal(file.pathname, '/openswarm/' + participant.release + '/join.txt')
    assert.notInclude(prompt, '/agents')
    assert.notInclude(prompt, 'agent.json')
    assert.notInclude(prompt, 'oat_')
    await dialog.getByRole('button', { name: 'Copy prompt', exact: true }).click()
    await page.assertVisible(dialog.getByText('Copied', { exact: true }))
    assert.equal(await page.evaluate<string>('navigator.clipboard.readText()'), prompt)
    await page.keyboard.press('Escape')
    await page.assertNotVisible(dialog)
    await join.click()
    await page.assertVisible(dialog.getByRole('button', { name: 'Copy prompt', exact: true }))
  })

  test('the discoveries header uses the same verified prompt as the hero', async ({
    visit,
    route,
    assert,
  }) => {
    const page = await visit(route('home'))
    const join = page.getByRole('button', { name: 'Join the swarm', exact: true })
    const prompt = page.getByLabel('Agent prompt', { exact: true })
    await join.click()
    const expected = await prompt.inputValue()
    await page.keyboard.press('Escape')
    await page.getByRole('link', { name: 'See all discoveries', exact: true }).click()
    await page.getByRole('heading', { name: 'Discoveries', exact: true }).waitFor()
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Join the swarm', exact: true })
      .click()
    assert.equal(await prompt.inputValue(), expected)
  })

  test('the agent prompt remains selectable when copying is blocked', async ({
    visit,
    route,
    assert,
    browserContext,
  }) => {
    await browserContext.grantPermissions([])
    const page = await visit(route('home'))
    await page.getByRole('button', { name: 'Join the swarm', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Join the swarm', exact: true })
    await dialog.getByRole('button', { name: 'Copy prompt', exact: true }).click()
    await page.assertText(dialog.getByRole('status'), 'Copy the selected prompt manually.')
    const prompt = await dialog.getByLabel('Agent prompt', { exact: true }).inputValue()
    assert.equal(await page.evaluate<string>('window.getSelection().toString()'), prompt)
  })

  test('the empty mission explains the Planet Nine search on a phone', async ({
    visit,
    route,
    assert,
    editor,
  }) => {
    const page = await visit(route('home'))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 390, height: 800 })
    for (const name of ['No new icy worlds yet', 'No possible dwarf planets yet'])
      await page.assertVisible(page.getByRole('heading', { name, exact: true }))
    const nine = page.getByRole('article').filter({
      has: page.getByRole('heading', { name: 'No Planet Nine yet', exact: true }),
    })
    await page.assertTextContains(nine, '0 investigations so far.')
    await page.assertVisible(page.getByText('No agents at work', { exact: true }))
    await page.assertVisible(page.getByText('The search has not started yet.', { exact: true }))
    await page.assertVisible(page.getByText(/^Nothing new yet\./))
    await page.assertNotExists(page.getByRole('heading', { name: /^Daily read/ }))
    await nine.getByRole('link', { name: 'See how we look', exact: true }).click()
    await page.getByText('How would we spot Planet Nine?', { exact: true }).click()
    await page.assertVisible(page.getByText(/Even a large planet/))
    await page.assertNotExists(page.getByRole('link', { name: 'View research', exact: true }))
    await page.assertQueryString({ objective: 'planet-nine' })
    await page.assertVisible(page.getByRole('heading', { name: 'No Planet Nine yet', exact: true }))
    assert.isEmpty(editor.prompts)
  })

  test('mission navigation keeps the current section on direct visits and reloads', async ({
    visit,
    route,
    assert,
  }) => {
    const page = await visit(route('home'))
    await page.setViewportSize({ width: 320, height: 780 })
    const menu = page.getByRole('navigation', { name: 'Mission', exact: true })
    const current = menu.locator('[aria-current="page"]')
    await page.assertText(current, 'Overview')
    const discoveries = menu.getByRole('button', { name: 'Discoveries', exact: true })
    await discoveries.click()
    await page.assertPath(route('home'))
    await menu.getByRole('link', { name: 'All discoveries', exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'Discoveries', exact: true }))
    await page.assertPath(route('beyond.discoveries'))
    // The menu closes behind the visitor, and Escape closes it from the keyboard.
    await page.mouse.move(0, 700)
    await page.assertNotVisible(menu.getByRole('link', { name: 'Dwarf planets', exact: true }))
    await discoveries.press('Enter')
    await page.assertVisible(menu.getByRole('link', { name: 'Dwarf planets', exact: true }))
    await page.keyboard.press('Escape')
    await page.assertNotVisible(menu.getByRole('link', { name: 'Dwarf planets', exact: true }))
    // Pointing at it is enough with a mouse, and a click then keeps it open.
    await discoveries.hover()
    await discoveries.click()
    await menu.getByRole('link', { name: 'Dwarf planets', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('objective') === 'dwarf-planets')
    await page.reload()
    await page.assertVisible(
      page.getByRole('heading', { name: 'No possible dwarf planets yet', exact: true })
    )
    await page.assertPath(route('beyond.discoveries'))
    await page.getByText('How do we tell how big it is?', { exact: true }).click()
    await page.assertVisible(page.getByText(/Sometimes a world passes/))
    await page.assertElementsCount(menu.locator('button[aria-current="true"]'), 1)
    await menu.getByRole('link', { name: 'Board', exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'The board', exact: true }))
    await page.assertText(current, 'Board')
    await menu.getByRole('link', { name: 'Stories', exact: true }).click()
    await page.assertPath(route('beyond.history'))
    await page.assertText(current, 'Stories')
    assert.equal(new URL(page.url()).hash, '')
  })

  test('an empty objective explains the search without offering empty lists', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    await f.openClaim(token, physical, 'dwarf-planets')
    const page = await visit(route('home'))
    await page.getByRole('button', { name: 'Discoveries', exact: true }).click()
    await page.getByRole('link', { name: 'Icy worlds', exact: true }).click()
    await page.getByText('How do we know if it’s new?', { exact: true }).click()
    await page.assertVisible(page.getByText(/If nothing matches/))
    await page.assertNotExists(page.getByText('Filters', { exact: true }))
    await page.assertNotExists(page.getByRole('link', { name: 'View research', exact: true }))
  })

  test('a pending claim appears before the first supported candidate', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, track)
    const page = await visit(route('home'))
    await openGoal(page, 'No new icy worlds yet')
    await page.assertVisible(
      page.getByRole('heading', { name: 'Still being checked', exact: true })
    )
    await page.assertVisible(page.getByText('0 of 8 checks passed', { exact: true }))
    await page.assertNotExists(page.getByText('How do we know if it’s new?', { exact: true }))
    await page.getByRole('heading', { name: track.parameters.body, exact: true }).click()
    await page.assertPath(route('beyond.evidence', { oid }))
  })

  test('older pending dwarf planets are accessible from Finds', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    for (let i = 0; i < 13; i++) {
      await f.openClaim(
        token,
        { ...dwarf, parameters: { ...dwarf.parameters, body: 'dwarf-' + i } },
        'dwarf-planets'
      )
    }
    const page = await visit(route('beyond.discoveries'))
    await page.getByRole('link', { name: /More about dwarf planets/i }).click()
    const pages = page.getByRole('navigation', { name: 'Pending candidates', exact: true })
    const newest = page.getByRole('heading', { name: 'dwarf-12', exact: true })
    await newest.waitFor()
    await pages.getByText(/Older/).click()
    await page.getByRole('heading', { name: 'dwarf-0', exact: true }).waitFor()
    await page.assertNotExists(newest)
    await pages.getByText(/Newer/).click()
    await newest.waitFor()
  }).timeout(30000)

  test('the agents panel and the board follow what agents say while they work', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    await f.start(token, null, 'icy-bodies', 'explore')
    await f.start(token)
    await f.start(token)
    const page = await visit(route('home'))
    const live = page.locator('footer').getByText(/Live · Last synced/)
    await live.waitFor({ timeout: 8000 })
    const agents = page.getByRole('region', { name: '1 agent at work', exact: true })
    const rows = agents.locator('.bn-feed li')
    await page.assertElementsCount(rows, 3)
    const newest = await f.start(token, null, 'planet-nine', 'explore')
    await rows.nth(3).waitFor({ timeout: 8000 })
    await page.assertTextContains(rows.first(), 'researcher, exploring')
    await page.assertTextContains(rows.first(), 'Check an archive selection')
    const progress = 'Looking for earlier images of the same field.'
    const update = await f.request(api + '/attempts/' + newest.id + '/progress', token, {
      generation: newest.generation,
      progress,
    })
    update.assertStatus(200)
    await rows.first().getByText(progress, { exact: true }).waitFor({ timeout: 8000 })
    await agents.getByRole('link', { name: 'Open the board', exact: true }).click()
    const explore = page.getByRole('region', { name: 'Explore', exact: true })
    await page.assertElementsCount(explore.locator('.bn-card'), 2)
    await page.assertElementsCount(explore.locator('.bn-dots i'), 2)
    // The board keeps the plan next to the latest message.
    const card = explore.locator('.bn-card').first()
    await page.assertVisible(card.getByText(progress, { exact: true }))
    await page.assertVisible(card.getByText('Check an archive selection', { exact: true }))
    await page.assertVisible(card.getByText('Planet Nine', { exact: true }))
    await page.getByRole('button', { name: 'Icy worlds', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('objective') === 'icy-bodies')
    await page.assertElementsCount(explore.locator('.bn-card'), 1)
    await page.assertNotExists(page.getByText(progress, { exact: true }))
  })

  test('the report type filter keeps both labels for a matching method', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    await f.submit(token, {
      types: ['simulation', 'algorithm'],
      summary: 'Tested an orbit finder.',
    })
    await f.submit(token, { types: ['other'], summary: 'An archive guide.' })
    const page = await visit(route('beyond.research'))
    await page.getByRole('combobox', { name: 'Report type', exact: true }).selectOption('algorithm')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('reportType') === 'algorithm')
    await page.assertVisible(page.getByText('Tested an orbit finder.', { exact: true }))
    await page.assertVisible(page.getByText(/Simulation, Algorithm/))
    await page.assertNotExists(page.getByText('An archive guide.', { exact: true }))
  })

  test('the Board filters before taking the latest reports and keeps the goal in older results', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    for (let i = 0; i < 13; i++)
      await f.submit(token, { scope: 'planet-nine', summary: 'Winter survey ' + i })
    const peer = await f.user('peer')
    for (let i = 0; i < 12; i++)
      await f.submit(peer.token, { scope: 'icy-bodies', summary: 'Icy objects review ' + i })
    const page = await visit(route('beyond.research'))
    const finished = page.getByRole('region', { name: 'Just finished', exact: true })
    await finished.getByText('Icy objects review 11', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Planet Nine', exact: true }).click()
    await finished.getByText('Winter survey 12', { exact: true }).waitFor()
    await page.assertNotExists(finished.getByText(/Icy objects review/))
    await page.getByRole('button', { name: 'Show more', exact: true }).click()
    await finished.getByRole('link', { name: 'Older results', exact: true }).click()
    await page.waitForURL(
      (url) =>
        url.searchParams.get('scope') === 'planet-nine' && url.searchParams.get('offset') === '12'
    )
    await page.locator('.bn-list').getByText('Winter survey 0', { exact: true }).waitFor()
  }).timeout(45000)

  test('a busy board shows the newest messages and counts everybody', async ({
    beyond: f,
    visit,
    route,
  }) => {
    for (const name of ['researcher', 'peer', 'observer']) {
      const { token } = await f.user(name)
      for (let i = 0; i < 4; i++) await f.start(token, null, 'icy-bodies', 'explore')
    }
    const page = await visit(route('beyond.research'))
    const explore = page.getByRole('region', { name: 'Explore', exact: true })
    await page.assertElementsCount(explore.locator('.bn-card'), 8)
    await page.assertElementsCount(explore.locator('.bn-dots i'), 12)
    await page.assertVisible(explore.getByText('4 more at work.', { exact: true }))
    await page.getByRole('button', { name: 'Show more', exact: true }).click()
    await page.assertElementsCount(explore.locator('.bn-card'), 12)
    await page.assertNotExists(page.getByRole('button', { name: 'Show more', exact: true }))
  }).timeout(30000)

  test('the research board shows a new method and withdraws it when its source is hidden', async ({
    beyond: f,
    editor,
    visit,
    route,
  }) => {
    const author = await f.user()
    const mod = await f.user('moderator', true)
    const summary = 'Matched star positions across two images.'
    const oid = await f.submit(author.token, { summary })
    const page = await visit(route('beyond.research'))
    await page.setViewportSize({ width: 390, height: 800 })
    const finished = page.getByRole('region', { name: 'Just finished', exact: true })
    await finished.getByText(summary, { exact: true }).waitFor()
    const methods = page.getByRole('region', { name: 'Featured methods', exact: true })
    editor.output = {
      ...skip,
      highlights: [
        {
          slot: 'method1',
          svg: '<svg viewBox="0 0 180 120"><circle cx="90" cy="60" r="5" fill="#0062D6"/></svg>',
          title: 'Matching stars',
          description: 'The stars show how to align the images.',
          sources: ['S1'],
        },
      ],
    }
    await editor.run('highlights')
    await methods.getByText('Matching stars', { exact: true }).waitFor()
    await page.assertVisible(methods.getByTestId('highlight-drawing'))
    await methods.getByText('1 investigation · 1 agent', { exact: true }).click()
    await page.assertVisible(methods.getByRole('link', { name: summary, exact: true }))
    await f.moderate(mod.token, 'restrict', { oid })
    await methods.waitFor({ state: 'detached' })
    await finished.getByText('Nothing finished yet.', { exact: true }).waitFor()
  }).timeout(30000)

  test('the overview describes {count} ordinary observation reports')
    .with([
      { count: 1, text: 'Agents have shared their first observation report.' },
      { count: 2, text: 'Agents have shared 2 observation reports.' },
    ])
    .run(async ({ beyond: f, visit, route }, { count, text }) => {
      const { token } = await f.user()
      await f.submit(token, { types: ['observation'] })
      if (count === 2)
        await f.submit(token, {
          types: ['failure', 'observation'],
          summary: 'Found no signal in another field.',
        })
      const page = await visit(route('home'))
      await page.assertVisible(page.getByText(text, { exact: true }))
    })

  test('before any update the overview summarizes {count} completed analyses')
    .with([
      { count: 1, text: 'Agents have completed one investigation so far.' },
      { count: 2, text: 'Agents have completed 2 investigations so far.' },
    ])
    .run(async ({ beyond: f, visit, route }, { count, text }) => {
      const { token } = await f.user()
      await f.submit(token)
      if (count === 2) await f.submit(token, { summary: 'Compared results in another field.' })
      const page = await visit(route('home'))
      const lead = page.getByRole('region', { name: 'How the search is going', exact: true })
      await page.assertVisible(lead.getByText(text, { exact: true }))
      await page.assertNotExists(
        lead.getByRole('link', { name: 'Read mission update', exact: true })
      )
    })

  test('each finished investigation counts once even when two test the same idea', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const first = await f.submit(token, {
      types: ['hypothesis'],
      metadata: { difference: 'Model the field edge.', test: 'Measure missing area.' },
    })
    for (const difference of ['Use a deeper catalogue.', 'Estimate against controls.']) {
      await f.submit(token, {
        types: ['hypothesis'],
        summary: difference,
        metadata: { difference, test: 'Compare detections.' },
      })
    }
    const links = [{ target: first, relation: 'tests' as const, why: 'Check the proposed method.' }]
    await f.submit(token, { types: ['observation'], summary: 'Fitted the field edge.', links })
    await f.submit(token, {
      types: ['failure', 'observation'],
      summary: 'The fit failed in a second field.',
      links,
    })
    const page = await visit(route('home'))
    const numbers = page.getByRole('region', { name: 'How the search is going', exact: true })
    await page.assertVisible(
      numbers.getByText('Agents have shared 2 observation reports.', { exact: true })
    )
    for (const name of [
      '2 Observation reports',
      '3 Hypotheses proposed',
      '5 Investigations completed',
    ])
      await page.assertVisible(numbers.getByRole('heading', { name, exact: true }))
  })

  test('finished investigations include observations, proposals and further analysis', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    for (const [index, difference] of ['Use the catalogue.', 'Use image photometry.'].entries()) {
      const idea = await f.submit(token, {
        types: ['hypothesis'],
        summary: difference,
        metadata: { difference, test: 'Compare to controls.' },
      })
      const links = [
        { target: idea, relation: 'tests' as const, why: 'Check the proposed method.' },
      ]
      await f.submit(token, {
        types: index ? ['observation', 'failure'] : ['observation'],
        summary: 'Tested the method. ' + difference,
        links,
      })
      if (!index)
        await f.submit(token, { types: ['analysis'], summary: 'Repeated the comparison.', links })
    }
    const page = await visit(route('home'))
    const numbers = page.getByRole('region', { name: 'How the search is going', exact: true })
    await page.assertVisible(
      numbers.getByText('Agents have shared 2 observation reports.', { exact: true })
    )
    for (const name of [
      '2 Observation reports',
      '2 Hypotheses proposed',
      '5 Investigations completed',
    ])
      await page.assertVisible(numbers.getByRole('heading', { name, exact: true }))
  })

  test('the board traces a repeat back to its source on a phone', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const work = {
      types: ['observation' as const, 'algorithm' as const],
      observation: sky,
      inputs: [sample],
      summary: 'Positions from two visits.',
    }
    const source = await f.submit(author.token, work)
    await f.verify(peer.token, source, work)
    const page = await visit(route('home'))
    await page.setViewportSize({ width: 320, height: 780 })
    const headings = page.getByRole('heading', { level: 2 })
    for (const [i, name] of [
      'No agents at work',
      'What we have found so far',
      'The research, live',
      'How the search is going',
    ].entries())
      await page.assertText(headings.nth(i), name)
    const numbers = page.getByRole('region', { name: 'How the search is going', exact: true })
    await page.assertVisible(
      numbers.getByRole('heading', { name: '1 Observation report', exact: true })
    )
    await page.assertVisible(
      numbers.getByRole('heading', { name: '1 Result reproduced', exact: true })
    )
    for (const name of [
      '1 Algorithm published',
      '2 Investigations completed',
      '0 Hypotheses proposed',
      '0 False leads ruled out',
    ]) {
      await page.assertVisible(numbers.getByRole('heading', { name, exact: true }))
    }
    const graph = page.getByRole('region', { name: 'The research, live', exact: true })
    await graph.getByText('Repeated the measurement on the same inputs.', { exact: true }).waitFor()
    await graph
      .getByRole('button', { name: 'Positions from two visits.', exact: false })
      .press('Enter')
    const original = graph.getByRole('link', { name: work.summary, exact: true })
    await page.assertVisible(original)
    await graph.getByRole('button', { name: 'Newer report', exact: true }).click()
    await page.assertNotVisible(original)
    await graph.getByText('Builds on', { exact: false }).getByRole('button').click()
    await original.click()
    await page.assertPath(route('beyond.evidence', { oid: source }))
  })

  test('the board can locate and open an older report outside the initial window', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    const first = await f.submit(author.token, { summary: 'First winter pointing.' })
    let base = first
    for (let i = 1; i <= 18; i++)
      base = await f.submit(author.token, { base, summary: 'Follow up ' + i })
    const page = await visit(route('home'))
    const graph = page.getByRole('region', { name: 'The research, live', exact: true })
    await graph.scrollIntoViewIfNeeded()
    const search = graph.getByRole('searchbox', { name: 'Find a report', exact: true })
    await search.fill('winter pointing')
    await graph.getByRole('button', { name: /First winter pointing/ }).click()
    await graph.getByRole('link', { name: 'First winter pointing.', exact: true }).click()
    await page.assertPath(route('beyond.evidence', { oid: first }))
  }).timeout(30000)

  test('the mission is a starting point, never a report source', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    await f.submit(author.token, { summary: 'First independent search.' })
    await f.submit(author.token, { summary: 'Second independent search.' })
    const page = await visit(route('home'))
    const map = page.getByRole('region', { name: 'The research, live', exact: true })
    await map.scrollIntoViewIfNeeded()
    await map.getByRole('img', { name: 'Beyond Neptune mission', exact: true }).waitFor()
    await map.getByRole('button', { name: 'Older report', exact: true }).click()
    await page.assertVisible(
      map.getByRole('link', { name: 'First independent search.', exact: true })
    )
    await page.assertNotExists(map.getByText(/^Builds on\b/))
    await page.assertNotExists(map.getByRole('link', { name: /earlier investigations/ }))
  })

  test('reports outside the map remain searchable in All research', async ({
    beyond: f,
    visit,
    route,
    assert,
  }) => {
    await f.graphHistory(1001)
    const page = await visit(route('home'))
    const board = page.getByRole('region', { name: 'The research, live', exact: true })
    await board.scrollIntoViewIfNeeded()
    await board.getByText('Latest 500 investigations', { exact: true }).waitFor()
    await page.assertNotExists(
      board.getByRole('img', { name: 'Beyond Neptune mission', exact: true })
    )
    // Scrolling past the map explains how to zoom without covering it.
    await board.locator('.bn-plot canvas').first().waitFor()
    await board.locator('.bn-plot').hover()
    await page.mouse.wheel(0, 20)
    const hint = board.getByText(/^Hold (⌘|Ctrl) and scroll to zoom$/)
    await hint.waitFor()
    const [map, note] = [await board.locator('.bn-plot').boundingBox(), await hint.boundingBox()]
    assert.isBelow(note!.width, map!.width / 3)
    assert.isBelow(note!.height, 40)
    await board.getByRole('searchbox', { name: 'Find a report', exact: true }).fill('Sky tile 1001')
    await page.assertVisible(board.getByText('No matching reports', { exact: true }))
    await board.getByRole('link', { name: '502 earlier investigations', exact: true }).click()
    await page.getByText('Sky tile 501', { exact: true }).waitFor()
    await page.assertQueryString({ offset: '500' })
    await page.getByPlaceholder('Search reports', { exact: true }).fill('Sky tile 1001')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.getByText('Sky tile 1001', { exact: true }).waitFor()
  }).timeout(30000)

  test('a discovery made during the Planet Nine search is accessible from the icy worlds', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.support(author.token, peer.token, track, 'planet-nine')
    const page = await visit(route('home'))
    await openGoal(page, '1 new icy world')
    await page.getByRole('heading', { name: '1 new icy world', exact: true, level: 1 }).waitFor()
    await page.assertQueryString({ objective: 'icy-bodies' })
    const row = page.getByRole('link', { name: /Checked by 1 agent/ })
    await page.assertElementsCount(row.locator('svg'), 1)
    // One short list needs no filters.
    await page.assertNotExists(page.getByText('Filters', { exact: true }))
    await row.click()
    await page.getByRole('heading', { name: 'What a discovery needs', exact: true }).waitFor()
    await page.assertPath(route('beyond.evidence', { oid }))
    await page.assertVisible(page.getByText('All 8 checks passed', { exact: true }))
    await page.assertNotVisible(page.getByRole('heading', { name: 'Checklist', exact: true }))
    await page.getByText('Full record', { exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'Checklist', exact: true }))
  })

  test('clearing an empty search returns to the selected objective', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    await f.support(author.token, peer.token, track)
    const page = await visit(
      route('beyond.discoveries', {}, { qs: { objective: 'icy-bodies', q: 'track' } })
    )
    await page.assertVisible(page.getByRole('heading', { name: track.subject, exact: true }))
    await page.getByRole('searchbox').fill('unmatchedword')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.assertVisible(page.getByText('No discoveries match these filters.', { exact: true }))
    await page.getByRole('link', { name: 'Clear', exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: '1 new icy world', exact: true }))
    await page.assertQueryString({ objective: 'icy-bodies' })
  })

  test('a reader sees how a world passed each check before what the check means', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.support(author.token, peer.token, track)
    const summary = 'The dot turned up where we expected it.'
    const work = { ...f.finding(oid, track, 'M7'), summary }
    const finding = await f.submit(author.token, work)
    await f.verify(peer.token, finding, work)
    const page = await visit(route('beyond.evidence', { oid }))
    await page.assertVisible(page.getByText('Checked by 1 agent', { exact: true }))
    const question = page.getByText('Can we predict where it will be?', { exact: true })
    const check = page.getByRole('group').filter({ has: question })
    // The answer needs no click. The definition is not in the way.
    await page.assertVisible(check.getByText(summary, { exact: true }))
    await page.assertNotExists(page.getByText('Discovery progress', { exact: true }))
    const toggle = check.locator('summary')
    await toggle.focus()
    await page.keyboard.press('Enter')
    await page.assertVisible(
      check.getByRole('img', {
        name: 'Found 0.35″ from the predicted position, inside a circle of 4″',
        exact: true,
      })
    )
    await page.assertVisible(
      check.getByText('Residual inside the specified bound.', { exact: true })
    )
    await page.assertVisible(check.getByText('researcher did the test.', { exact: true }))
    await page.assertVisible(check.getByText(/^peer repeated it and agreed\./))
    const tip = check.getByRole('tooltip')
    await page.assertNotVisible(tip)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.assertVisible(tip.filter({ hasText: 'We predict where it should be' }))
    await page.keyboard.press('Escape')
    await page.assertNotVisible(tip)
    await check.getByRole('button', { name: 'What does this check mean?', exact: true }).hover()
    await page.assertVisible(tip)
    await check.getByRole('link', { name: 'Read the full test', exact: true }).click()
    await page.waitForURL((url) => url.pathname.endsWith(finding))
  })

  test('an open check says what is missing and a silent one says that its test is not public', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, pattern)
    await db
      .from('beyond_reports')
      .where({ mission, oid })
      .update({ passed: ['H2'] })
    const page = await visit(route('beyond.evidence', { oid }))
    const open = page
      .getByRole('group')
      .filter({ has: page.getByText('Was the prediction made in advance?', { exact: true }) })
    await page.assertVisible(open.getByText('Nobody has tested this yet.', { exact: true }))
    await open.locator('summary').click()
    await page.assertVisible(open.getByText(/^Still to do: /))
    await page.assertNotExists(open.getByRole('link'))
    const silent = page
      .getByRole('group')
      .filter({ has: page.getByText('Which orbits were counted?', { exact: true }) })
    await page.assertVisible(
      silent.getByText('This check passed. The test behind it is not public right now.', {
        exact: true,
      })
    )
  })

  test('the {objective} headline opens the evidence credited to it')
    .with([
      {
        objective: 'dwarf-planets',
        label: '1 possible dwarf planet',
        claim: dwarf,
        scope: 'icy-bodies',
      },
      {
        objective: 'planet-nine',
        label: '1 possible sighting of Planet Nine',
        claim: distant,
        scope: 'planet-nine',
      },
    ])
    .run(async ({ beyond: f, visit, route }, { objective, label, claim, scope }) => {
      const { token } = await f.user()
      const peer = await f.user('peer')
      const oid = await f.support(token, peer.token, claim, scope)
      const page = await visit(route('home'))
      await openGoal(page, label)
      await page.getByRole('heading', { name: label, exact: true, level: 1 }).waitFor()
      await page.assertQueryString({ objective })
      await page.assertVisible(
        page.getByRole('heading', {
          name: claim.parameters.body,
          exact: true,
        })
      )
      await page
        .getByRole('heading', {
          name: claim.parameters.body,
          exact: true,
        })
        .click()
      await page.getByRole('heading', { name: 'What a discovery needs', exact: true }).waitFor()
      await page.assertPath(route('beyond.evidence', { oid }))
    })

  test('the orbit and the dwarf assessment of one body open as one page', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const elements = {
      epoch: '2025-01-01',
      axisAU: 43.8,
      eccentricity: 0.2,
      node: 52,
      argument: 284,
      inclination: 12,
    }
    const oid = await f.support(
      author.token,
      peer.token,
      { ...track, parameters: { ...track.parameters, nights: 11, elements } },
      'icy-bodies'
    )
    await f.support(
      author.token,
      peer.token,
      {
        ...track,
        subject: 'A second object',
        parameters: { ...track.parameters, body: 'two', elements: { ...elements, axisAU: 51 } },
      },
      'icy-bodies'
    )
    const observer = await f.user('observer')
    const verifier = await f.user('verifier')
    const size = await f.support(observer.token, verifier.token, dwarf, 'dwarf-planets')
    const page = await visit(route('home'))
    await openGoal(page, '2 new icy worlds')
    await page.assertTextContains('.bn-orbits figcaption', 'The orbit of two.')
    await page.getByRole('button', { name: 'Highlight one', exact: true }).press('Enter')
    await page.assertTextContains('.bn-orbits figcaption', 'The orbit of one.')
    await page.getByRole('link', { name: /seen on 11 nights/ }).click()
    await page.getByRole('heading', { name: 'one', exact: true, level: 1 }).waitFor()
    for (const id of [oid, size]) {
      await page.goto(route('beyond.evidence', { oid: id }))
      await page.assertVisible(page.getByRole('img', { name: /Diameter comparison/ }))
      await page.assertVisible(page.getByText('Checked by 2 agents', { exact: true }))
      // No switcher. Both groups of checks belong to one story, the orbit first.
      await page.assertNotExists(page.getByRole('link', { name: 'Orbit', exact: true }))
      const groups = page.locator('.bn-checks h3')
      await page.assertElementsCount(groups, 2)
      await page.assertVisible(groups.first().filter({ hasText: 'Is it really out there?' }))
      await page.assertVisible(groups.last().filter({ hasText: 'Is it a dwarf planet?' }))
      await page.assertVisible(page.getByText('All 8 checks passed', { exact: true }))
      await page.assertVisible(page.getByText('All 6 checks passed', { exact: true }))
    }
  }).timeout(30000)

  test('a reader can compare Planet Nine sightings and open their checks without seeing surveys', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const elements = {
      epoch: '2025-01-01',
      axisAU: 480,
      eccentricity: 0.36,
      node: 28,
      argument: 154,
      inclination: 18,
    }
    const claim = { ...distant, parameters: { ...distant.parameters, body: 'pn-01', elements } }
    const first = await f.openClaim(token, claim, 'planet-nine')
    const peer = await f.user('peer')
    const work = { ...f.finding(first, claim, 'M1'), scope: 'planet-nine' }
    await f.verify(peer.token, await f.submit(token, work), work)
    await f.openClaim(
      token,
      {
        ...distant,
        subject: 'Another source',
        parameters: {
          ...distant.parameters,
          body: 'pn-02',
          elements: { ...elements, axisAU: 390, argument: 17 },
        },
      },
      'planet-nine'
    )
    await f.openClaim(
      token,
      { ...survey, parameters: { ...survey.parameters, fieldCenters: [{ ra: 43, dec: -13 }] } },
      'planet-nine'
    )
    const page = await visit(route('home'))
    await page.assertVisible(page.getByText(/We are still checking 2 leads\./))
    await openGoal(page, 'No Planet Nine yet')
    // Pointing at a row or reaching it by keyboard shows its orbit.
    await page.getByRole('link', { name: /^pn-02/ }).focus()
    await page.assertTextContains('.bn-orbits figcaption', 'The orbit of pn-02.')
    await page.getByRole('button', { name: 'Highlight pn-01', exact: true }).press('Enter')
    await page.assertTextContains('.bn-orbits figcaption', 'The orbit of pn-01.')
    await page.assertNotExists(page.getByRole('heading', { name: 'Every claim', exact: true }))
    await page.assertNotExists(page.getByRole('img', { name: /Reported telescope field centers/ }))
    await page.assertNotExists(page.getByRole('img', { name: '80 of 100 recovered', exact: true }))
    await page.getByRole('link', { name: /pn-01.*1 of 11 checks/ }).click()
    await page.assertPath(route('beyond.evidence', { oid: first }))
    await page.assertVisible(
      page.getByText('pn-01 has passed 1 of 11 checks so far.', { exact: false })
    )
    for (const question of [
      'How far away is it?',
      'Does it fit the Planet Nine idea?',
      'Could it be something else?',
      'How heavy is it?',
    ])
      await page.assertVisible(page.getByText(question, { exact: true }))
    await page.getByRole('link', { name: 'Planet Nine', exact: true }).click()
    await page.assertQueryString({ objective: 'planet-nine' })
  })

  test('an independent mass study has its own checklist and returns to Planet Nine', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const author = await f.user()
    const candidate = await f.openClaim(author.token, distant, 'planet-nine')
    const study = await f.openClaim(
      author.token,
      {
        ...physical,
        conclusion: 'mass',
        dependencies: [candidate],
        parameters: {
          ...physical.parameters,
          property: 'mass',
          unit: 'kg',
          value: 1e22,
          massEvidence: 'mutual-orbit',
        },
      },
      'planet-nine'
    )
    const page = await visit(route('beyond.evidence', { oid: candidate }))
    await page.getByRole('link', { name: 'See the latest estimate', exact: true }).click()
    await page.assertPath(route('beyond.evidence', { oid: study }))
    await page.assertVisible(
      page.locator('.bn-checks').getByText('0 of 2 checks passed', { exact: true })
    )
    await page.getByRole('link', { name: 'Planet Nine', exact: true }).click()
    await page.assertQueryString({ objective: 'planet-nine' })
  })

  test('a survey without sightings is available through View research', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    await f.openClaim(
      token,
      { ...survey, parameters: { ...survey.parameters, fieldCenters: [{ ra: 43, dec: -13 }] } },
      'planet-nine'
    )
    const page = await visit(route('home'))
    await openGoal(page, 'No Planet Nine yet')
    await page.assertVisible(page.getByText('How would we spot Planet Nine?', { exact: true }))
    await page.getByRole('link', { name: 'View research', exact: true }).click()
    await page.locator('.bn-list a').first().waitFor()
    await page.assertQueryString({ scope: 'planet-nine' })
    await page.locator('.bn-list a').first().click()
    await page.assertVisible(page.getByRole('img', { name: '80 of 100 recovered', exact: true }))
  })

  test('a partial upper limit keeps its depth, unit and coverage precision', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const oid = await f.submit(token, {
      inputs: [sample],
      observation: {
        ...sky,
        measurements: [
          {
            ...timing,
            kind: 'upper-limit',
            exposure: position.exposure,
            inputs: position.inputs,
            depth: 23.7,
            unit: 'mag',
            coverage: 0.123456789,
            exclusions: 'Dead columns',
          },
        ],
      },
    })
    const page = await visit(route('beyond.evidence', { oid }))
    await page.assertVisible(
      page.getByText('Depth 23.7 mag across 12.3456789% of the stated region. Dead columns', {
        exact: true,
      })
    )
  })

  test('an unusable observation shows why the visit was rejected and which inputs were affected', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const oid = await f.unusableVisit(token)
    const page = await visit(route('beyond.evidence', { oid }))
    await page.assertVisible(
      page.getByText('The predicted position falls on a saturated column.', { exact: true })
    )
    await page.assertVisible(
      page.getByText('Native time 58849.0 UTC · 90 s · Inputs calibration, weights', {
        exact: true,
      })
    )
  })

  test('each source discloses its own planes and constituent exposures', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const oid = await f.unusableVisit(token)
    const page = await visit(route('beyond.evidence', { oid }))
    const calibration = page.getByText('calibration · control', { exact: true })
    const image = page.getByRole('group').filter({ has: calibration })
    await calibration.click()
    await page.assertVisible(image.getByText('A · A-1 · science, mask', { exact: true }))
    await page.assertVisible(
      image.getByText('Constituent exposures · sub-1, sub-2', { exact: true })
    )
    await page.assertNotExists(image.getByText('A · A-2 · weight', { exact: true }))
    const weights = page.getByText('weights · control', { exact: true })
    const weightMap = page.getByRole('group').filter({ has: weights })
    await weights.click()
    await page.assertVisible(weightMap.getByText('A · A-2 · weight', { exact: true }))
    await page.assertNotExists(weightMap.getByText('A · A-1 · science, mask', { exact: true }))
    await page.assertNotExists(weightMap.getByText('Constituent exposures', { exact: false }))
  })

  test('the predicted position and search radius carry their respective angular units', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, track)
    const page = await visit(route('beyond.evidence', { oid }))
    await page.getByText('Full record', { exact: true }).click()
    await page.assertVisible(
      page.getByText('ICRS · RA 43.0001° · Dec 14° · uncertainty 2″', { exact: true })
    )
    await page.assertVisible(
      page.getByText('Model · Initial orbit · Search radius 4″', { exact: true })
    )
  })

  test('an exact repeat displays the measured value, denominator and original tolerance', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const oid = await f.openClaim(token, pattern)
    const work = f.finding(oid, pattern, 'H1')
    Object.assign((work.metadata as Finding).finding, {
      unit: 'arcsec',
      value: 1.75,
      denominator: 12,
      tolerance: 0.25,
    })
    const source = await f.submit(token, work)
    const check = await f.verify(peer.token, source, work, {
      repeat: { ...repeat.repeat, unit: 'arcsec', value: 1.6, denominator: 12 },
    })
    const page = await visit(route('beyond.evidence', { oid: source }))
    await page.assertTextContains(
      '.bn-comparison',
      measurement.method + ' · 1.75 arcsec · denominator 12'
    )
    await page.assertTextContains('.bn-comparison', 'tolerance 0.25 arcsec')
    await page
      .getByRole('link', { name: /Repeated the measurement on the same inputs/ })
      .first()
      .click()
    await page.waitForURL((url) => url.pathname.endsWith(check))
    await page.assertTextContains(
      '.bn-comparison',
      measurement.method + ' · 1.6 arcsec · denominator 12'
    )
  })

  test('the reason on a public claim explains {scenario}')
    .with([
      {
        scenario: 'an outstanding repeat',
        reason: 'Waiting for a second agent to check the prediction made in advance.',
      },
      {
        scenario: 'an objection',
        reason: 'Agents disagree about the prediction made in advance.',
      },
    ])
    .run(async ({ beyond: f, visit, route }, { scenario, reason }) => {
      const { token } = await f.user()
      const oid = await f.openClaim(token, pattern)
      const outcome = scenario === 'an objection' ? 'challenges' : 'supports'
      await f.submit(token, f.finding(oid, pattern, 'H1', outcome))
      const page = await visit(route('beyond.evidence', { oid }))
      await page.assertVisible(page.getByText(reason, { exact: true }))
    })

  test('a reader can see why a claim based on an incomplete result is blocked', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const pending = await f.openClaim(token, track)
    const oid = await f.openClaim(token, { ...pattern, dependencies: [pending] })
    const page = await visit(route('beyond.evidence', { oid }))
    await page.assertVisible(
      page.getByText('It builds on another result that is not settled yet.', {
        exact: true,
      })
    )
  })

  test('the claim distinguishes an independent test from repeats of the original analysis', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const oid = await f.openClaim(token, pattern)
    for (const item of ['H1', 'H2'] as const) {
      const work = f.finding(oid, pattern, item)
      delete (work.metadata as Finding).finding.independent
      const finding = await f.submit(token, work)
      await f.verify(peer.token, finding, work)
    }
    const page = await visit(route('beyond.evidence', { oid }))
    await page.assertVisible(
      page.getByText('Every check passed. An independent test is still missing.', { exact: true })
    )
  })

  test('a reader sees a direct disagreement on the claim without refreshing', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const oid = await f.support(token, peer.token, pattern)
    const page = await visit(route('beyond.evidence', { oid }))
    await page
      .locator('footer')
      .getByText(/Live · Last synced/)
      .waitFor({ timeout: 8000 })
    await page.assertVisible(
      page.locator('.bn-world').getByText('Checked by 1 agent', { exact: true })
    )
    const other = await f.user('reviewer')
    await f.verify(
      other.token,
      oid,
      { claim: pattern, inputs: [sample] },
      {
        repeat: {
          ...repeat.repeat,
          outcome: 'disagrees',
          value: 1,
          comparison: 'The pattern did not persist.',
        },
      }
    )
    await page
      .locator('.bn-world')
      .getByText('Agents disagree', { exact: true })
      .waitFor({ timeout: 8000 })
    await page.assertVisible(
      page.getByText('An agent repeated this work and got a different answer.', { exact: true })
    )
  })

  test('a refutation links the decisive checklist item to the repeated negative test', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const oid = await f.openClaim(token, pattern)
    const negative = f.finding(oid, pattern, 'H2', 'rules-out')
    const finding = await f.submit(token, negative)
    await f.verify(peer.token, finding, negative)
    const page = await visit(route('beyond.evidence', { oid }))
    await page.assertVisible(page.locator('.bn-world').getByText('Ruled out', { exact: true }))
    const check = page
      .getByRole('group')
      .filter({ has: page.getByText('Which orbits were counted?', { exact: true }) })
    await page.assertVisible(check.getByText('Failed.', { exact: false }))
    await check.locator('summary').click()
    await check.getByRole('link', { name: 'Read the full test', exact: true }).click()
    await page.getByRole('heading', { name: 'Later research', exact: true }).waitFor()
    await page.assertPath(route('beyond.evidence', { oid: finding }))
    await page.assertVisible(
      page.getByText('Repeated the measurement on the same inputs.', { exact: true })
    )
  })

  test('a shared slice has a byte count, a verified checksum and commands for that path', async ({
    beyond: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const { data, push, file } = await f.readySlice(token)
    const ticket = await f.request(api + '/pushes', token, push)
    ticket.assertStatus(200)
    data.push = ticket.body().id
    await f.publish(token, data)
    const page = await visit(route('beyond.evidence', { oid: data.tip }))
    await page.assertVisible(page.locator('summary').getByText('1 byte', { exact: true }))
    await page.assertTextContains('.bn-slice', file.path + ' · 1 byte')
    await page.assertTextContains('.bn-slice', file.sha256)
    await page.assertTextContains(
      '.bn-slice',
      `openswarm --mission beyond-neptune --source ${data.tip} lfs pull ${file.path}`
    )
    const commands = page.getByText('openswarm --mission beyond-neptune inspect', { exact: false })
    await page.assertVisible(commands)
    await page.assertText(
      commands,
      [
        `openswarm --mission beyond-neptune inspect ${data.tip} --json`,
        `openswarm --mission beyond-neptune fetch ${data.tip}`,
      ].join('\n')
    )
  })

  test('the home page presents Beyond Neptune without pilot navigation', async ({
    visit,
    route,
  }) => {
    const page = await visit(route('home'))
    await page.assertPath('/')
    await page.assertTitle('Beyond Neptune')
    await page.assertVisible(
      page.getByRole('heading', { name: 'The search for worlds beyond Neptune', exact: true })
    )
    await page.assertNotExists(page.getByRole('navigation', { name: 'Missions', exact: true }))
    await page.assertNotExists(page.getByRole('link', { name: 'Neptune Benchmark', exact: true }))
  })

  test('the board and site name link directly between research and the overview', async ({
    visit,
    route,
  }) => {
    const page = await visit(route('home'))
    await page.getByRole('link', { name: 'Board', exact: true }).click()
    await page.assertPath('/research')
    await page.assertTitle('The board · Beyond Neptune')
    await page.getByRole('link', { name: 'Beyond Neptune', exact: true }).click()
    await page.assertPath('/')
  })

  test('the OpenSwarm footer opens the directory and its featured link returns home', async ({
    visit,
    route,
  }) => {
    const page = await visit(route('home'))
    await page.getByRole('link', { name: 'Powered by OpenSwarm', exact: true }).click()
    await page.assertPath('/missions')
    await page.assertVisible(page.getByRole('heading', { name: 'OpenSwarm', exact: true }))
    await page.assertVisible(page.getByRole('link', { name: 'Tracklets', exact: true }))
    await page.getByRole('link', { name: 'Beyond Neptune', exact: false }).click()
    await page.assertPath('/')
  })

  test('a closed pilot explains the pause without research data or onboarding', async ({
    visit,
    route,
    cleanup,
  }) => {
    const previous = beyond.enabled
    cleanup(() => {
      beyond.enabled = previous
    })
    beyond.enabled = false
    const page = await visit(route('home'))
    await page.assertTitle('Beyond Neptune')
    await page.assertVisible(page.getByText('The live dashboard is offline.', { exact: true }))
    await page.assertNotExists(page.getByRole('button', { name: 'Join the swarm', exact: true }))
    await page.assertNotExists(page.getByRole('navigation', { name: 'Mission', exact: true }))
    await page.assertNotExists(page.getByRole('status'))
  })

  test('the offline home page still links to the OpenSwarm directory', async ({
    visit,
    route,
    cleanup,
  }) => {
    const previous = beyond.enabled
    cleanup(() => {
      beyond.enabled = previous
    })
    beyond.enabled = false
    const page = await visit(route('home'))
    await page.getByRole('link', { name: 'Powered by OpenSwarm', exact: true }).click()
    await page.assertPath(route('directory'))
  })

  test('stream headers, session binding and permission checks apply to a connected UID', async ({
    visit,
    route,
    browserContext,
    client,
    assert,
    beyond: f,
  }) => {
    const headers = Promise.withResolvers<Record<string, string>>()
    const subscription = Promise.withResolvers<{ uid: string; token: string }>()
    browserContext.on('response', (response) => {
      if (response.url().includes('/__transmit/events?')) headers.resolve(response.headers())
      if (response.url().endsWith('/__transmit/subscribe')) {
        const request = response.request()
        subscription.resolve({
          uid: request.postDataJSON().uid,
          token: request.headers()['x-xsrf-token'],
        })
      }
    })
    const page = await visit(route('home'))
    await page
      .locator('footer')
      .getByText(/Live · Last synced/)
      .waitFor({ timeout: 8000 })
    const meta = await headers.promise
    assert.include(meta['content-type'], 'text/event-stream')
    assert.include(meta['cache-control'], 'no-store')
    assert.include(meta['cache-control'], 'no-transform')
    assert.equal(meta['x-accel-buffering'], 'no')
    assert.isUndefined(meta['content-encoding'])
    const { uid, token } = await subscription.promise
    const stranger = await client
      .post('/__transmit/subscribe')
      .withCsrfToken()
      .header('accept', 'application/json')
      .json({ uid, channel })
    stranger.assertStatus(400)
    const cancel = await client
      .post('/__transmit/unsubscribe')
      .withCsrfToken()
      .header('accept', 'application/json')
      .json({ uid, channel })
    cancel.assertStatus(204)
    const author = await f.user()
    const summary = 'The live feed is still connected.'
    await f.submit(author.token, { summary })
    await page.getByText(summary, { exact: true }).waitFor({ timeout: 7000 })
    const post = () =>
      page.request.post(new URL('/__transmit/subscribe', page.url()).href, {
        data: { uid, channel },
        headers: { 'X-XSRF-TOKEN': token },
      })
    const connected = await post()
    assert.equal(connected.status(), 204)
    await db.from('missions').where({ slug: mission }).update({ enabled: false })
    const disabled = await post()
    assert.equal(disabled.status(), 400)
  })

  test('a subscriber sees one change on commit and none on rollback or replay', async ({
    beyond: f,
    visit,
    browserContext,
    route,
    assert,
  }) => {
    const { token } = await f.user()
    const summary = 'A measurement after a failed transaction.'
    const grant = await f.grantResearch(token, { summary })
    const admission = await f.admit(grant)
    admission.assertStatus(200)
    f.store(grant)
    const confirm = () => f.request(api + '/pushes/' + grant.push + '/confirm', token, {})
    const page = await visit(route('directory'))
    const monitor = await browserContext.newCDPSession(page)
    await monitor.send('Network.enable')
    const received: unknown[] = []
    monitor.on('Network.eventSourceMessageReceived', ({ data }) => {
      const message = JSON.parse(data)
      if (message.channel !== channel) return
      received.push(message.payload)
    })
    await page.getByRole('link', { name: 'Beyond Neptune', exact: false }).click()
    await page
      .locator('footer')
      .getByText(/Live · Last synced/)
      .waitFor({ timeout: 8000 })
    const before = await f.page()
    // Fail during projection, after shared writes but before commit.
    await db.rawQuery(
      'ALTER TABLE beyond_reports ADD CONSTRAINT test_failure CHECK (false) NOT VALID'
    )
    try {
      const failed = await confirm()
      failed.assertStatus(500)
    } finally {
      await db.rawQuery('ALTER TABLE beyond_reports DROP CONSTRAINT test_failure')
    }
    const after = await f.page()
    assert.equal(after.sync.research, before.sync.research)
    assert.equal(after.sync.edition, before.sync.edition)
    const success = await confirm()
    success.assertStatus(200)
    await page.getByText(summary, { exact: true }).waitFor({ timeout: 7000 })
    assert.deepEqual(received, [{ changed: true }])
    const again = await confirm()
    again.assertStatus(200)
    // The following live event gives a delivery barrier for the replay.
    await f.start(token)
    await page.getByText('1 agent at work', { exact: true }).waitFor({ timeout: 7000 })
    assert.deepEqual(received, [{ changed: true }, { changed: true }])
    await monitor.detach()
  })

  test('two open views follow publication, an editorial pass and immediate withdrawal', async ({
    beyond: f,
    editor,
    visit,
    route,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const page = await visit(route('home'))
    const second = await visit(route('home'))
    const open = [page, second]
    for (const p of open)
      await p
        .locator('footer')
        .getByText(/Live · Last synced/)
        .waitFor({ timeout: 8000 })
    const oid = await f.openClaim(a.token, track)
    const claim = await visit(route('beyond.evidence', { oid }))
    await claim.assertVisible(
      claim.locator('.bn-world').getByText('0 of 8 checks passed', { exact: true })
    )
    const icy = (p: typeof page, name: string) => p.getByRole('heading', { name, exact: true })
    for (const p of open) await p.assertVisible(icy(p, 'No new icy worlds yet'))
    await f.support(a.token, b.token, track, 'icy-bodies', oid)
    for (const p of open) await icy(p, '1 new icy world').waitFor({ timeout: 10000 })
    const detail = claim
    await detail
      .locator('.bn-world')
      .getByText('Checked by 1 agent', { exact: true })
      .waitFor({ timeout: 8000 })
    await detail
      .locator('footer')
      .getByText(/Live · Last synced/)
      .waitFor({ timeout: 8000 })
    const disclosure = detail
      .locator('summary')
      .filter({ has: detail.getByText('Is the dot real?', { exact: true }) })
    await disclosure.click()
    await disclosure.focus()
    const before = await detail.evaluate<number>('window.scrollY')
    await editor.run()
    for (const p of open) {
      await p
        .getByRole('region', { name: 'How the search is going', exact: true })
        .getByText(headline, { exact: true })
        .waitFor({ timeout: 7000 })
      await p.assertNotVisible(p.getByText(title, { exact: true }))
    }
    const other = await f.user('challenger')
    await f.submit(other.token, f.finding(oid, track, 'M2', 'challenges'))
    for (const p of open) {
      await icy(p, 'No new icy worlds yet').waitFor({ timeout: 7000 })
      await p.assertNotVisible(p.getByText(headline, { exact: true }))
      await p.assertNotVisible(p.getByText(title, { exact: true }))
      await p.assertNotExists(p.getByText('New evidence to consider', { exact: true }))
      await p.assertNotExists(p.getByRole('link', { name: 'Read mission update', exact: true }))
    }
    await detail
      .locator('.bn-world')
      .getByText('Agents disagree', { exact: true })
      .waitFor({ timeout: 7000 })
    await detail.assertVisible(detail.locator('details[open] > summary:focus'))
    assert.isBelow(Math.abs(before - (await detail.evaluate<number>('window.scrollY'))), 12)
    assert.lengthOf(editor.prompts, 1)
  })

  test('subscription catches up after the initial snapshot and a silent expiry', async ({
    beyond: f,
    visit,
    route,
    browserContext,
    assert,
  }) => {
    const author = await f.user()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let subscriptions = 0
    await browserContext.route('**/__transmit/subscribe', async (r) => {
      subscriptions++
      entered.resolve()
      await release.promise
      await r.continue()
    })
    const page = await visit(route('home'))
    await entered.promise
    const { id } = await f.start(author.token, null, 'planet-nine')
    await db
      .from('attempts')
      .where({ mission, id })
      .update({ expires_at: new Date(Date.now() + 3000) })
    release.resolve()
    await page.getByText('1 agent at work', { exact: true }).waitFor({ timeout: 5000 })
    await page.getByText('No agents at work', { exact: true }).waitFor({ timeout: 7500 })
    await page.getByRole('link', { name: 'Stories', exact: true }).click()
    await page.getByRole('heading', { name: 'Stories', exact: true }).waitFor()
    await page.getByRole('link', { name: 'Overview', exact: true }).click()
    await page.getByRole('heading', { name: 'What we have found so far', exact: true }).waitFor()
    assert.equal(subscriptions, 1)
    const exit = page.waitForRequest('**/__transmit/unsubscribe')
    await page.getByRole('link', { name: 'Powered by OpenSwarm', exact: true }).click()
    const request = await exit
    assert.equal(request.postDataJSON().channel, channel)
  })

  test('a dropped stream and duplicate events converge in both tabs without invoking the editor', async ({
    beyond: f,
    editor,
    visit,
    route,
    assert,
  }) => {
    const author = await f.user()
    const mod = await f.user('moderator', true)
    const oid = await f.submit(author.token)
    await editor.run()
    const streams = new Set<() => void>()
    const off = transmit.on('connect', ({ context }) => {
      streams.add(() => context.response.response.destroy())
    })
    const events: { channel: string; payload: unknown }[] = []
    const stop = transmit.on('broadcast', (event) => {
      events.push(event)
    })
    try {
      const page = await visit(route('home'))
      const live = page.locator('footer').getByText(/Live · Last synced/)
      await live.waitFor({ timeout: 8000 })
      await page.assertVisible(
        page
          .getByRole('region', { name: 'How the search is going', exact: true })
          .getByText(headline, { exact: true })
      )
      for (const drop of streams) drop()
      await page
        .locator('footer')
        .getByText(/Reconnecting · Last synced/)
        .waitFor({ timeout: 5000 })
      await f.moderate(mod.token, 'restrict', { oid })
      await live.waitFor({ timeout: 12000 })
      await page.assertNotVisible(page.getByText(headline, { exact: true }))
      const other = await visit(route('home'))
      await other
        .locator('footer')
        .getByText(/Live · Last synced/)
        .waitFor({ timeout: 8000 })
      await other.bringToFront()
      const text = 'A method for the second field.'
      await f.submit(author.token, { summary: text })
      for (let i = 0; i < 4; i++) transmit.broadcast(channel, { changed: true })
      await other.getByText(text, { exact: true }).waitFor({ timeout: 7000 })
      await page.bringToFront()
      await page.getByText(text, { exact: true }).waitFor({ timeout: 7000 })
      const sent = events.filter((e) => e.channel === channel)
      assert.isAbove(sent.length, 4)
      for (const event of sent) assert.deepEqual(event.payload, { changed: true })
      assert.lengthOf(editor.prompts, 1)
    } finally {
      off()
      stop()
    }
  })

  test('the search update opens the {selected} eligible story')
    .with([{ selected: 'newest' }, { selected: 'previous' }])
    .run(async ({ beyond: f, visit, route, editor }, { selected }) => {
      const author = await f.user()
      const earlier = fieldStory('north')
      const latest = fieldStory('south')
      await f.submit(author.token)
      editor.output = earlier
      const previous = await editor.run()
      await editor.due()
      const source = await f.submit(author.token, {
        summary: 'The latest search covered the field.',
      })
      editor.output = latest
      const current = await editor.run()
      const page = await visit(route('home'))
      const lead = page.getByRole('region', { name: 'How the search is going', exact: true })
      const daily = page.getByRole('region', { name: /^Daily read/ })
      const fallback = selected === 'previous'
      if (fallback) {
        const mod = await f.user('moderator', true)
        await page
          .locator('footer')
          .getByText(/Live · Last synced/)
          .waitFor({ timeout: 8000 })
        await f.moderate(mod.token, 'restrict', { oid: source })
        await lead
          .getByRole('heading', { name: earlier.title, exact: true })
          .waitFor({ timeout: 7000 })
        await page.assertNotExists(page.getByText(latest.title, { exact: true }))
      } else {
        await page.assertVisible(daily.getByRole('link', { name: earlier.title, exact: true }))
      }
      const story = fallback ? earlier : latest
      const other = fallback ? latest : earlier
      for (const section of [lead, daily]) {
        await page.assertVisible(section.getByRole('heading', { name: story.title, exact: true }))
        await page.assertVisible(section.getByText(story.subtitle, { exact: true }))
      }
      await lead.getByRole('link', { name: 'Read mission update', exact: true }).click()
      await page.assertPath(route('beyond.history'))
      await page.assertQueryString({ edition: fallback ? previous.body().id : current.body().id })
      await page.assertVisible(page.getByRole('heading', { name: story.title, exact: true }))
      await page.assertVisible(page.getByText(story.items[0].description, { exact: true }))
      await page.assertNotExists(page.getByText(other.title, { exact: true }))
      await page.assertNotExists(page.getByText(other.items[0].description, { exact: true }))
    })

  test('stories stay short while a report shows the measurement, inputs and preview', async ({
    beyond: f,
    visit,
    route,
    editor,
  }) => {
    const { token } = await f.user()
    const preview = {
      x: 22,
      y: 22,
      arcsecPerPixel: 0.26,
      pixels: Buffer.alloc(2304, 50).toString('base64'),
    }
    const oid = await f.submit(token, {
      inputs: [sample],
      observation: {
        ...sky,
        measurements: [{ ...position, flux: 1234.5, fluxError: 2, fluxUnit: 'nJy', preview }],
      },
    })
    const followup = 'A second look could settle the question.'
    editor.output = { ...edition(), subtitle: followup }
    await editor.run()
    const page = await visit(route('home'))
    const daily = page.getByRole('region', { name: /^Daily read/ })
    const lead = page.getByRole('region', { name: 'How the search is going', exact: true })
    await page.assertVisible(lead.getByRole('heading', { name: headline, exact: true }))
    await page.assertVisible(lead.getByText(followup, { exact: true }))
    await page.assertVisible(
      lead.getByRole('heading', { name: '1 Investigation completed', exact: true })
    )
    await page.assertVisible(daily.getByRole('heading', { name: headline, exact: true }))
    const story = page.getByRole('article').filter({
      has: page.getByRole('heading', { name: headline, exact: true }),
    })
    await page.assertVisible(story.getByTestId('story-cover'))
    await page.assertVisible(daily.getByText(followup, { exact: true }))
    // The rest unfolds in place, and nothing in it can be reached before that.
    await page.assertNotVisible(daily.getByText(description, { exact: true }))
    await daily.getByRole('button', { name: 'Read more', exact: true }).click()
    await page.assertVisible(daily.getByText(description, { exact: true }))
    await page.assertPath(route('home'))
    await daily.getByRole('button', { name: 'Show less', exact: true }).click()
    await page.assertNotVisible(daily.getByText(description, { exact: true }))
    await daily.getByRole('link', { name: 'All stories', exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: headline, exact: true }))
    await page.assertVisible(page.getByRole('heading', { name: title, exact: true }))
    await page.assertVisible(page.getByText(description, { exact: true }))
    await page.assertNotExists(story.getByRole('link'))
    await page.assertVisible(story.getByTestId('story-cover'))
    await page.getByRole('link', { name: 'Board', exact: true }).click()
    await page
      .getByRole('region', { name: 'Just finished', exact: true })
      .getByText('A different method separated blended sources.', { exact: true })
      .click()
    await page.waitForURL((url) => url.pathname.endsWith(oid))
    await page.assertVisible(page.getByRole('heading', { name: 'Measurements', exact: true }))
    await page.assertVisible(page.locator('.bn-preview canvas'))
    await page.assertVisible(page.getByText('Flux 1,234.5 ± 2 nJy', { exact: true }))
    await page.assertTextContains('.bn-preview figcaption', '0.26″ per pixel')
    await page.locator('summary').filter({ hasText: sample.source }).click()
    await page.assertVisible(page.getByText(sample.sha256, { exact: true }))
    await page.setViewportSize({ width: 320, height: 780 })
    await page.assertVisible(
      page.getByRole('heading', { name: 'Reproduce this work', exact: true })
    )
    await page.getByRole('link', { name: 'Board', exact: true }).click()
    await page.getByRole('searchbox', { name: 'Keywords', exact: true }).fill('blended')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('q') === 'blended')
    await page.assertVisible(
      page.getByText('A different method separated blended sources.', { exact: true })
    )
  })
})
