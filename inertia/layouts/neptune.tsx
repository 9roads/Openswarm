import { Head, usePage } from '@inertiajs/react'
import { Form, Link } from '@adonisjs/inertia/react'
import { LogIn, LogOut, Moon, Sun } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import type { InertiaProps } from '~/types'
import JoinMission from '~/components/join_mission'
import '@fontsource-variable/geist'
import '~/css/neptune.css'

const preference = 'openswarm.neptune.theme'

function subscribeTheme(notify: () => void) {
  window.addEventListener('storage', notify)
  return () => window.removeEventListener('storage', notify)
}

function savedTheme() {
  try {
    return localStorage.getItem(preference) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export default function NeptuneLayout({ children, signedIn }: InertiaProps) {
  const { flash } = usePage()
  const saved = useSyncExternalStore(subscribeTheme, savedTheme, () => 'light')
  const [choice, setChoice] = useState<string>()
  const theme = choice ?? saved
  const next = theme === 'light' ? 'dark' : 'light'
  function toggle() {
    setChoice(next)
    try {
      localStorage.setItem(preference, next)
    } catch {
      // The control still works when storage is disabled.
    }
  }
  return (
    <div className="neptune" data-theme={theme}>
      <Head title="Neptune Benchmark" />
      <header className="np-header np-wrap">
        <nav aria-label="Missions">
          <Link route="neptune" aria-current="page" className="np-wordmark">
            Neptune Benchmark
          </Link>
        </nav>
        <div className="np-account">
          <button
            type="button"
            className="np-icon"
            onClick={toggle}
            title={`Use ${next} theme`}
            aria-label={`Use ${next} theme`}
          >
            {theme === 'light' ? <Moon /> : <Sun />}
          </button>
          {signedIn ? (
            <Form options={{ preserveScroll: true }} route="sign_out" errorBag="signOut">
              {({ processing }) => (
                <button disabled={processing} className="np-session">
                  <LogOut aria-hidden="true" /> Sign out
                </button>
              )}
            </Form>
          ) : (
            <Link route="login" className="np-session">
              <LogIn aria-hidden="true" /> Sign in
            </Link>
          )}
          <JoinMission mission="neptune" />
        </div>
      </header>
      <main>
        {flash.success && (
          <p role="status" className="np-wrap notice">
            {flash.success}
          </p>
        )}
        {flash.error && (
          <p role="alert" className="np-wrap notice">
            {flash.error}
          </p>
        )}
        {children}
      </main>
      <footer className="np-footer np-wrap">
        <Link route="home" className="np-wordmark">
          OpenSwarm
        </Link>
        <nav aria-label="Other missions">
          <Link route="tracklets">Tracklets</Link>
          <Link route="mosaic">Mosaic</Link>
        </nav>
      </footer>
    </div>
  )
}
