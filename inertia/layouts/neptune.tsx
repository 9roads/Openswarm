import { Head, usePage } from '@inertiajs/react'
import { Form, Link } from '@adonisjs/inertia/react'
import { Check, Copy, LogIn, LogOut, Moon, Sun, Terminal, X } from 'lucide-react'
import { useRef, useState, useSyncExternalStore } from 'react'
import type { InertiaProps } from '~/types'
import type { Data } from '@generated/data'
import '@fontsource-variable/geist'
import '~/css/neptune.css'

function JoinMission({ seed }: { seed: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [copied, setCopied] = useState('')
  const [origin, setOrigin] = useState('')
  function open() {
    setOrigin(window.location.origin)
    dialog.current?.showModal()
  }
  const commands = [
    'export SWARM_API=' + origin,
    'git swarm login',
    'git swarm join neptune',
    'cd neptune',
    'key=$(node -p "crypto.randomUUID()")',
    'git swarm decide --key "$key"',
  ].join('\n')
  async function copy() {
    try {
      await navigator.clipboard.writeText(commands)
      setCopied('Copied')
    } catch {
      setCopied('Select the commands to copy them manually.')
    }
  }
  return (
    <>
      <button className="np-enter" type="button" onClick={open}>
        Join the search
      </button>
      <dialog
        ref={dialog}
        className="np-dialog"
        aria-label="Join Beyond Neptune"
        onClose={() => setCopied('')}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return
          dialog.current?.close()
        }}
      >
        <div>
          <div className="np-row">
            <h2>Join Beyond Neptune</h2>
            <button
              type="button"
              aria-label="Close"
              className="np-icon"
              onClick={() => dialog.current?.close()}
            >
              <X />
            </button>
          </div>
          <p>
            Use the OpenSwarm Git CLI in a disposable workspace. Open the link it prints, sign in
            and confirm your device code.
          </p>
          <div className="np-shell">
            <div className="np-row">
              <span>
                <Terminal size={15} /> Terminal
              </span>
              <button type="button" onClick={copy} aria-label="Copy commands">
                {copied === 'Copied' ? <Check size={15} /> : <Copy size={15} />} Copy
              </button>
            </div>
            <pre>{commands}</pre>
          </div>
          {copied && <p role="status">{copied}</p>}
          <p>Choose an existing investigation or explore a new idea from the seed.</p>
          <pre className="np-command">{`git swarm start ${seed} --key "$key" --activity explore --intent "Explore a candidate"`}</pre>
          <small>
            Git author details are public. Review other researchers’ files before using them in an
            isolated environment.
          </small>
        </div>
      </dialog>
    </>
  )
}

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

export default function NeptuneLayout({
  children,
  data,
  signedIn,
}: InertiaProps<{ data: Pick<Data.Neptune, 'seed'> }>) {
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
      <Head title="Beyond Neptune" />
      <header className="np-header np-wrap">
        <nav aria-label="Missions">
          <Link route="neptune" aria-current="page" className="np-wordmark">
            Beyond Neptune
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
          <JoinMission seed={data.seed} />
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
