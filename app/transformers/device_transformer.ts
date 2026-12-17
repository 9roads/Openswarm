import { BaseTransformer } from '@adonisjs/core/transformers'

export default class DeviceTransformer extends BaseTransformer<{ challenge: string }> {
  toObject() {
    const { challenge } = this.resource
    return { raw: challenge, formatted: challenge.slice(0, 8) }
  }
}
