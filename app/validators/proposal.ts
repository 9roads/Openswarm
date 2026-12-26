import vine from '@vinejs/vine'

const closestWork = vine.createRule((_, __, field) => {
  if (field.data.base === null) return
  const links = field.data.links
  if (Array.isArray(links) && links.some((link) => link?.relation === 'builds_on')) return
  field.report('Link the closest prior work', 'closestWork', field)
})

export const proposalValidator = vine.create(
  vine
    .object({
      metadata: vine.object({
        difference: vine.string().regex(/\S/),
        test: vine.string().regex(/\S/),
      }),
    })
    .use(closestWork())
)
