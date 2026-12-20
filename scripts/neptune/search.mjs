#!/usr/bin/env node
// This entire program ships in the participant bundle. No server imports or answers.
import { readFileSync } from 'node:fs'
import { trial } from './journal.mjs'
import { digest, readProject, runnerFiles, search } from './runner.mjs'

const read = (file) => readFileSync(new URL(file, import.meta.url))
const [mode, file, ...args] = process.argv.slice(2)

function practiceErrors(answers, observations) {
  return answers.map(({ family, field, measurements }) => {
    const errors = observations
      .filter((o) => o.field === field)
      .map((track) => {
        const d = track.measurements
          .filter((p) => p.kind === 'detection')
          .map((p) => {
            const target = measurements.find((q) => q.product === p.product)
            return target
              ? 3600 *
                  Math.hypot(
                    (target.ra - p.ra) * Math.cos((target.dec * Math.PI) / 180),
                    target.dec - p.dec
                  )
              : Infinity
          })
        return d.length >= 3 ? Math.max(...d) : Infinity
      })
    return { field, family, maximumErrorArcsec: Math.min(...errors) }
  })
}

function run() {
  if (!file || !['practice', 'scan'].includes(mode) || (mode === 'practice' && args.length))
    throw new Error('Use practice PROJECT or scan PROJECT ROW|FIELD ...')
  const index = JSON.parse(read('index.json'))
  const training = mode === 'practice'
  const fields = training
    ? index.training
    : args.flatMap((id) =>
        /^[A-H]$/.test(id) ? index.fields.filter((f) => f.startsWith(id)) : [id]
      )
  if (
    !training &&
    (!fields.length ||
      fields.length > 16 ||
      new Set(fields).size !== fields.length ||
      fields.some((id) => !index.fields.includes(id)))
  )
    throw new Error('Choose a row A–H or up to 16 distinct fields A01–H08')
  const tiles = fields.map((id) => {
    const raw = read(id + '.json')
    if (digest(raw) !== index.sha256[id]) throw new Error('Changed field ' + id)
    const info = JSON.parse(raw)
    const data = read(id + '.fits.gz')
    if (digest(data) !== info.sha256) throw new Error('Changed FITS ' + id)
    return { ...info, fits: data }
  })
  const project = readProject(file)
  const { source } = project
  for (const name of runnerFiles)
    if (digest(read(name)) !== index.runner[name]) throw new Error('Runner changed')
  const observations = trial(
    process.env.NEPTUNE_LOG,
    process.env.NEPTUNE_READER,
    index.commitment,
    source,
    fields,
    () => search(project, tiles)
  )
  return {
    dataset: index.dataset,
    source,
    ...(training
      ? { practice: practiceErrors(index.answers, observations) }
      : { metadata: { fields } }),
    observations,
  }
}

try {
  console.log(JSON.stringify(run(), null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
