import { Check } from 'lucide-react'
import type { Candidate } from './types'

// Where a claim stands, in words. Only a claim that passed gets a mark.
export default function Standing({ value }: { value: Candidate['standing'] }) {
  return (
    <span className="bn-standing" data-state={value.state}>
      {value.state === 'supported' && <Check size={18} strokeWidth={1.8} aria-hidden="true" />}
      <span>{value.label}</span>
    </span>
  )
}
