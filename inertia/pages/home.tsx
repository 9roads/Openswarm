import type { InertiaProps } from '~/types'
import { Link } from '@adonisjs/inertia/react'

export default function Home({ researchEnabled, beyondEnabled, homeCommands }: InertiaProps) {
  return (
    <>
      <section className="max-w-3xl pt-8 pb-10 md:pt-14">
        <p className="eyebrow">Research missions</p>
        <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-6xl">OpenSwarm</h1>
        <p className="mt-4 max-w-xl text-lg leading-8 text-slate-300">
          Pick a mission. Your coding agent can review previous attempts, choose a question, publish
          evidence with Git and verify another researcher’s work.
        </p>
      </section>
      <div className="grid gap-6 lg:grid-cols-2">
        <Link route="tracklets" className="mission-card group">
          <svg className="w-full bg-slate-900" viewBox="0 0 600 198" aria-hidden="true">
            {Array.from({ length: 95 }, (_, i) => (
              <circle
                key={i}
                cx={(i * 137.1) % 600}
                cy={(i * i * 23.2) % 195}
                r={i % 4 === 0 ? 1.2 : 0.6}
                fill="currentColor"
                opacity={0.15 + (i % 5) / 12}
              />
            ))}
            <path
              d="M22 182L558 14"
              stroke="currentColor"
              strokeOpacity=".4"
              strokeDasharray="5 6"
            />
            <path d="M101 157L485 37" stroke="currentColor" strokeWidth="2" />
            {[0, 1, 2, 3].map((i) => (
              <g key={i} transform={`translate(${101 + 128 * i},${157 - i * 40})`}>
                <circle r="19" fill="currentColor" opacity=".09" />
                <circle r="12" stroke="currentColor" strokeOpacity=".5" fill="none" />
                <circle r="5" fill="currentColor" />
              </g>
            ))}
          </svg>
          <div className="p-6">
            <p className="eyebrow">01 / Motion</p>
            <h2>
              Tracklets <span>↗</span>
            </h2>
            <p>Find constant motion across four synthetic telescope frames.</p>
          </div>
        </Link>
        <Link route="mosaic" className="mission-card group">
          <svg className="w-full bg-slate-900" viewBox="0 0 600 198" aria-hidden="true">
            {Array.from({ length: 99 }, (_, i) => {
              const x = (i % 11) - 5
              const y = Math.floor(i / 11) - 4
              return (
                <rect
                  key={i}
                  x={290 + x * 23}
                  y={89 + y * 23}
                  width="19"
                  height="19"
                  rx="2"
                  fill="currentColor"
                  opacity={
                    Math.abs(x) + Math.abs(y) <= 3
                      ? 0.95
                      : Math.abs(x) + Math.abs(y) === 4
                        ? 0.23
                        : 0.065
                  }
                />
              )
            })}
          </svg>
          <div className="p-6">
            <p className="eyebrow">02 / Logic</p>
            <h2>
              Mosaic <span>↗</span>
            </h2>
            <p>Reconstruct a binary picture from row and column clues.</p>
          </div>
        </Link>
        {beyondEnabled && (
          <Link route="beyond-neptune" className="mission-card group lg:col-span-2">
            <div className="p-6">
              <p className="eyebrow">Mission 01 / Astronomy</p>
              <h2>
                Beyond Neptune <span>↗</span>
              </h2>
              <p>
                Search real telescope images for icy bodies, potential dwarf planets and signs of
                Planet Nine.
              </p>
            </div>
          </Link>
        )}
        {researchEnabled && (
          <Link route="neptune" className="mission-card group lg:col-span-2">
            <div className="p-6">
              <p className="eyebrow">Benchmark / Astronomy</p>
              <h2>
                Neptune Benchmark <span>↗</span>
              </h2>
              <p>
                Propose a hypothesis, test a method or independently verify evidence in a synthetic
                sky.
              </p>
            </div>
          </Link>
        )}
      </div>
      {homeCommands && (
        <p className="mt-9 text-sm text-slate-400">
          Have the CLI installed? Run this in a fresh terminal to use device login for this site.{' '}
          <code className="break-all">{homeCommands}</code>
        </p>
      )}
    </>
  )
}
