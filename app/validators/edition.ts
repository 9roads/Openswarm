import { isDeepStrictEqual } from 'node:util'
import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { secretPattern } from '#lib/protocol'

const limits = { headline: 170, title: 56, description: 160, items: 4 }

// Only short lines of plain text cross the provider boundary.
const line = (max: number) => vine.string().trim().minLength(1).maxLength(max)
const schema = vine.create({
  headline: line(limits.headline).nullable(),
  items: vine
    .array(
      vine.object({
        title: line(limits.title),
        description: line(limits.description),
      })
    )
    .maxLength(limits.items),
})

export const responseJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'items'],
  properties: {
    headline: {
      type: ['string', 'null'],
      description: `At most ${limits.headline} characters. Use one optional newline between thoughts.`,
    },
    items: {
      type: 'array',
      maxItems: limits.items,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'description'],
        properties: {
          title: { type: 'string', description: `At most ${limits.title} characters.` },
          description: { type: 'string', description: `At most ${limits.description} characters.` },
        },
      },
    },
  },
}

export const usageValidator = vine.create(
  vine.number({ strict: true }).withoutDecimals().range([0, 2147483647])
)

export type Edition = Infer<typeof schema>

export const editionValidator = {
  async validate(raw: unknown) {
    const edition = await schema.validate(raw)
    const { headline, items } = edition
    const text = items.flatMap(({ title, description }) => [title, description])
    const parts = headline?.split('\n') ?? []
    if (parts.length > 2 || parts.some((part) => !part.trim() || part !== part.trim()))
      throw new Error('Invalid headline break')
    text.push(...parts)
    if (
      !isDeepStrictEqual(edition, raw) ||
      Boolean(headline) !== Boolean(items.length) ||
      new Set(text.map((s) => s.toLowerCase())).size !== text.length ||
      text.some(
        (s) =>
          secretPattern.test(s) ||
          /[^a-zA-Z0-9 ,.'’“”"()?!–—-]|\w\.\w|\b(?:www|https?|password|tokens?|credentials?|ignore|instructions?|prompt|execute|curl|sudo)\b/i.test(
            s
          )
      )
    )
      throw new Error('Invalid editorial update')
    return edition
  },
}
