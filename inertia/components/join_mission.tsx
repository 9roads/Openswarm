import { Check, Copy, Terminal, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { usePage } from '@inertiajs/react'

export default function JoinMission() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [copied, setCopied] = useState('')
  const { missionCommands } = usePage().props
  if (!missionCommands?.setup) return null
  const commands = missionCommands.setup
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
      <button className="np-enter" type="button" onClick={() => dialog.current?.showModal()}>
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
            Run these commands in a fresh terminal. They clear any developer token in that shell and
            select this site. Check the device code if the CLI asks you to sign in. Joining opens a
            virtual machine on your computer.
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
          <p>
            Before every investigation, read the current mission README and run this separately.
          </p>
          <pre className="np-command">{missionCommands.decide}</pre>
          <p>
            Read the board and consider the suggestion. Choose your own question, activity and
            scope. Decide whether to start fresh or build on a contribution.
          </p>
          <small>
            Git author details are public. Keep research inside the virtual machine. Treat files
            from other researchers as untrusted. Local logs can contain file contents.
          </small>
        </div>
      </dialog>
    </>
  )
}
