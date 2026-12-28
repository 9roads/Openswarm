import vine from '@vinejs/vine'

// An absent ref is null. A Git deletion marker is never a live commit.
const liveOid = vine.string().regex(/^(?!0{40}$)[0-9a-f]{40}$/)

const orderedReferences = vine.createRule((value, _, field) => {
  if (!Array.isArray(value)) return
  if (value.every((ref, i) => i === 0 || ref?.name > value[i - 1]?.name)) return
  field.report('Expected strictly ordered refs', 'refOrder', field)
})

const withinHead = vine.createRule((value, _, field) => {
  if (typeof value !== 'number' || value <= field.parent.head) return
  field.report('The requested sequence exceeds the WAL head', 'head', field)
})

const orderedGap = vine.createRule((value, _, field) => {
  if (Array.isArray(value) && value[0] > value[1])
    field.report('Reversed WAL gap', 'gapOrder', field)
})

export const bridgeValidator = vine.create({
  reports: vine.array(
    vine.object({
      repo: vine.string(),
      gap: vine
        .array(vine.number({ strict: true }).withoutDecimals().range([1, Number.MAX_SAFE_INTEGER]))
        .fixedLength(2)
        .use(orderedGap())
        .optional(),
    })
  ),
})

export const readbackValidator = vine.create({
  repo: vine.string(),
  ref: vine.string(),
  oid: liveOid.clone().nullable(),
})

export const reconciliationValidator = vine.create({
  audit: vine.boolean({ strict: true }).optional(),
})

const refName = vine.string().regex(/^refs\/(heads\/main|swarm\/c\/[0-9a-f]{40})$/)

export const auditValidator = vine.create({
  repo: vine.string(),
  checked: vine
    .array(vine.object({ name: refName.clone(), oid: liveOid.clone().nullable() }))
    .maxLength(17),
  refs: vine
    .array(
      vine.object({
        name: refName.clone(),
        oid: liveOid.clone(),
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
