import { test, timeTravel } from '@japa/runner'
import { randomBytes, randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import { digest } from '#lib/protocol'
import Pilot, { api, record } from '#tests/helpers/pilot'
import Embeddings from '#tests/helpers/embeddings'

test.group('Pilot pages and device handoff', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('a suspended contributor can sign out without leaving approval details in history', async ({
    pilot: f,
    browserContext,
    client,
    visit,
    route,
    assert,
  }) => {
    const user = await f.user('private-device')
    const account = await User.findOrFail(user.owner)
    const challenge = digest(randomBytes(32).toString('hex'))
    const device = await client.post('/api/v1/devices').json({ challenge })
    device.assertStatus(200)
    await db.table('mission_suspensions').insert({ owner: user.owner, mission: 'tracklets' })
    await browserContext.loginAs(account)
    const page = await visit(route('authorize', { challenge }))
    await page.assertVisible(page.getByText('private-device@example.invalid', { exact: false }))
    await page.getByRole('link', { name: 'Tracklets', exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'Tracklets', exact: true }))
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await page.assertVisible(page.getByText('Signed out.', { exact: true }))
    await page.goBack()
    await page.goBack()
    await page.assertNotVisible(page.getByText('private-device@example.invalid', { exact: false }))
    const guest = await client.get(route('authorize', { challenge }))
    assert.notInclude(guest.text(), account.email)
  })

  test('a moderator explicitly approves a short-lived elevated device', async ({
    pilot: f,
    browserContext,
    client,
    visit,
    route,
  }) => {
    const mod = await f.user('moderator', true)
    await f.user('researcher')
    const verifier = randomBytes(32).toString('hex')
    const challenge = digest(verifier)
    const device = await client.post('/api/v1/devices').json({ challenge })
    device.assertStatus(200)
    await browserContext.loginAs(await User.findOrFail(mod.owner))
    const page = await visit(route('authorize', { challenge }))
    const optIn = page.getByRole('checkbox')
    await page.assertNotChecked(optIn)
    await optIn.check()
    await page.getByRole('button', { name: 'Approve device', exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'Device approved', exact: true }))
    const exchange = await client.post('/api/v1/tokens').json({ verifier })
    exchange.assertStatus(200)
    const result = await f.request(api + '/moderations', exchange.body().token, {
      handle: 'researcher',
      action: 'suspend',
      reason: 'Review evidence',
    })
    result.assertStatus(200)
    timeTravel('61 minutes')
    const expired = await f.request(api + '/explore', exchange.body().token)
    expired.assertStatus(401)
  })

  test('measured residuals and author scores stay distinct in both raw and displayed values', async ({
    pilot: f,
    assert,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    data.files['swarm.json'] = JSON.stringify({ ...record, kind: 'failure', score: 1234.125 })
    data.files['track.json'] = '{"ids":["a","b","c","x"]}'
    await f.publish(token, data)
    const page = await visit(route('tracklets'))
    const score = page.locator('data[value="1234.125"]')
    await page.assertVisible(score)
    assert.equal(await score.innerText(), '1,234.125')
    await page.assertVisible(
      page.getByText('Author’s unverified score · 1,234.125', { exact: true })
    )
    await page.assertVisible(page.getByText('Checker measurement · 1', { exact: true }))
    await page.assertVisible(page.locator('data[value="1"]'))
  })

  test('a visitor finds evidence by meaning across different wording', async ({
    pilot: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token, { complete: true })
    await f.publish(token, data)
    const unrelated = await f.grant(token)
    unrelated.data.files['swarm.json'] = JSON.stringify({
      ...record,
      summary: 'Unrelated observation',
    })
    await f.publish(token, unrelated.data)
    const pass = await f.internal('/internal/reconcile', {})
    pass.assertStatus(200)
    const page = await visit(route('tracklets'))
    const other = page.getByRole('link', { name: /Unrelated observation/ })
    await page.assertVisible(other)
    await page.getByLabel('Search records', { exact: true }).fill('speed')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.assertVisible(page.getByText('Clear search ×', { exact: true }))
    await page.assertVisible(page.getByRole('link', { name: /constant velocity/ }))
    await page.assertNotVisible(other)
  }).setup(() => new Embeddings().install())

  test('a researcher searches across branches, scrubs frames and claims from a phone', async ({
    pilot: f,
    assert,
    visit,
    route,
    browserContext,
  }) => {
    const author = await f.user('alice')
    const peer = await f.user('bob')
    const checker = await f.user('carol')
    const first = await f.grant(author.token)
    first.data.files['swarm.json'] = JSON.stringify({
      ...record,
      scope: 'toy-01',
      kind: 'failure',
      summary: 'Horizontal residual for x',
    })
    first.data.files['track.json'] = '{"ids":["a","b","c","x"]}'
    await f.publish(author.token, first.data)
    const next = await f.grant(peer.token)
    next.data.files['swarm.json'] = JSON.stringify({
      ...record,
      links: [{ relation: 'builds_on', target: first.data.tip, why: 'Check d instead.' }],
    })
    await f.publish(peer.token, next.data)
    await browserContext.loginAs(await User.findOrFail(checker.owner))
    const page = await visit(route('tracklets'))
    await page.assertVisible(page.getByRole('heading', { name: 'Tracklets', exact: true }))
    await page.assertVisible(page.getByText('→ Git parent', { exact: true }))
    await page.assertVisible(page.getByText('→ builds_on · Check d instead.', { exact: true }))
    await page.getByRole('slider').press('ArrowLeft')
    await page.assertVisible(page.getByLabel('Frame 2', { exact: true }))
    await page.getByLabel('Search records', { exact: true }).fill('horizontal')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.assertVisible(page.getByText('Checker · failed', { exact: true }))
    await page.getByText('↳ builds_on · Check d instead.', { exact: true }).click()
    await page.assertVisible(page.getByText('Checker · passed', { exact: true }))
    const preserved = new URL(page.url()).searchParams
    assert.equal(preserved.get('q'), 'horizontal')
    assert.equal(preserved.get('oid'), next.data.tip)
    assert.equal(preserved.get('offset'), '0')
    await page.getByText('→ builds_on · Check d instead.', { exact: true }).click()
    await page.assertVisible(page.getByText('Checker · failed', { exact: true }))
    assert.equal(new URL(page.url()).searchParams.get('q'), 'horizontal')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.isAtMost(
      await page.locator('body').evaluate((body) => (body as { scrollWidth: number }).scrollWidth),
      390
    )
    await page.getByRole('button', { name: 'Claim task', exact: true }).first().click()
    const notice = page.getByText('git swarm resume ', { exact: false })
    await page.assertVisible(notice)
    const message = await notice.innerText()
    const id = message.split(' ').at(-1)
    assert.isString(id)
    const handoff = await f.request(api + '/attempts/' + id + '/resume', checker.token, {})
    handoff.assertStatus(200)
    assert.equal(handoff.body().generation, 1)
    assert.isFalse(handoff.body().replayed)
    const retry = await f.request(api + '/attempts/' + id + '/resume', checker.token, {})
    retry.assertBodyContains({ id, generation: 1, replayed: true })
    const outsider = await f.request(api + '/attempts/' + id + '/resume', author.token, {})
    outsider.assertStatus(409)
  })

  test('Mosaic shows published evidence and resets draft edits to the received data', async ({
    pilot: f,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token, { slug: 'mosaic' })
    await f.publish(token, data)
    const page = await visit(route('mosaic'))
    await page.assertVisible(page.getByText('Checker measurement · 10', { exact: true }))
    const square = (pressed: boolean) =>
      page.getByRole('button', { name: 'Row 1, column 3', exact: true, pressed })
    await page.assertVisible(square(true))
    await square(true).click()
    await page.assertVisible(square(false))
    await page.assertVisible(page.getByText('Local draft', { exact: true }))
    await page.getByRole('button', { name: 'Reset', exact: true }).click()
    await page.assertVisible(page.getByText('Picture grid', { exact: true }))
    await page.assertVisible(square(true))
  })

  test('home reflects the current web session', async ({
    pilot: f,
    visit,
    route,
    browserContext,
  }) => {
    const { owner } = await f.user()
    const guest = await visit(route('home'))
    await guest.assertVisible(guest.getByRole('link', { name: 'Sign in', exact: true }))
    await browserContext.loginAs(await User.findOrFail(owner))
    const page = await visit(route('home'))
    await page.assertVisible(page.getByRole('button', { name: 'Sign out', exact: true }))
    await page.assertNotVisible(page.getByRole('link', { name: 'Sign in', exact: true }))
  })

  test('a device code needs browser approval, exchanges once and can be revoked', async ({
    pilot: f,
    client,
    visit,
    assert,
  }) => {
    const user = await f.user('device')
    const verifier = randomBytes(32).toString('hex')
    const challenge = digest(verifier)
    const device = await client.post('/api/v1/devices').json({ challenge })
    device.assertStatus(200)
    const exchange = () => client.post('/api/v1/tokens').json({ verifier })
    const pending = await exchange()
    pending.assertStatus(202)
    const account = await User.findOrFail(user.owner)
    account.password = randomBytes(24).toString('hex')
    const password = account.password
    await account.save()
    device.assertHeader('cache-control', 'no-store')
    const page = await visit(device.body().path)
    await page.getByLabel('Email', { exact: true }).fill(account.email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.assertVisible(page.getByText('device@example.invalid', { exact: false }))
    await page.assertNotVisible(page.getByRole('checkbox'))
    assert.notInclude(page.url(), verifier)
    await page.assertVisible(page.getByText(challenge.slice(0, 8), { exact: true }))
    await page.getByRole('button', { name: 'Approve device', exact: true }).click()
    await page.assertVisible(page.getByRole('heading', { name: 'Device approved', exact: true }))
    const approved = await exchange()
    approved.assertStatus(200)
    approved.assertHeader('cache-control', 'no-store')
    const token = approved.body().token
    const again = await exchange()
    again.assertStatus(410)
    const grant = await f.grant(token)
    const revoked = await client.delete('/api/v1/tokens/current').bearerToken(token)
    revoked.assertStatus(200)
    const refused = await f.request(api + '/explore', token)
    refused.assertStatus(401)
    const disallowed = await f.admit(grant.data)
    disallowed.assertStatus(403)
  })

  test('a moderator device stays a contributor when {reason}')
    .with([
      { reason: 'delegation is unchecked', optIn: false },
      { reason: 'the role changes before exchange', optIn: true },
    ])
    .run(async ({ pilot: f, client, browserContext, visit, route }, { optIn }) => {
      const mod = await f.user('moderator', true)
      await f.user('participant')
      const verifier = randomBytes(32).toString('hex')
      const challenge = digest(verifier)
      const device = await client.post('/api/v1/devices').json({ challenge })
      device.assertStatus(200)
      await browserContext.loginAs(await User.findOrFail(mod.owner))
      const page = await visit(route('authorize', { challenge }))
      if (optIn) await page.getByRole('checkbox').check()
      await page.getByRole('button', { name: 'Approve device', exact: true }).click()
      await page.assertVisible(page.getByRole('heading', { name: 'Device approved', exact: true }))
      if (optIn) await db.from('owners').where('id', mod.owner).update({ moderator: false })
      const exchange = await client.post('/api/v1/tokens').json({ verifier })
      exchange.assertStatus(200)
      if (optIn) await db.from('owners').where('id', mod.owner).update({ moderator: true })
      const visible = await f.request(api + '/explore', exchange.body().token)
      visible.assertStatus(200)
      const denied = await f.request(api + '/moderations', exchange.body().token, {
        handle: 'participant',
        action: 'suspend',
        reason: 'Review evidence',
      })
      denied.assertStatus(403)
    })

  test('a moderator losing access while the form is open cannot delegate', async ({
    pilot: f,
    client,
    browserContext,
    visit,
    route,
  }) => {
    const mod = await f.user('moderator', true)
    const verifier = randomBytes(32).toString('hex')
    const challenge = digest(verifier)
    const device = await client.post('/api/v1/devices').json({ challenge })
    device.assertStatus(200)
    await browserContext.loginAs(await User.findOrFail(mod.owner))
    const page = await visit(route('authorize', { challenge }))
    await page.getByRole('checkbox').check()
    await db.from('owners').where('id', mod.owner).update({ moderator: false })
    await page.getByRole('button', { name: 'Approve device', exact: true }).click()
    await page.assertVisible(
      page.getByText('Moderation access is no longer available.', { exact: true })
    )
    await page.assertNotVisible(page.getByRole('checkbox'))
    const waiting = await client.post('/api/v1/tokens').json({ verifier })
    waiting.assertStatus(202)
  })

  test('a device code expires {when}')
    .with([
      { when: 'before opening the page', open: false },
      { when: 'after opening the page', open: true },
    ])
    .run(async ({ pilot: f, client, browserContext, visit, route }, { open }) => {
      const { owner } = await f.user()
      const verifier = randomBytes(32).toString('hex')
      const challenge = digest(verifier)
      const device = await client.post('/api/v1/devices').json({ challenge })
      device.assertStatus(200)
      await browserContext.loginAs(await User.findOrFail(owner))
      const url = route('authorize', { challenge })
      const pending = open ? await visit(url) : null
      if (pending)
        await pending.assertVisible(
          pending.getByRole('button', { name: 'Approve device', exact: true })
        )
      await db
        .from('device_logins')
        .where({ challenge })
        .update({ expires_at: new Date(0) })
      const page = pending ?? (await visit(url))
      if (pending) await page.getByRole('button', { name: 'Approve device', exact: true }).click()
      await page.assertVisible(page.getByRole('heading', { name: 'Code unavailable', exact: true }))
      const denied = await client.post('/api/v1/tokens').json({ verifier })
      denied.assertStatus(410)
    })

  test('a mission disabled after opening a task returns the user to the home page', async ({
    pilot: f,
    visit,
    browserContext,
    route,
  }) => {
    const { token } = await f.user('contributor')
    const { owner } = await f.user('reader')
    const { data } = await f.grant(token)
    await f.publish(token, data)
    await browserContext.loginAs(await User.findOrFail(owner))
    const page = await visit(route('tracklets'))
    const claim = page.getByRole('button', { name: 'Claim task', exact: true })
    await page.assertVisible(claim)
    await db.from('missions').where('slug', 'tracklets').update({ enabled: false })
    await claim.click()
    await page.assertVisible(
      page.getByText('This operation is no longer available.', { exact: true })
    )
    await page.assertPath(route('home'))
  })

  test('source and follow-on pages retain independent offsets on the selected record', async ({
    pilot: f,
    assert,
    visit,
    route,
  }) => {
    const { token } = await f.user()
    const sources: string[] = []
    for (let i = 0; i < 9; i++) {
      const { data } = await f.grant(token, { complete: true })
      await f.publish(token, data)
      sources.push(data.tip)
    }
    const root = await f.grant(token, { complete: true })
    root.data.files['swarm.json'] = JSON.stringify({
      ...record,
      links: sources.sort().map((target, index) => ({
        target,
        relation: 'builds_on',
        why: 'Input ' + index,
      })),
    })
    await f.publish(token, root.data)
    for (let i = 0; i < 9; i++) {
      const { data } = await f.grant(token, { complete: true })
      data.files['swarm.json'] = JSON.stringify({
        ...record,
        links: [{ target: root.data.tip, relation: 'builds_on', why: 'Reuse ' + i }],
      })
      await f.publish(token, data)
    }
    const page = await visit(route('tracklets') + '?oid=' + root.data.tip)
    const click = (name: string) => page.getByRole('link', { name, exact: true }).click()
    const query = () => new URL(page.url()).searchParams
    await page.assertVisible(page.getByText('→ builds_on · Input 0', { exact: true }))
    await click('More sources →')
    await page.assertVisible(page.getByText('→ builds_on · Input 8', { exact: true }))
    assert.equal(query().get('links'), '8')
    await click('More follow-ons →')
    await page.assertVisible(page.getByText('↳ builds_on · Reuse 0', { exact: true }))
    await page.assertVisible(page.getByText('→ builds_on · Input 8', { exact: true }))
    assert.equal(query().get('backlinks'), '8')
    assert.equal(query().get('links'), '8')
    assert.equal(query().get('oid'), root.data.tip)
    await click('First links')
    await page.assertVisible(page.getByText('→ builds_on · Input 0', { exact: true }))
    await page.assertVisible(page.getByText('↳ builds_on · Reuse 8', { exact: true }))
    assert.equal(query().get('oid'), root.data.tip)
  }).timeout(30000)

  test('Mosaic starts with an empty interactive grid before the first publication', async ({
    visit,
    route,
    assert,
  }) => {
    const page = await visit(route('mosaic'))
    await page.assertVisible(
      page.getByRole('heading', { name: 'Start from the seed', exact: true })
    )
    const empty = page.getByRole('button', { name: /^Row [1-5], column [1-5]$/, pressed: false })
    await page.assertVisible(empty.first())
    assert.equal(await empty.count(), 25)
    await page.getByRole('button', { name: 'Row 1, column 1', exact: true }).click()
    await page.assertVisible(page.getByText('Local draft', { exact: true }))
    assert.equal(await empty.count(), 24)
  })

  test('Tracklets totals exclude a disputed track and its direct dependent', async ({
    pilot: f,
    visit,
    route,
    assert,
  }) => {
    const author = await f.user('alice')
    const peer = await f.user('bob')
    const source = await f.grant(author.token, { complete: true })
    await f.publish(author.token, source.data)
    const board = await f.request(api + '/explore', peer.token)
    const task = board.body().tasks[0]
    assert.equal(task.rule, 'replicate')
    const claim = await f.request(api + '/tasks/' + task.id + '/claims', peer.token, {
      key: randomUUID(),
      intent: 'Verify motion',
    })
    claim.assertStatus(200)
    const verification = await f.grant(peer.token, { attempt: claim.body(), complete: true })
    const link = (relation: string) => ({
      relation,
      target: source.data.tip,
      why: 'Check the second difference.',
    })
    verification.data.files['swarm.json'] = JSON.stringify({
      ...record,
      kind: 'verification',
      links: [link('verifies')],
    })
    await f.publish(peer.token, verification.data)
    for (const prefix of ['p', 'q']) {
      const { data } = await f.grant(author.token, { complete: true })
      data.files['swarm.json'] = JSON.stringify({
        ...record,
        scope: 'field-01',
        links: prefix === 'p' ? [link('builds_on')] : [],
      })
      data.files['track.json'] = JSON.stringify({ ids: [0, 1, 2, 3].map((i) => prefix + i) })
      await f.publish(author.token, data)
    }
    const page = await visit(route('tracklets'))
    const counts = page.locator('dl')
    await page.assertVisible(counts.getByText('1 / 3', { exact: true }))
    await page.assertVisible(counts.getByText('3', { exact: true }))
    const dispute = await f.grant(peer.token, { complete: true })
    dispute.data.files['swarm.json'] = JSON.stringify({
      ...record,
      kind: 'dispute',
      links: [link('refutes')],
    })
    await f.publish(peer.token, dispute.data)
    await page.reload()
    await page.assertVisible(counts.getByText('0 / 1', { exact: true }))
    await page.assertVisible(counts.getByText('1', { exact: true }))
  })
})
