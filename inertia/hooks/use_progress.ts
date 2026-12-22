import { useHttp } from '@adonisjs/inertia/react'
import { router } from '@inertiajs/react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Data } from '@generated/data'
import { listen } from '~/lib/transmit'

type Snapshot = Data.Beyond['page']['sync']

export default function useProgress(sync: Snapshot, demo = false) {
  const [status, setStatus] = useState('Connecting')
  const request = useHttp({ route: 'beyond.cursor' })
  const read = useEffectEvent(() => request.submit())
  const cancel = useEffectEvent(() => request.cancel())
  const latest = useEffectEvent(() => sync)
  const expire = useRef<() => void>(() => {})

  useEffect(() => {
    if (demo) return
    let closed = false
    let subscribed = false
    let caughtUp = false
    let busy = false
    let dirty = false
    let queued = false
    let burst = 0
    let poll = 0
    let interval = 5000

    function schedule() {
      window.clearTimeout(poll)
      if (closed || document.hidden) return
      if (subscribed && caughtUp) {
        setStatus('Live')
        interval = 5000
        return
      }
      poll = window.setTimeout(() => {
        interval = Math.min(interval * 2, 60000)
        queue(false)
      }, interval)
    }

    function queue(changed: boolean) {
      if (closed) return
      dirty ||= changed
      if (busy) {
        queued = true
        return
      }
      if (document.hidden || burst) return
      burst = window.setTimeout(refresh, 120)
    }

    function finish(ok: boolean) {
      if (closed) return
      busy = false
      caughtUp = ok
      if (!ok) setStatus('Reconnecting')
      if (queued) {
        queued = false
        queue(false)
      } else schedule()
    }

    async function refresh() {
      burst = 0
      if (closed || document.hidden) return
      busy = true
      let reload = dirty
      dirty = false
      if (!reload) {
        try {
          const { data: values } = await read()
          if (closed) return
          const current = latest()
          reload = values.research !== current.research || values.edition !== current.edition
        } catch {
          finish(false)
          return
        }
      }
      if (document.hidden) {
        dirty ||= reload
        finish(false)
        return
      }
      if (!reload) {
        finish(true)
        return
      }
      let success = false
      router.reload({
        only: ['data'],
        showProgress: false,
        onSuccess: () => {
          success = true
        },
        onNetworkError: () => false,
        onHttpException: () => false,
        onFinish: () => {
          dirty ||= !success
          finish(success)
        },
      })
    }

    function reconnect() {
      subscribed = false
      caughtUp = false
      setStatus('Reconnecting')
      schedule()
    }
    function visibility() {
      if (document.hidden) window.clearTimeout(poll)
      else queue(false)
    }

    let stop: (() => void) | undefined
    try {
      stop = listen(
        sync.channel,
        () => {
          subscribed = true
          queue(false)
        },
        reconnect,
        () => queue(true)
      )
    } catch {
      reconnect()
    }
    // A proxy can stall the first handshake without sending an error.
    schedule()
    expire.current = () => queue(true)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pageshow', visibility)
    window.addEventListener('popstate', visibility)
    return () => {
      closed = true
      stop?.()
      cancel()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pageshow', visibility)
      window.removeEventListener('popstate', visibility)
      window.clearTimeout(poll)
      window.clearTimeout(burst)
    }
  }, [sync.channel, demo])

  useEffect(() => {
    if (demo || !sync.expires) return
    const delay = Math.max(0, Date.parse(sync.expires) - Date.parse(sync.serverTime))
    const timeout = window.setTimeout(() => expire.current(), delay + 150)
    return () => window.clearTimeout(timeout)
  }, [sync.expires, sync.serverTime, demo])
  if (demo) return 'Sample activity'
  return status + ' · Last synced ' + sync.time
}
