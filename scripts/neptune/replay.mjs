import { readProject, search } from './runner.mjs'

export function evaluate(sky, observations) {
  const recovered = new Map()
  let unmatched = 0
  let duplicates = 0
  for (const observation of observations) {
    const match = sky.match(observation)
    if (!match) unmatched++
    else if (recovered.has(match.id)) duplicates++
    else recovered.set(match.id, match.family)
  }
  const byFamily = {}
  for (const { family } of sky.catalogue)
    byFamily[family] = Array.from(recovered.values()).filter((value) => value === family).length
  return {
    recovered: recovered.size,
    available: sky.catalogue.length,
    unmatched,
    duplicates,
    byFamily,
  }
}

// Keep identical snapshots across all batches, including paired controls.
export function snapshots(directories) {
  return directories.map((directory) => {
    try {
      return readProject(directory)
    } catch {
      return null
    }
  })
}

// A detector is comparable only if it finishes the same complete sky as the
// others. Do not copy errors or predictions from a hidden batch into reports.
export function replay(sky, projects, execute = search) {
  const all = []
  const methods = projects.map((project, index) => {
    if (!project) return { index, source: null, status: 'unreadable' }
    const { source } = project
    const observations = []
    for (let i = 0; i < sky.tiles.length; i += 8) {
      // Present paired controls with the same region names as the injected images.
      const ids = sky.tiles.slice(i, i + 8)
      const tiles = ids.map((id) => ({
        ...sky.field(id),
        id: id.replace(/^control-/, ''),
        fits: sky.fits(id),
      }))
      try {
        for (const result of execute(project, tiles)) {
          const field = ids[0].startsWith('control-') ? 'control-' + result.field : result.field
          if (!sky.accepts({ ...result, field })) throw new Error('Invalid archive measurement')
          observations.push({ ...result, field })
        }
      } catch {
        return { index, source, status: 'failed' }
      }
    }
    all.push(...observations)
    return { index, source, status: 'complete', ...evaluate(sky, observations) }
  })
  const completed = methods.filter((method) => method.status === 'complete').length
  return {
    fields: sky.tiles.length,
    partial: completed !== methods.length,
    methods,
    team: completed ? evaluate(sky, all) : null,
  }
}

// Compare with measured positions, without giving a participant the later catalogue.
export function followupErrors(followup, predictions) {
  const { leads } = followup.prompt
  if (!Array.isArray(predictions) || predictions.length !== leads.length)
    throw new Error('Submit a position or an abstention for each lead')
  const radians = Math.PI / 180
  return leads.map(({ id }) => {
    const matches = predictions.filter((p) => p?.id === id)
    if (matches.length !== 1) throw new Error('Each lead must appear once')
    const { ra, dec, reason } = matches[0]
    if (ra === undefined && dec === undefined && typeof reason === 'string' && reason.trim())
      return { id, errorArcsec: null, reason }
    if (
      !Number.isFinite(ra) ||
      ra < 0 ||
      ra >= 360 ||
      !Number.isFinite(dec) ||
      Math.abs(dec) > 90 ||
      reason !== undefined
    )
      throw new Error('Invalid follow-up prediction or abstention')
    const position = followup.withheld[id].measurement
    const a =
      Math.sin(((dec - position.dec) * radians) / 2) ** 2 +
      Math.cos(dec * radians) *
        Math.cos(position.dec * radians) *
        Math.sin(((ra - position.ra) * radians) / 2) ** 2
    return { id, errorArcsec: (7200 * Math.asin(Math.sqrt(Math.min(1, a)))) / radians }
  })
}
