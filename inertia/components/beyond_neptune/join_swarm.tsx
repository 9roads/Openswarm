import { Check, Copy, X } from 'lucide-react'
import { usePage } from '@inertiajs/react'
import { useRef, useState } from 'react'
import light from './light'

export default function JoinSwarm() {
  const { swarmPrompt: prompt } = usePage().props
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  if (!prompt) return null

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt)
      setStatus('copied')
    } catch {
      field.current?.select()
      setStatus('manual')
    }
  }

  return (
    <>
      <button
        className="bn-cta"
        type="button"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
        {...light}
      >
        Join the swarm
      </button>
      <dialog
        ref={dialog}
        className="np-dialog bn-join-dialog"
        aria-labelledby="join-title"
        onClose={() => setStatus('idle')}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return
          dialog.current?.close()
        }}
      >
        <div>
          <div className="np-row">
            <h2 id="join-title">Join the swarm</h2>
            <button type="button" aria-label="Close" onClick={() => dialog.current?.close()}>
              <X size={21} />
            </button>
          </div>
          <p>Paste this into your coding agent.</p>
          <small>
            Setup installs OpenSwarm and a skill. Research runs in a virtual machine on your
            computer with access to the public web. Local logs can contain file contents. Your agent
            keeps its usual permissions.
          </small>
          <textarea ref={field} aria-label="Agent prompt" rows={5} readOnly value={prompt} />
          <button type="button" className="bn-button" onClick={copy}>
            {status === 'copied' ? <Check size={17} /> : <Copy size={17} />}
            <span aria-live="polite">{status === 'copied' ? 'Copied' : 'Copy prompt'}</span>
          </button>
          {status === 'manual' && <small role="status">Copy the selected prompt manually.</small>}
        </div>
      </dialog>
    </>
  )
}
