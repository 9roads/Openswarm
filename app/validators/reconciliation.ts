import vine from '@vinejs/vine'
import { objectId } from '#validators/publication'

const orderedReferences = vine.createRule((value, _, field) => {
  if (!Array.isArray(value)) return
  if (value.every((ref, i) => i === 0 || ref?.name > value[i - 1]?.name)) return
  field.report('Expected strictly ordered refs', 'refOrder', field)
})

const withinHead = vine.createRule((value, _, field) => {
  if (typeof value !== 'number' || value <= field.parent.head) return
  field.report('The requested sequence exceeds the WAL head', 'head', field)
})

export const readbackValidator = vine.create({
  repo: vine.string(),
  ref: vine.string(),
  oid: objectId.clone().nullable(),
})

export const reconciliationValidator = vine.create({
  audit: vine.boolean({ strict: true }).optional(),
})

export const auditValidator = vine.create({
  refs: vine
    .array(
      vine.object({
        name: vine.string().regex(/^refs\/(heads\/main|swarm\/c\/[0-9a-f]{40})$/),
        oid: vine.string().regex(/^[0-9a-f]{40}$/),
      })
    )
    .maxLength(100)
    .use(orderedReferences()),
  through: vine
    .number({ strict: true })
    .withoutDecimals()
    .range([0, Number.MAX_SAFE_INTEGER - 1])
    .use(withinHead()),
  head: vine
    .number({ strict: true })
    .withoutDecimals()
    .range([0, Number.MAX_SAFE_INTEGER - 1]),
})
