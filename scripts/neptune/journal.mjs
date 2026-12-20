import { appendFileSync, constants } from 'node:fs'
import { randomUUID } from 'node:crypto'

const readerId = /^[a-z][a-z0-9-]{0,31}$/

// Optional participant log. Only complete invocations count towards field coverage.
// Keep trial activity separate from shared claims and peer confirmations.
export function trial(log, reader, commitment, method, fields, execute) {
  if (!log && !reader) return execute()
  if (!log || !readerId.test(reader ?? ''))
    throw new Error('Set NEPTUNE_LOG and a lowercase NEPTUNE_READER together')
  const id = randomUUID()
  const record = (event, data) => {
    const row = { id, event, time: Date.now(), commitment, reader, method, fields, ...data }
    appendFileSync(log, JSON.stringify(row) + '\n', {
      mode: 0o600,
      flag:
        constants.O_CREAT |
        constants.O_APPEND |
        constants.O_WRONLY |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
    })
  }
  record('start')
  let result
  try {
    result = execute()
  } catch (error) {
    record('error')
    throw error
  }
  record('complete', { proposals: result.length })
  return result
}

function parseLine(line) {
  if (line.length > 1024) throw new Error('Oversized trial record')
  const row = JSON.parse(line)
  const batch = row?.fields
  if (
    typeof row?.id !== 'string' ||
    typeof row.reader !== 'string' ||
    !readerId.test(row.reader) ||
    typeof row.method !== 'string' ||
    !/^[a-f0-9]{64}$/.test(row.method) ||
    !Array.isArray(batch) ||
    !batch.length ||
    batch.length > 16 ||
    new Set(batch).size !== batch.length ||
    !batch.every((id) => typeof id === 'string') ||
    !(batch.every((id) => /^T0[1-3]$/.test(id)) || batch.every((id) => /^[A-H]0[1-8]$/.test(id))) ||
    (row.event === 'complete' &&
      (!Number.isInteger(row.proposals) || row.proposals < 0 || row.proposals > 3 * batch.length))
  )
    throw new Error('Invalid trial record')
  return row
}

export function audit(lines, commitment) {
  const people = new Map()
  const fields = new Map()
  const methods = new Set()
  const pending = new Map()
  const seen = new Set()
  let started = 0,
    completed = 0,
    errors = 0,
    visits = 0,
    repeated = 0
  for (const line of lines.split('\n')) {
    if (!line) continue
    const row = parseLine(line)
    if (row.commitment !== commitment) throw new Error('Log belongs to another run')
    const details = JSON.stringify([row.reader, row.method, row.fields])
    if (row.event === 'start') {
      if (seen.has(row.id)) throw new Error('Duplicate trial')
      seen.add(row.id)
      pending.set(row.id, details)
      started++
      continue
    }
    if (!['error', 'complete'].includes(row.event) || pending.get(row.id) !== details)
      throw new Error('Mismatched trial')
    pending.delete(row.id)
    if (row.event === 'error') errors++
    if (row.event !== 'complete') continue
    completed++
    if (!people.has(row.reader))
      people.set(row.reader, {
        practice: 0,
        sweeps: 0,
        visits: 0,
        fields: new Set(),
        methods: new Set(),
        proposals: 0,
      })
    const person = people.get(row.reader)
    person.methods.add(row.method)
    if (row.fields[0].startsWith('T')) {
      person.practice++
      continue
    }
    methods.add(row.method)
    person.sweeps++
    person.visits += row.fields.length
    person.proposals += row.proposals
    for (const field of row.fields) {
      visits++
      person.fields.add(field)
      if (!fields.has(field)) fields.set(field, { readers: new Set(), methods: new Set() })
      const pass = fields.get(field)
      pass.readers.add(row.reader)
      if (pass.methods.has(row.method)) repeated++
      pass.methods.add(row.method)
    }
  }
  const passes = Array.from(fields.values())
  return {
    started,
    completed,
    errors,
    incomplete: started - completed - errors,
    survey: {
      fields: fields.size,
      visits,
      projectVersions: methods.size,
      sameProjectRevisits: repeated,
      multipleReaders: passes.filter((p) => p.readers.size > 1).length,
      multipleProjects: passes.filter((p) => p.methods.size > 1).length,
    },
    readers: Array.from(people, ([reader, r]) => ({
      reader,
      practice: r.practice,
      sweeps: r.sweeps,
      visits: r.visits,
      projectVersions: r.methods.size,
      fields: r.fields.size,
      proposals: r.proposals,
    })),
  }
}
