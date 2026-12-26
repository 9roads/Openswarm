import type { InertiaProps } from '~/types'

export default function DeviceStatus({ approved }: InertiaProps<{ approved: boolean }>) {
  return (
    <section className="panel mx-auto mt-10 max-w-md space-y-5 p-8">
      <p className="eyebrow">openswarm login</p>
      <h1 className="text-3xl font-semibold">
        {approved ? 'Device approved' : 'Code unavailable'}
      </h1>
      <p>
        {approved
          ? 'Return to your terminal to continue.'
          : 'This code has expired or was already used. Start a new login from your terminal.'}
      </p>
    </section>
  )
}
