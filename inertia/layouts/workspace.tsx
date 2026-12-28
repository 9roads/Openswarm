import { Head, usePage } from '@inertiajs/react'
import { Form, Link } from '@adonisjs/inertia/react'
import type { ReactNode } from 'react'

const appName = import.meta.env.VITE_APP_NAME || 'OpenSwarm'
const titles: Record<string, string> = {
  'directory': 'Missions',
  'login': 'Sign in',
  'authorize': 'Connect a device',
  'device_status': 'Device authorization',
  'missions/tracklets/index': 'Tracklets',
  'missions/mosaic/index': 'Mosaic',
  'missions/neptune/index': 'Neptune Benchmark',
}

export default function Workspace({ children }: { children: ReactNode }) {
  const {
    flash,
    component,
    props: { signedIn, researchEnabled },
  } = usePage()
  const title = titles[component] ?? appName
  const account = ['login', 'authorize', 'device_status'].includes(component)
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Head title={title === appName ? appName : title + ' - ' + appName} />
      <header className="border-b border-slate-800">
        <div className="mx-auto flex max-w-[1392px] flex-wrap items-center gap-x-8 gap-y-3 px-5 py-4 sm:px-9">
          <Link
            route="directory"
            className="flex items-center gap-2 text-lg font-semibold tracking-tight"
          >
            <svg
              width="32"
              height="32"
              viewBox="0 0 32 32"
              aria-hidden="true"
              fill="none"
              className="text-teal-300"
            >
              {[0, 60, 120].map((a) => (
                <ellipse
                  key={a}
                  cx="16"
                  cy="16"
                  rx="14"
                  ry="5.6"
                  transform={`rotate(${a} 16 16)`}
                  stroke="currentColor"
                  strokeWidth="1.55"
                />
              ))}
              <circle cx="16" cy="16" r="2" fill="currentColor" />
            </svg>
            OpenSwarm
          </Link>
          {!account && (
            <nav
              className="order-last flex w-full flex-wrap gap-x-5 gap-y-2 text-sm sm:order-none sm:w-auto sm:gap-x-6"
              aria-label="Missions"
            >
              <Link
                route="tracklets"
                className={title === 'Tracklets' ? 'text-teal-300' : 'text-slate-400'}
              >
                Tracklets
              </Link>
              <Link
                route="mosaic"
                className={title === 'Mosaic' ? 'text-teal-300' : 'text-slate-400'}
              >
                Mosaic
              </Link>
              {researchEnabled && (
                <Link
                  route="neptune"
                  aria-current={title === 'Neptune Benchmark' ? 'page' : undefined}
                  className={title === 'Neptune Benchmark' ? 'text-teal-300' : 'text-slate-400'}
                >
                  Neptune Benchmark
                </Link>
              )}
            </nav>
          )}
          <div className="ml-auto">
            {signedIn ? (
              <Form options={{ preserveScroll: true }} route="sign_out" errorBag="signOut">
                {({ processing }) => (
                  <button disabled={processing} className="secondary">
                    Sign out
                  </button>
                )}
              </Form>
            ) : (
              <Link route="login" className="secondary">
                Sign in
              </Link>
            )}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1392px] px-5 pt-8 pb-16 sm:px-9">
        {flash.success && (
          <p role="status" className="notice">
            {flash.success}
          </p>
        )}
        {flash.error && (
          <p role="alert" className="notice">
            {flash.error}
          </p>
        )}
        {children}
      </main>
    </div>
  )
}
