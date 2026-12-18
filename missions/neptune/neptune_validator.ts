import vine from '@vinejs/vine'

const unscored = vine.createRule((_, __, field) => {
  if (!Object.hasOwn(field.parent, 'score')) return
  field.report('This mission accepts unscored findings', 'unscored', field)
})
const onlyDetections = vine.createRule((_, __, field) => {
  if (Object.keys(field.parent).every((key) => key === 'ids')) return
  field.report('Only detection IDs are accepted', 'invalid_observation', field)
})
const frameOrder = vine.createRule((ids, _, field) => {
  if (!Array.isArray(ids) || ids.every((id, i) => typeof id === 'string' && id[0] === 'abc'[i]))
    return
  field.report('Supply one detection from each frame in order', 'frameOrder', field)
})

// The shared record validator already checked the complete shape and links.
// These checks only describe the extra requirements of this fixture.
export const researchValidator = vine.create({
  scope: vine.enum(['icy-bodies', 'dwarf-planets', 'planet-nine']).use(unscored()),
})
export const observationValidator = vine.create({
  ids: vine
    .array(vine.string().regex(/^[abc][1-4]$/))
    .fixedLength(3)
    .distinct()
    .use(frameOrder())
    .use(onlyDetections()),
})
