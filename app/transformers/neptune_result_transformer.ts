import { BaseTransformer } from '@adonisjs/core/transformers'
import type Mission from '#models/mission'
import type { ResearchProgress } from '#types/discovery'

export default class NeptuneResultTransformer extends BaseTransformer<{
  mission: Mission
  progress: ResearchProgress
  checklists: Record<string, string>
  objectives: { scope: string; label: string }[]
}> {
  toObject() {
    const { mission, progress } = this.resource
    return {
      slug: mission.slug,
      seed: mission.seed,
      cursor: String(mission.nextSeq),
      objects: progress.objects.map(({ id, field, source, verification }) => ({
        id,
        field,
        source,
        verification,
      })),
    }
  }

  forResults() {
    const { objectives, progress } = this.resource
    return {
      ...this.toObject(),
      checklists: this.resource.checklists,
      objectives: objectives.map(({ scope, label }) => {
        const matches = progress.objects.filter((object) => object.scopes.includes(scope))
        return {
          scope,
          label,
          status: matches.length
            ? matches.filter((object) => object.verification).length + ' confirmed'
            : 'Awaiting evidence',
        }
      }),
      partial: Boolean(progress.partial),
      confirmed: progress.confirmed,
      candidates: progress.candidates,
    }
  }
}
