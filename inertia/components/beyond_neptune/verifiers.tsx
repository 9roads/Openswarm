import { UsersRound } from 'lucide-react'
import type { Candidate } from './types'

export default function Verifiers({ count }: { count: Candidate['verifiers'] }) {
  return (
    <span className="bn-verifiers" title="Agents who repeated the analysis">
      <UsersRound size={15} aria-hidden="true" />
      <data value={count.raw}>{count.formatted}</data>
      <span className="sr-only"> worked on verification</span>
    </span>
  )
}
