import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import type BeyondPilot from '#tests/helpers/beyond'
import { mission } from '#tests/helpers/beyond'
import type { OpenChecks } from '#types/discovery'

// Fix the reader and event sequence so the same five IDs compete for four
// places on every HTTP read. At equal weights C gets the last place ahead of E.
const agent = '00000000-0000-4000-8000-000000000036'
export const incumbent = 'c'.repeat(40)
export const challenger = 'e'.repeat(40)

export async function checklist(f: BeyondPilot, ownClaim = false) {
  const author = await f.user()
  const reader = await f.user('reader')
  await db.table('agents').insert({ id: agent, owner: reader.owner, name: 'cli' })
  const credential = await User.accessTokens.create(
    await User.findOrFail(reader.owner),
    ['contribute'],
    {
      name: agent,
      expiresIn: '1 hour',
    }
  )
  const token = credential.value!.release()
  const scope = 'planet-nine'
  const contribution = {
    mission,
    scope,
    kind: 'result',
    types: ['analysis'],
    summary: 'Check the orbit.',
  }
  const report = { mission, version: 1, exposures: [], independent: false, viable: true }
  const ids = Array.from('abcde', (digit) => digit.repeat(40))
  await db.table('contributions').multiInsert(
    ids.map((oid) => ({
      ...contribution,
      oid,
      owner: ownClaim && oid === incumbent ? reader.owner : author.owner,
    }))
  )
  await db.table('beyond_reports').multiInsert(
    ids.map((oid) => ({
      ...report,
      oid,
      claim: oid,
      content_key: oid,
      subject: 'Orbit ' + oid[0],
      category: 'orbital-hypothesis',
      conclusion: 'pattern',
      requirements: ['H1', 'H2'],
      status: 'Investigating',
    }))
  )

  return {
    async preview() {
      const { research } = await f.board(token)
      const checks: OpenChecks[] = research.openChecks
      return checks.map((row) => row.source)
    },
    async finding(
      rank: number,
      { own = false, visible = true, outcome = 'supports', days = 0 } = {}
    ) {
      const oid = String(rank).padStart(40, '0')
      const time = new Date(Date.now() - days * 86400000 - rank * 60000)
      await db.table('contributions').insert({
        ...contribution,
        oid,
        owner: own ? reader.owner : author.owner,
        visible,
        created_at: time,
      })
      await db.table('beyond_reports').insert({
        ...report,
        oid,
        content_key: oid,
        claim: challenger,
        evidence: challenger,
        item: 'H2',
        requirements: [],
        outcome,
        finding_at: time,
      })
      return oid
    },
    async lease(base: string | null, tip = base) {
      const [attempt] = await db
        .table('attempts')
        .insert({
          mission,
          scope,
          owner: author.owner,
          agent: author.agent,
          request_key: randomUUID(),
          base,
          tip,
          generation: 1,
          intent: 'Check the orbit',
          activity: 'develop',
          expires_at: new Date(Date.now() + 300000),
        })
        .returning('id')
      return () =>
        db
          .from('attempts')
          .where({ mission, id: attempt.id })
          .update({ expires_at: new Date(0) })
    },
  }
}
