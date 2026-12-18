import { parseArgs } from 'node:util'

const repeated = { type: 'string', multiple: true, default: [] }
const actions = {
  post: 'result',
  note: 'hypothesis',
  failure: 'failure',
  verify: 'verification',
  correct: 'correction',
  dispute: 'dispute',
}

export function text(value, limit, field) {
  const clean = value?.trim()
  if (!clean || clean.length > limit || /[\p{Cc}\p{Cs}]/u.test(clean)) {
    throw new Error(`Expected one line for ${field}, up to ${limit} characters`)
  }
  return clean
}

export function oid(value) {
  if (!/^[0-9a-f]{40}$/.test(value)) throw new Error('Use a full lowercase OID')
  return value
}

// --uses OID --why explanation is repeatable. Keep every cited dependency distinct
// from the parent, including when both identify the same contribution.
export function publication(action, args) {
  if (!Object.hasOwn(actions, action)) throw new Error('Unknown lab command. See lab help')
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      complete: { type: 'boolean' },
      title: { type: 'string' },
      difference: { type: 'string' },
      test: { type: 'string' },
      tests: { type: 'string' },
      tag: repeated,
      uses: repeated,
      why: repeated,
      reason: { type: 'string' },
      source: { type: 'string' },
    },
  })
  const relation = { correct: 'corrects', dispute: 'refutes', verify: 'verifies' }[action]
  const target = relation ? oid(positionals.shift()) : undefined
  const source = ['post', 'verify'].includes(action) ? positionals.shift() : values.source
  if (values.source && !['correct', 'failure', 'dispute'].includes(action)) {
    throw new Error('Only correct, failure and dispute accept --source')
  }
  if (['post', 'verify'].includes(action) && !source) throw new Error('Expected codec path')
  if (positionals.length !== 1) throw new Error('Expected one quoted summary')
  const proposal = values.difference !== undefined || values.test !== undefined
  if (proposal && action !== 'note') throw new Error('Only notes can propose a hypothesis')
  if (values.tests !== undefined && !['post', 'failure'].includes(action))
    throw new Error('Only results and failures can test a hypothesis')
  if (values.why.length !== values.uses.length || (!relation && !values.tests && values.reason)) {
    throw new Error('Supply one --why per --uses and --reason only for the target')
  }
  const reasons = new Set()
  const link = (type, id, reason) => {
    const why = text(reason, 160, 'source rationale')
    const key = why
      .toLowerCase()
      .replace(/[\s.]+/gu, ' ')
      .trim()
    if (reasons.has(key) || key === 'used the cited experiment in designing this trial') {
      throw new Error('Explain what changed because of each source separately')
    }
    reasons.add(key)
    return { relation: type, target: oid(id), why }
  }
  const links = values.uses.map((id, i) => link('builds_on', id, values.why[i]))
  if (values.tests !== undefined) links.push(link('tests', values.tests, values.reason))
  if (relation) links.push(link(relation, target, values.reason))
  if (links.length > 16 || new Set(values.uses).size !== values.uses.length) {
    throw new Error('Up to 16 unique links')
  }
  if (action === 'note' && (!proposal || values.uses.length === 0)) {
    throw new Error('Research notes require --difference, --test and --uses OID --why explanation')
  }
  const tags = values.tag
  if (
    tags.length > 8 ||
    tags.some((tag) => !/^[a-z0-9-]{1,32}$/.test(tag)) ||
    new Set(tags).size !== tags.length
  ) {
    throw new Error('Supply up to eight distinct lowercase method tags')
  }
  return {
    source,
    complete: values.complete ?? false,
    verify: action === 'verify' ? target : undefined,
    record: {
      v: 1,
      scope: 'sensors',
      kind: actions[action],
      metadata: proposal
        ? {
            difference: text(values.difference, 480, 'difference'),
            test: text(values.test, 480, 'test'),
          }
        : undefined,
      title: values.title && text(values.title, 120, 'title'),
      summary: text(positionals[0], 480, 'summary'),
      tags,
      links,
    },
  }
}
