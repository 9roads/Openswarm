import SwarmException from '#exceptions/swarm_exception'
import { tasks, editionLimits } from '../values/editorial.js'
import { isDeepStrictEqual } from 'node:util'
import vine from '@vinejs/vine'
import EditorDrawing from '../editorial/editor_drawing.js'
import { secretPattern } from '#lib/protocol'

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

const schema = vine.create({
  reading: vine
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  highlights: vine
    .array(
      vine.object({
        slot: vine.enum(slots),
        svg: vine.string().minLength(1).maxLength(EditorDrawing.cardLimits.bytes),
        title: vine.string().trim().minLength(1).maxLength(editionLimits.title),
        description: vine.string().trim().minLength(1).maxLength(editionLimits.highlight),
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
  title: vine.string().trim().minLength(1).maxLength(editionLimits.title).nullable(),
  subtitle: vine.string().trim().minLength(1).maxLength(editionLimits.subtitle).nullable(),
  items: vine
    .array(
      vine.object({
        title: vine.string().trim().minLength(1).maxLength(editionLimits.title),
        description: vine.string().trim().minLength(1).maxLength(editionLimits.section),
      })
    )
    .maxLength(editionLimits.items),
})

export const reservationValidator = vine.create({
  task: vine.enum([...tasks, 'screening'] as const),
})

export const editionValidator = {
  responseSchema(allowed: readonly string[]) {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['cover', 'title', 'subtitle', 'items', 'highlights', 'retire'],
      properties: {
        ...(!allowed.length && {
          reading: {
            type: 'string',
            pattern: '^[0-9a-f]{64}$',
            description:
              'For a journal skip without selected sources, include the reading receipt.',
          },
        }),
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
              title: { type: 'string', maxLength: editionLimits.title },
              description: { type: 'string', maxLength: editionLimits.highlight },
              sources: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string' } },
            },
          },
        },
        title: {
          type: allowed.length ? 'null' : ['string', 'null'],
          minLength: 1,
          maxLength: editionLimits.title,
        },
        subtitle: {
          type: allowed.length ? 'null' : ['string', 'null'],
          minLength: 1,
          maxLength: editionLimits.subtitle,
        },
        items: {
          type: 'array',
          maxItems: allowed.length ? 0 : editionLimits.items,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'description'],
            properties: {
              title: { type: 'string', minLength: 1, maxLength: editionLimits.title },
              description: { type: 'string', minLength: 1, maxLength: editionLimits.section },
            },
          },
        },
      },
    }
  },

  async validate(raw: unknown) {
    const edition = await schema.validate(raw)
    const { cover, ...content } = edition
    const { title, subtitle, items, highlights, retire } = content
    if (Boolean(title) !== Boolean(subtitle))
      throw new SwarmException('incomplete_edition_title', 422)
    const text = items.flatMap((item) => [item.title, item.description])
    if (title && subtitle) text.push(title, subtitle)
    const distinct = new Set(text.map((s) => s.toLowerCase())).size === text.length
    text.push(...highlights.flatMap((card) => [card.title, card.description]))
    if (highlights.some((h) => retire.includes(h.slot)))
      throw new SwarmException('conflicting_slot_edits', 422)
    if (!isDeepStrictEqual(edition, raw)) throw new SwarmException('unexpected_edition_fields', 422)
    if (Boolean(title) !== Boolean(items.length))
      throw new SwarmException('title_requires_items', 422)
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
    if (Boolean(title) !== Boolean(cover)) throw new SwarmException('title_requires_cover', 422)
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
