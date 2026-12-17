import { Link } from '@adonisjs/inertia/react'

export default function ErrorPage() {
  return (
    <main className="mx-auto max-w-xl px-6 py-24">
      <h1 className="mb-4 text-3xl font-semibold">404 · Page not found</h1>
      <Link route="home" className="underline">
        Return to OpenSwarm
      </Link>
    </main>
  )
}
