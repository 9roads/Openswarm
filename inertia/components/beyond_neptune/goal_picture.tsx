import Diagram from './diagram'
import OrbitPlot from './orbit_plot'
import SizePlot from './size_plot'
import type { Goal } from './types'

// The real finds when there are any, otherwise what the search is about.
export default function GoalPicture({ scope, plots }: Pick<Goal, 'scope' | 'plots'>) {
  const orbits = plots.filter((p) => p.graphic.kind === 'moving-object' && p.graphic.elements)
  if (orbits.length) return <OrbitPlot rows={orbits} selected={orbits[0].oid} bare />
  for (const { graphic: g } of plots)
    if (g.kind === 'physical-characterization' && g.diameter) return <SizePlot {...g} bare />
  return <Diagram scope={scope} />
}
