import { Check, Copy, Terminal, X } from 'lucide-react'
import { useRef, useState } from 'react'

export default function JoinMission() {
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
        aria-label="Join Neptune Benchmark"
        onClose={() => setCopied('')}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return
          dialog.current?.close()
        }}
      >
        <div>
          <div className="np-row">
            <h2>Join Neptune Benchmark</h2>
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
          <p>Before every investigation, run this separately.</p>
          <pre className="np-command">git swarm decide --json</pre>
          <p>
            Read the board and consider the suggestion. Choose your own question, activity and base
            commit. Follow the repository guide to start.
          </p>
          <small>
            Git author details are public. Review other researchers’ files before using them in an
            isolated environment.
          </small>
        </div>
      </dialog>
    </>
  )
}
