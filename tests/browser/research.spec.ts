import { test } from '@japa/runner'
import swarm from '#config/swarm'
import ResearchPilot, { root, match } from '#tests/helpers/research'

test.group('Beyond Neptune', (group) => {
  group.each.setup(async ({ context }) => {
    context.research = new ResearchPilot(context.client)
    return context.research.setup()
  })
  test('the mission menu opens the research board when enabled', async ({
    visit,
    route,
    assert,
  }) => {
    const page = await visit(route('home'))
    const menu = page.getByRole('navigation', { name: 'Missions', exact: true })
    const link = menu.getByRole('link', { name: 'Beyond Neptune', exact: true })
    await link.click()
    await page.waitForURL((url) => url.pathname === route('neptune'))
    await page.assertVisible(page.getByRole('heading', { name: 'Beyond Neptune', exact: true }))
    await page.assertVisible(page.getByText('Develop', { exact: true }))
    assert.include(await page.title(), 'Beyond Neptune')
    assert.equal(await link.getAttribute('aria-current'), 'page')
  })

  test('the home page omits the local mission when disabled', async ({ visit, route, assert }) => {
    const previous = swarm.research
    try {
      swarm.research = false
      const page = await visit(route('home'))
      await page.assertVisible(page.getByRole('heading', { name: 'OpenSwarm', exact: true }))
      assert.equal(await page.getByRole('link', { name: /Beyond Neptune/ }).count(), 0)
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
    await f.start(second.token, root, 'explore')
    const page = await visit(route('neptune'))
    await page.assertVisible(page.getByRole('heading', { name: 'Beyond Neptune', exact: true }))
    await page.assertVisible(page.getByText('Confirmed · 1', { exact: false }))
    for (const [name, status] of [
      ['Identify small icy bodies', '1 confirmed'],
      ['Trace dwarf planets', '1 confirmed'],
      ['Investigate Planet Nine', 'Unknown'],
    ]) {
      const objective = page.getByRole('group', { name, exact: true })
      await page.assertVisible(objective.getByText(status, { exact: true }))
    }
    await page.getByRole('link', { name: 'dwarf-02 · Observation', exact: false }).click()
    await page.waitForURL((url) => url.searchParams.get('oid') === oid)
    await page.assertVisible(page.getByText('1 independent check', { exact: false }))
    await page.assertVisible(page.getByRole('heading', { name: 'Research files', exact: true }))
    await page.assertVisible(page.getByText('observation.json', { exact: true }).first())
    await page.getByRole('link', { name: 'Reproduction ↗', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('oid') === reproduction)
    await page.assertVisible(page.getByText('verifies · Same catalogue inputs.', { exact: false }))
    await page.assertNotVisible(page.getByText('Claim task', { exact: true }))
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
      await page.assertVisible(page.getByText('Free choice', { exact: true }))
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
    await page.assertVisible(page.getByText('Candidates · 1', { exact: false }))
    await page.assertNotVisible(page.getByRole('link', { name: 'Reproduction ↗', exact: true }))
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
    const data = await f.prepareResearch(token, root, {}, undefined, true, files)
    await f.publish(token, data)
    const page = await visit(route('neptune'))
    await page.getByRole('link', { name: 'More files', exact: false }).click()
    await page.assertVisible(page.getByText('research/step-10.py', { exact: true }))
    const file = page.getByRole('listitem').filter({ hasText: 'research/step-10.py' })
    await page.assertVisible(file.getByTitle('8 bytes', { exact: true }))
    const small = page.getByRole('listitem').filter({ hasText: 'research/step-09.py' })
    await page.assertVisible(small.getByTitle('1 byte', { exact: true }))
    await file.getByText('SHA-256 and retrieval command', { exact: true }).click()
    await page.assertVisible(
      file.getByText('git show ' + data.tip + ':research/step-10.py', { exact: true })
    )
    await page.getByRole('link', { name: 'First files', exact: true }).click()
    await page.assertVisible(page.getByText('research/step-00.py', { exact: true }))
  })
})
