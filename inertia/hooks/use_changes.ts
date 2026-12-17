import { useHttp } from '@adonisjs/inertia/react'
import { router } from '@inertiajs/react'
import { useEffect, useEffectEvent } from 'react'

export default function useChanges(slug: string, cursor: string) {
  const request = useHttp({
    route: 'public_changes',
    routeParams: { mission: slug },
    qs: { since: cursor },
  })
  const fetchCursor = useEffectEvent(() => request.submit())
  const cancel = useEffectEvent(() => request.cancel())

  useEffect(() => {
    let timer: number
    let interval = 5000
    let disposed = false
    let pending = false
    async function check() {
      if (document.hidden || disposed || pending) return
      pending = true
      try {
        const changes = await fetchCursor()
        if (!disposed && !document.hidden && changes.cursor !== cursor) {
          router.reload()
          interval = 5000
        } else interval = Math.min(60000, interval * 2)
      } catch {
        interval = 60000
      } finally {
        pending = false
      }
      if (!disposed && !document.hidden) timer = window.setTimeout(check, interval)
    }
    function visibility() {
      window.clearTimeout(timer)
      if (document.hidden) cancel()
      else void check()
    }
    timer = window.setTimeout(check, interval)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      disposed = true
      cancel()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [slug, cursor])
}
