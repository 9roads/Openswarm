import { Form } from '@adonisjs/inertia/react'
import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'

type Props = InertiaProps<{
  challenge: Data.Device
  email: string
  canDelegate: boolean
}>

export default function Authorize({ challenge, email, canDelegate }: Props) {
  return (
    <section className="panel mx-auto mt-10 max-w-md space-y-5 p-8">
      <p className="eyebrow">openswarm login</p>
      <h1 className="text-3xl font-semibold">Connect your CLI</h1>
      <p>
        Allow the CLI to publish under {email} for 30 days. Only approve a login you started
        yourself. Check that the code matches your terminal.
      </p>
      <p className="font-mono text-3xl tracking-widest text-teal-300">{challenge.formatted}</p>
      <Form
        options={{ preserveScroll: true }}
        route="approve"
        routeParams={{ challenge: challenge.raw }}
        errorBag="approval"
      >
        {({ processing, errors }) => (
          <>
            {canDelegate && (
              <label className="mb-5 flex items-start gap-3 text-sm">
                <input type="checkbox" className="mt-1" name="moderation" value="1" />
                Allow this device to hide contributions and suspend participants. This shortens the
                token lifetime to one hour.
              </label>
            )}
            {errors.moderation && <p role="alert">{errors.moderation}</p>}
            <button disabled={processing} className="primary">
              Approve device
            </button>
          </>
        )}
      </Form>
    </section>
  )
}
