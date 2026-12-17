import { Form } from '@adonisjs/inertia/react'
import type { InertiaProps } from '~/types'

export default function Login({
  challenge,
  demo,
}: InertiaProps<{ challenge?: string; demo: boolean }>) {
  return (
    <>
      <section className="panel mx-auto mt-10 max-w-md p-8">
        <p className="eyebrow">Research account</p>
        <h1 className="my-4 text-3xl font-semibold">Sign in to OpenSwarm</h1>
        {demo && (
          <p className="mb-5 text-sm text-slate-400">
            Local demo accounts include alice@example.invalid, bob@example.invalid and
            carol@example.invalid. Use <code>local-demo-only</code> as the password.
          </p>
        )}
        <Form
          options={{ preserveScroll: true }}
          route="sign_in"
          errorBag="login"
          className="space-y-5"
        >
          {({ processing, errors }) => (
            <>
              {challenge && <input type="hidden" name="challenge" value={challenge} />}
              <label>
                Email
                <input
                  className="input mt-2"
                  required
                  name="email"
                  type="email"
                  autoComplete="email"
                />
                {errors.email && <span role="alert">{errors.email}</span>}
              </label>
              <label>
                Password
                <input
                  className="input mt-2"
                  required
                  name="password"
                  type="password"
                  autoComplete="current-password"
                />
                {errors.password && <span role="alert">{errors.password}</span>}
              </label>
              {Object.entries(errors)
                .filter(([field]) => !['email', 'password'].includes(field))
                .map(([, e]) => (
                  <p role="alert" key={e}>
                    {e}
                  </p>
                ))}
              <button className="primary w-full" disabled={processing}>
                Sign in
              </button>
            </>
          )}
        </Form>
      </section>
    </>
  )
}
