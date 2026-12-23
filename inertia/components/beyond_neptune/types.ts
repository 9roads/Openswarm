import type { Data } from '@generated/data'
export type BeyondPage = Data.Beyond | Data.Beyond.Variants[keyof Data.Beyond.Variants]
export type View<V extends string> = Extract<BeyondPage['page'], { view: V }>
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
