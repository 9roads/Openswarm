import { BaseTransformer } from '@adonisjs/core/transformers'
import type { Details } from '#types/discovery'
import type { Detection } from '#types/tracklets'

export default class TrackletTransformer extends BaseTransformer<{
  selection: Details | null
  field: Record<string, Detection>
  replicated: number
  total: number
}> {
  toObject() {
    const { field, replicated, total, selection } = this.resource
    return {
      scope: selection?.scope ?? 'toy-01',
      ids: selection?.evidence?.ids ?? [],
      residuals: selection?.evidence?.residuals?.map(({ frame, x, y }) => ({
        label: 'Frame ' + frame,
        value: 'Δ²x ' + x + ' · Δ²y ' + y,
      })),
      total,
      coverage: `${replicated} / ${total}`,
      field: Object.fromEntries(
        Object.entries(field).map(([id, point]) => [
          id,
          { ...point, label: `${id} (${point.x}, ${point.y})` },
        ])
      ),
    }
  }
}
