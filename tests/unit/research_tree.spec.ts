import { test } from '@japa/runner'
import { readFileSync } from 'node:fs'
import { digest } from '#lib/protocol'
import ResearchTree, { attributes, researchLimits, researchPolicy } from '#lib/research_tree'
import { snapshot, pointer } from '#tests/helpers/research_tree'

const allowed = ['swarm.json', 'observation.json']

test.group('Research file policy', () => {
  test('matches the policy descriptor and shared WalGit fixtures', ({ assert }) => {
    assert.equal(
      researchPolicy.digest,
      '98f68b49d6ec3335c55ef11a8df775048701303ca772b81cb661e56329c20824'
    )
    assert.isFalse(ResearchTree.accepts({ ...researchPolicy, digest: digest('unknown') }))
    assert.throws(() => ResearchTree.describe('research/binary', Buffer.from([0xff])))
    assert.isFalse(snapshot({}).valid(allowed, { 'swarm.json': '{"bad":1}' }))
    assert.isFalse(snapshot({}).valid(allowed, { 'swarm.json': 'api_key = hidden-example-token' }))
  })

  const cases: [string, string, boolean][] = JSON.parse(
    readFileSync(new URL('../../walgit/research-tests.json', import.meta.url), 'utf8')
  )
  test('matches the shared WalGit case for {path}')
    .with(cases.map(([path, text, expected]) => ({ path, text, expected })))
    .run(({ assert }, { path, text, expected }) => {
      let valid = false
      try {
        valid = snapshot({ [path]: text }).valid(allowed)
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !['Invalid LFS pointer', 'Unsafe research text'].includes(error.message)
        )
          throw error
      }
      assert.equal(valid, expected, path)
    })

  test('rejects the path collision {first} and {second}')
    .with([
      { first: 'research/FILE', second: 'research/file' },
      { first: 'research/First/x', second: 'research/first/y' },
      { first: 'research/one', second: 'research/one/more' },
      { first: 'research/FIRST', second: 'research/first/y' },
    ])
    .run(({ assert }, { first, second }) => {
      assert.isFalse(snapshot({ [first]: 'abc', [second]: 'abc' }).valid(allowed))
    })

  test('rejects empty or unsorted trees and altered identity', ({ assert }) => {
    const original = snapshot({ 'data/field': pointer(7) })
    assert.isFalse(new ResearchTree([]).valid(allowed))
    assert.isFalse(new ResearchTree([...original.entries].reverse()).valid(allowed))
    const entry = original.entries.find((e) => e.lfs)!
    const id = original.identity
    entry.lfs!.size++
    assert.notEqual(original.identity, id)
    assert.isFalse(original.valid(allowed))
  })

  test('bounds all paths, inline bytes, pointer counts and sizes independently', ({ assert }) => {
    const path = 'research/' + 'x'.repeat(researchLimits.path - 9)
    const max = 't'.repeat(researchLimits.text)
    assert.isTrue(snapshot({ [path]: max }).valid(allowed))
    assert.isFalse(snapshot({ [path + 'x']: max }).valid(allowed))
    assert.isFalse(snapshot({ [path]: max + 't' }).valid(allowed))
    const many = (n: number, name: string, text: string) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [name + i, text]))
    const full = many(7, 'research/r', max)
    const room = researchLimits.text - Buffer.byteLength(attributes) - 2
    assert.isTrue(snapshot({ ...full, 'research/z': max.slice(0, room) }).valid(allowed))
    assert.isFalse(snapshot({ ...full, 'research/z': max.slice(0, room + 1) }).valid(allowed))
    assert.isTrue(snapshot(many(22, 'research/t', 'x')).valid(allowed))
    assert.isFalse(snapshot(many(23, 'research/t', 'x')).valid(allowed))
    const data = snapshot(many(4, 'data/x', pointer(researchLimits.object)))
    assert.isTrue(data.valid(allowed))
    assert.lengthOf(data.objects, 1)
    assert.isFalse(snapshot(many(5, 'data/x', pointer(7))).valid(allowed))
    assert.isFalse(snapshot({ 'data/a': pointer(1), 'data/b': pointer(2) }).valid(allowed))
    const deep = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => ['research/' + i + '/a/b/file', 'x'])
    )
    assert.isFalse(snapshot(deep).valid(allowed))
  })
})
