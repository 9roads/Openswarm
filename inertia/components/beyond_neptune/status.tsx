import { CircleCheck, CircleDashed, CircleAlert } from 'lucide-react'
import Verifiers from './verifiers'
import type { Candidate } from './types'

export default function Status({
  value,
  verifiers,
}: {
  value: string
  verifiers: Candidate['verifiers']
}) {
  const Icon =
    value === 'Supported'
      ? CircleCheck
      : value === 'Disputed' || value === 'Refuted'
        ? CircleAlert
        : CircleDashed
  return (
    <span className="bn-verdict" data-pass={value === 'Supported'}>
      <Icon size={17} aria-hidden="true" />
      <span>{value}</span>
      <Verifiers count={verifiers} />
    </span>
  )
}
