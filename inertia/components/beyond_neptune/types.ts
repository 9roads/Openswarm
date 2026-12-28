import type { Data } from '@generated/data'
import type { InferSharedProps } from '@adonisjs/inertia/types'
import type SiteMiddleware from '#missions/beyond-neptune/site_middleware'

export type Overview = Data.BeyondNeptune.Beyond
export type Variants = Data.BeyondNeptune.Beyond.Variants
export type Graph = Data.BeyondNeptune.BeyondGraph
export type BeyondPage = Overview | Variants[keyof Variants]
export type View<V extends string> = Extract<BeyondPage['page'], { view: V }>
export type Activity = NonNullable<BeyondPage['activity']>
export type Goal = View<'progress'>['goals'][number]
export type Edition = View<'history'>['editions'][number]
export type Report = View<'research'>['rows'][number]
export type List = View<'discoveries' | 'research'>
export type EvidencePage = View<'evidence'>
export type World = NonNullable<EvidencePage['world']>
export type Entry = EvidencePage['entry']
export type Claimed = Entry & { details: NonNullable<Entry['details']> }
export type Check = Claimed['details']['checks'][number]
export type Measure = Entry['measurements'][number]
export type Detection = Extract<Measure, { kind: 'detection' }>
export type Finding = NonNullable<Entry['finding']>
export type Repeat = NonNullable<Entry['repeat']>
export type Catalogue = View<'discoveries'>
export type Graphic = NonNullable<Catalogue['rows'][number]['graphic']>
export type Candidate = Catalogue['rows'][number] & { graphic: Graphic }
export type Plot<K extends Graphic['kind']> = Extract<Graphic, { kind: K }>

// Only the Beyond Neptune site and its offline demo supply these props.
type SiteProps = Partial<InferSharedProps<SiteMiddleware>>

declare module '@inertiajs/core' {
  interface PageProps extends SiteProps {
    beyondDemo?: boolean
  }
}
