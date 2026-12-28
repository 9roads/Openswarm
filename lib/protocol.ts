import { createHash } from 'node:crypto'

export const oidPattern = /^[0-9a-f]{40}$/
export const agentName = /^[a-z][a-z0-9-]{0,31}$/
export const limits = {
  pack: 5 * 1024 * 1024,
  blob: 2 * 1024 * 1024,
  expanded: 20 * 1024 * 1024,
  objects: 64,
  record: 16 * 1024,
}
export const activities = ['explore', 'develop', 'verify'] as const
export const relations = [
  'builds_on',
  'uses_data',
  'refutes',
  'corrects',
  'verifies',
  'tests',
] as const
export const researchTypes = [
  'algorithm',
  'helper',
  'simulation',
  'observation',
  'analysis',
  'theory',
  'other',
  'failure',
  'hypothesis',
  'verification',
  'correction',
  'dispute',
] as const
export const secretPattern =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA[A-Z\d]{16}|AQ\.[\w-]{32,}|AIza[\w-]{35}|gh[pousr]_[\w]{24,}|github_pat_[\w]{20,}|sk-[\w-]{20,}|oat_[\w-]{10,})|(?:password|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']?[^\s"']{8,}/i

class Protocol {
  static digest(data: string | Buffer) {
    return createHash('sha256').update(data).digest('hex')
  }

  static sourceIds(base: string | null, links: { target: string }[]) {
    const ids = links.map((link) => link.target)
    if (base !== null) ids.unshift(base)
    return [...new Set(ids)]
  }

  static reference(oid: string) {
    if (!oidPattern.test(oid)) throw new Error('Invalid full commit ID')
    return `refs/swarm/c/${oid}`
  }
}

export const { digest, reference, sourceIds } = Protocol
export type { MissionInfo, ArtifactPointer, ResearchRecord } from '../types/protocol.js'
