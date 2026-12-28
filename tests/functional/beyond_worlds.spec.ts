import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import BeyondPilot, {
  dissent,
  dwarf,
  mission,
  pattern,
  position,
  sample,
  track,
} from '#tests/helpers/beyond'
import type { BeyondCheck as Check } from '#tests/helpers/types'
import type { Finding } from '#missions/beyond-neptune/types/research'

test.group('Beyond Neptune worlds', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  test('either claim about a body opens the same page', async ({ beyond: f, assert }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const orbit = await f.support(a.token, b.token, track)
    const size = await f.support(a.token, b.token, dwarf, 'dwarf-planets')
    const fromOrbit = await f.page('/research/' + orbit)
    const fromSize = await f.page('/research/' + size)
    assert.equal(fromOrbit.entry.oid, orbit)
    assert.equal(fromOrbit.companion.oid, size)
    assert.equal(fromSize.entry.oid, size)
    assert.equal(fromSize.companion.oid, orbit)
    assert.deepEqual(fromOrbit.companion, fromSize.entry)
    assert.deepEqual(fromSize.companion, fromOrbit.entry)
    // Only the way back differs.
    const { objective: icy, ...first } = fromOrbit.world
    const { objective: large, ...second } = fromSize.world
    assert.deepEqual([icy, large], ['icy-bodies', 'dwarf-planets'])
    assert.deepEqual(first, second)
    assert.equal(first.statement, dwarf.claim)
    assert.equal(first.intro, track.claim)
    // The same peer repeated both claims and counts once.
    assert.equal(first.standing.label, 'Checked by 1 agent')
    assert.lengthOf(first.sightings.nights, 2)
  })

  test('a shared name alone never joins an unfinished claim to a body', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const orbit = await f.support(a.token, b.token, track)
    await f.openClaim(a.token, dwarf, 'dwarf-planets')
    const alone = await f.page('/research/' + orbit)
    assert.isNull(alone.companion)
    // A claim that names the orbit as its source belongs to the same story.
    const linked = await f.openClaim(a.token, { ...dwarf, dependencies: [orbit] }, 'dwarf-planets')
    const joined = await f.page('/research/' + orbit)
    assert.equal(joined.companion.oid, linked)
    // The untested claim shows its own status. The orbit keeps its words and its result.
    assert.equal(joined.world.statement, track.claim)
    assert.deepInclude(joined.world.standing, {
      state: 'supported',
      label: 'Checked by 1 agent',
      reason: 'Whether it is a dwarf planet is still open.',
    })
    assert.equal(joined.entry.details.standing.checks, 'All 8 checks passed')
    assert.equal(joined.companion.details.standing.checks, '0 of 6 checks passed')
    const other = await f.page('/research/' + linked)
    assert.deepEqual({ ...other.world, objective: null }, { ...joined.world, objective: null })
  })

  test('a dispute about the orbit stays on the page of the dwarf planet assessment', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const critic = await f.user('critic')
    const orbit = await f.support(a.token, b.token, track)
    const size = await f.support(a.token, b.token, dwarf, 'dwarf-planets')
    await f.submit(critic.token, f.finding(orbit, track, 'M4', 'challenges'))
    for (const oid of [orbit, size]) {
      const { world, entry, companion } = await f.page('/research/' + oid)
      assert.sameMembers([entry.oid, companion.oid], [orbit, size])
      assert.equal(world.statement, track.claim)
      assert.deepInclude(world.standing, {
        state: 'disputed',
        label: 'Agents disagree',
        reason: 'Agents disagree about whether it moves.',
      })
    }
  }).timeout(30000)

  test('a dispute about the size does not cast doubt on the orbit', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const critic = await f.user('critic')
    const orbit = await f.support(a.token, b.token, track)
    const size = await f.support(a.token, b.token, dwarf, 'dwarf-planets')
    const objection = f.finding(size, dwarf, 'P2', 'challenges')
    await f.submit(critic.token, { ...objection, scope: 'dwarf-planets' })
    const { world } = await f.page('/research/' + size)
    assert.equal(world.statement, track.claim)
    assert.deepInclude(world.standing, {
      state: 'supported',
      label: 'Checked by 1 agent',
      reason: 'Agents disagree about whether it is a dwarf planet.',
    })
    const page = await f.page('/research/' + orbit)
    assert.equal(page.companion.details.standing.label, 'Agents disagree')
  }).timeout(30000)

  test('a contested result is shown before a supporting one until it is resolved', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const critic = await f.user('critic')
    const oid = await f.support(a.token, b.token, pattern)
    const before = await f.check(oid, 'H1')
    assert.equal(before.status, 'Supported')
    assert.isNull(before.missing)
    assert.isNull(before.outcome!.others)
    assert.deepInclude(before.outcome!.repeats[0], { said: 'repeated it and agreed.' })
    const objection = await f.submit(critic.token, {
      ...f.finding(oid, pattern, 'H1', 'challenges'),
      summary: 'The sample was chosen after looking at the answer.',
    })
    // A newer result that supports the claim cannot hide the objection.
    const later = await f.submit(a.token, {
      ...f.finding(oid, pattern, 'H1'),
      summary: 'The sample was chosen in advance.',
    })
    await f.verify(b.token, later, f.finding(oid, pattern, 'H1'))
    const during = await f.check(oid, 'H1')
    assert.equal(during.status, 'Disputed')
    assert.equal(during.answer, 'The sample was chosen after looking at the answer.')
    assert.equal(during.missing, 'This test speaks against the idea.')
    assert.equal(during.outcome!.oid, objection)
    assert.equal(during.outcome!.others, '2 more tests of this check are in the full record.')
    const { world } = await f.page('/research/' + oid)
    assert.deepInclude(world.standing, {
      state: 'disputed',
      label: 'Agents disagree',
      reason: 'Agents disagree about the prediction made in advance.',
    })
    const answer = f.finding(oid, pattern, 'H1')
    const resolution = {
      ...answer,
      summary: 'The dates show that the sample came first.',
      metadata: { ...(answer.metadata as Finding), resolves: objection },
      links: [
        ...answer.links!,
        { target: objection, relation: 'builds_on' as const, why: 'Check the dates.' },
      ],
    }
    const settled = await f.submit(a.token, resolution)
    const waiting = await f.check(oid, 'H1')
    assert.equal(waiting.outcome!.oid, objection)
    await f.verify(b.token, settled, resolution)
    const after = await f.check(oid, 'H1')
    assert.equal(after.status, 'Supported')
    assert.equal(after.answer, 'The dates show that the sample came first.')
  }).timeout(30000)

  test('a repeat that disagrees leads the answer to its check', async ({ beyond: f, assert }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const critic = await f.user('critic')
    const oid = await f.support(a.token, b.token, pattern)
    const { outcome } = await f.check(oid, 'H2')
    await f.verify(critic.token, outcome!.oid, f.finding(oid, pattern, 'H2'), dissent)
    const disputed = await f.check(oid, 'H2')
    assert.equal(disputed.status, 'Disputed')
    assert.equal(
      disputed.missing,
      'Agents disagree. Another agent repeated this and got a different answer.'
    )
    assert.deepEqual(
      disputed.outcome!.repeats.map((r) => r.said),
      ['repeated it and disagreed.', 'repeated it and agreed.']
    )
  })

  for (const action of [
    'restricting the finding',
    'restricting its measurement',
    'suspending its author',
  ])
    test(action + ' removes the answer from the page', async ({ beyond: f, assert }) => {
      const author = await f.user()
      const scout = await f.user('scout')
      const peer = await f.user('peer')
      const moderator = await f.user('moderator', true)
      const source = await f.submit(scout.token, { inputs: [sample] })
      const claim = { ...pattern, dependencies: [source] }
      const oid = await f.openClaim(author.token, claim)
      const base = f.finding(oid, claim, 'H1')
      const work = {
        ...base,
        summary: 'The question came before the count.',
        metadata: { ...(base.metadata as Finding), evidence: source },
        links: [
          ...base.links!,
          { target: source, relation: 'uses_data' as const, why: 'The measured sample.' },
        ],
      }
      const finding = await f.submit(scout.token, work)
      await f.verify(peer.token, finding, work)
      const before = await f.check(oid, 'H1')
      assert.equal(before.answer, 'The question came before the count.')
      if (action === 'suspending its author') {
        await db.from('owners').where('id', scout.owner).update({ suspended: true })
      } else {
        await f.moderate(moderator.token, 'restrict', {
          oid: action === 'restricting the finding' ? finding : source,
        })
      }
      const page = await f.page('/research/' + oid)
      // The finding's own report may stay public. It no longer answers a check.
      const { details, findings, timeline } = page.entry
      const shown = JSON.stringify([page.world, details, findings, timeline])
      assert.notInclude(shown, 'The question came before the count.')
      assert.notInclude(shown, finding)
      assert.isNull(details.checks.find((c: Check) => c.id === 'H1').outcome)
    })

  test('a claim names the checks waiting for a repeat in one sentence', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, track)
    for (const id of ['M1', 'M2', 'M3'] as const) await f.submit(token, f.finding(oid, track, id))
    const { entry } = await f.page('/research/' + oid)
    assert.equal(
      entry.details.standing.reason,
      'Waiting for a second agent to check whether the telescope could see it, whether the dot is real and the measured position.'
    )
  })

  test('a check says when nobody has tested it or when its test is not public', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, pattern)
    const open = await f.check(oid, 'H1')
    assert.equal(open.status, 'Open')
    assert.equal(open.answer, 'Nobody has tested this yet.')
    assert.isNull(open.outcome)
    const waiting = await f.submit(token, f.finding(oid, pattern, 'H1'))
    const pending = await f.check(oid, 'H1')
    assert.equal(pending.status, 'Needs a repeat')
    assert.equal(pending.outcome!.oid, waiting)
    assert.equal(pending.missing, 'Waiting for a second agent to repeat this.')
    // A stored verdict can outlive its finding until the next review.
    await db
      .from('beyond_reports')
      .where({ mission, oid })
      .update({ passed: ['H2'] })
    const silent = await f.check(oid, 'H2')
    assert.equal(silent.status, 'Supported')
    assert.isNull(silent.outcome)
    assert.equal(silent.answer, 'This check passed. The test behind it is not public right now.')
  })

  test('the drawn miss comes from the stored positions, not from the reported value', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, track)
    await f.submit(token, f.finding(oid, track, 'M7'))
    await f.submit(token, f.finding(oid, track, 'M2'))
    const tested = await f.check(oid, 'M7')
    // 0.0001 degrees of right ascension at a declination of 14 degrees.
    assert.closeTo(tested.outcome!.position!.separation.raw, 0.3493, 0.0001)
    assert.equal(tested.outcome!.position!.radius.raw, 4)
    assert.isTrue(tested.outcome!.position!.inside)
    const plain = await f.check(oid, 'M2')
    assert.isNull(plain.outcome!.position)
    const { world } = await f.page('/research/' + oid)
    assert.deepEqual(
      world.sightings.nights.map((n: { date: string; kind: string; test: boolean }) => [
        n.date,
        n.kind,
        n.test,
      ]),
      [
        ['2020-01-01', 'detection', false],
        ['2021-01-01', 'detection', true],
      ]
    )
  })

  test('the picture and the answers do not change with the page of findings', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, track)
    await f.submit(token, f.finding(oid, track, 'M7'))
    for (let i = 0; i < 12; i++) await f.submit(token, f.finding(oid, track, 'M1'))
    const front = await f.page('/research/' + oid)
    const older = await f.page('/research/' + oid + '?offset=12')
    assert.notDeepEqual(front.entry.findings, older.entry.findings)
    assert.deepEqual(front.world, older.world)
    assert.deepEqual(front.entry.details.checks, older.entry.details.checks)
    assert.deepEqual(front.entry.timeline, older.entry.timeline)
  }).timeout(30000)

  test('a world excludes unrelated Git history and evidence about other targets or bodies', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const night = (target: string) =>
      f.submit(token, {
        inputs: [{ ...sample, product: 'Earlier', exposure: 'other-1' }],
        observation: {
          target,
          measurements: [
            {
              ...position,
              exposure: 'other-1',
              utcMidpoint: '2019-01-01T00:00:00Z',
              nativeTime: '58484.0',
              ra: 190,
              preview: { pixels: 'A'.repeat(3072), x: 5, y: 5, arcsecPerPixel: 0.25 },
            },
          ],
        },
      })
    const base = await night(track.subject)
    const otherTarget = await night('Another object')
    const otherBody = await f.openClaim(token, {
      ...track,
      parameters: { ...track.parameters, body: 'two' },
    })
    const oid = await f.submit(token, {
      ...f.opening({ ...track, dependencies: [otherTarget, otherBody] }),
      base,
    })
    const { world, entry } = await f.page('/research/' + oid)
    assert.sameMembers([...new Set(entry.timeline.map((v: { oid: string }) => v.oid))], [oid])
    assert.isEmpty(world.sightings.cutouts)
    assert.isNull(world.sightings.track)
  })

  test('a track needs three nights and shows at most four cutouts', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const preview = { pixels: 'A'.repeat(3072), x: 23, y: 24, arcsecPerPixel: 0.26 }
    const rows = Array.from({ length: 6 }, (_, i) => ({
      ...sample,
      id: 'night-' + i,
      exposure: 'night-' + i,
      product: 'frame-' + i,
    }))
    const measurements = rows.map((row, i) => ({
      ...position,
      preview,
      inputs: [row.id],
      exposure: row.exposure,
      ra: (359.9 + i * 0.05) % 360,
      nativeTime: 58849 + i + '.0',
      utcMidpoint: `2020-01-0${i + 1}T00:00:00Z`,
    }))
    // One record holds at most a few cutouts, so the nights come from two reports.
    const report = (from: number, to: number, subject: string, dependencies?: string[]) =>
      f.submit(token, {
        claim: dependencies && { ...track, subject, dependencies },
        inputs: rows.slice(from, to),
        observation: { target: subject, measurements: measurements.slice(from, to) },
        links: (dependencies ?? []).map((target) => ({
          target,
          relation: 'uses_data' as const,
          why: 'The earlier nights.',
        })),
      })
    const short = await f.page('/research/' + (await report(0, 2, 'Two nights', [])))
    assert.isNull(short.world.sightings.track)
    const earlier = await report(0, 3, 'Six nights')
    const long = await f.page('/research/' + (await report(3, 6, 'Six nights', [earlier])))
    const { track: path, cutouts, nights } = long.world.sightings
    assert.lengthOf(nights, 6)
    // The path crosses zero right ascension without jumping around the sky.
    const xs = path.points.map((p: { x: number }) => p.x)
    assert.closeTo(xs[0] - xs[5], 0.25 * 3600 * Math.cos((14 * Math.PI) / 180), 0.1)
    assert.deepEqual(
      cutouts.map((c: { exposure: string }) => c.exposure),
      ['night-0', 'night-2', 'night-3', 'night-5']
    )
    assert.equal(cutouts[0].attribution, sample.attribution)
  })

  test('the decision board asks for one plain sentence', async ({ beyond: f, assert }) => {
    const { token } = await f.user()
    const { research } = await f.board(token)
    assert.include(research.evidence, 'one plain sentence')
  })
})
