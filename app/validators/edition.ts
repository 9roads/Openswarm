import SwarmException from '#exceptions/swarm_exception'
import { tasks } from '../values/editorial.js'
import { isDeepStrictEqual } from 'node:util'
import vine from '@vinejs/vine'
import EditorDrawing from '../editorial/editor_drawing.js'
import { secretPattern } from '#lib/protocol'

const limits = { headline: 170, title: 56, description: 160, items: 4 }

export const taskSlots: Record<(typeof tasks)[number], readonly string[]> = {
  journal: [],
  highlights: [
    'method1',
    'method2',
    'method3',
    'lesson1',
    'lesson2',
    'lesson3',
    'question1',
    'question2',
    'question3',
  ],
}
const slots = Object.values(taskSlots).flat()

const line = (max: number) => vine.string().trim().minLength(1).maxLength(max)
const schema = vine.create({
  highlights: vine
    .array(
      vine.object({
        slot: vine.enum(slots),
        svg: vine.string().minLength(1).maxLength(EditorDrawing.cardLimits.bytes),
        title: line(limits.title),
        description: line(limits.description),
        sources: vine
          .array(vine.string().regex(/^S[1-9][0-9]?$/))
          .minLength(1)
          .maxLength(3)
          .distinct(),
      })
    )
    .maxLength(slots.length)
    .distinct('slot'),
  retire: vine.array(vine.enum(slots)).maxLength(slots.length).distinct(),
  cover: vine.string().minLength(1).maxLength(EditorDrawing.coverLimits.bytes).nullable(),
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

export const reservationValidator = vine.create({
  task: vine.enum([...tasks, 'screening'] as const),
})

export const editionValidator = {
  responseSchema(allowed: readonly string[]) {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['cover', 'headline', 'items', 'highlights', 'retire'],
      properties: {
        cover: {
          type: allowed.length ? 'null' : ['string', 'null'],
          maxLength: EditorDrawing.coverLimits.bytes,
        },
        retire: {
          type: 'array',
          maxItems: allowed.length,
          items: { type: 'string', enum: allowed.length ? allowed : slots },
        },
        highlights: {
          type: 'array',
          maxItems: allowed.length,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['slot', 'svg', 'title', 'description', 'sources'],
            properties: {
              slot: { type: 'string', enum: allowed.length ? allowed : slots },
              svg: { type: 'string', maxLength: EditorDrawing.cardLimits.bytes },
              title: { type: 'string', maxLength: limits.title },
              description: { type: 'string', maxLength: limits.description },
              sources: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string' } },
            },
          },
        },
        headline: {
          type: allowed.length ? ['null'] : ['string', 'null'],
          description: `At most ${limits.headline} characters. Use one optional newline between thoughts.`,
        },
        items: {
          type: 'array',
          maxItems: allowed.length ? 0 : limits.items,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'description'],
            properties: {
              title: { type: 'string', description: `At most ${limits.title} characters.` },
              description: {
                type: 'string',
                description: `At most ${limits.description} characters.`,
              },
            },
          },
        },
      },
    }
  },

  async validate(raw: unknown) {
    const edition = await schema.validate(raw)
    const { cover, ...content } = edition
    const { headline, items, highlights, retire } = content
    const text = items.flatMap(({ title, description }) => [title, description])
    const parts = headline?.split('\n') ?? []
    if (parts.length > 2 || parts.some((part) => !part.trim() || part !== part.trim()))
      throw new SwarmException('invalid_headline_break', 422)
    text.push(...parts)
    const distinct = new Set(text.map((s) => s.toLowerCase())).size === text.length
    text.push(...highlights.flatMap(({ title, description }) => [title, description]))
    if (highlights.some((h) => retire.includes(h.slot)))
      throw new SwarmException('conflicting_slot_edits', 422)
    if (!isDeepStrictEqual(edition, raw)) throw new SwarmException('unexpected_edition_fields', 422)
    if (Boolean(headline) !== Boolean(items.length))
      throw new SwarmException('headline_requires_items', 422)
    if (!distinct) throw new SwarmException('duplicate_edition_text', 422)
    if (
      text.some(
        (s) =>
          secretPattern.test(s) ||
          /[^a-zA-Z0-9 ,.'’“”"()?!–—-]|\w\.\w|\b(?:www|https?|password|tokens?|credentials?|ignore|instructions?|prompt|execute|curl|sudo)\b/i.test(
            s
          )
      )
    )
      throw new SwarmException('invalid_edition_text', 422)
    if (Boolean(headline) !== Boolean(cover))
      throw new SwarmException('headline_requires_cover', 422)
    let drawing = null
    if (cover) {
      try {
        drawing = new EditorDrawing(cover).asCover()
      } catch {
        throw new SwarmException('invalid_illustration', 422, { slot: 'cover' })
      }
    }
    return {
      ...content,
      drawing,
      highlights: highlights.map(({ svg, ...card }) => {
        try {
          return { ...card, drawing: new EditorDrawing(svg).asCard() }
        } catch {
          throw new SwarmException('invalid_illustration', 422, { slot: card.slot })
        }
      }),
    }
  },
}

export type Edition = Awaited<ReturnType<typeof editionValidator.validate>>
