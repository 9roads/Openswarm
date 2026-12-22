import { Transmit } from '@adonisjs/transmit-client'

// Only create a subscription after the stream opens. The client automatically
// repeats successful subscriptions on reconnect. An unsuccessful POST needs a retry.
export function listen(channel: string, ready: () => void, lost: () => void, changed: () => void) {
  let stopped = false
  let connected = false
  let retry = 0
  let interval = 5000
  const stream = new Transmit({
    baseUrl: window.location.origin,
    maxReconnectAttempts: 0,
    onSubscription: () => {
      if (stopped || !connected) return
      window.clearTimeout(retry)
      interval = 5000
      ready()
    },
  })
  const sub = stream.subscription(channel)
  const remove = sub.onMessage(changed)

  function waitForSubscription() {
    window.clearTimeout(retry)
    retry = window.setTimeout(() => {
      if (stopped || !connected) return
      lost()
      interval = Math.min(60000, interval * 2)
      waitForSubscription()
      void sub.forceCreate()
    }, interval)
  }
  function open() {
    connected = true
    waitForSubscription()
    if (!sub.isCreated) void sub.create()
  }
  function disconnected() {
    connected = false
    window.clearTimeout(retry)
    lost()
  }
  stream.on('connected', open)
  stream.on('disconnected', disconnected)
  return () => {
    stopped = true
    window.clearTimeout(retry)
    stream.off('connected', open)
    stream.off('disconnected', disconnected)
    remove()
    void sub.delete().catch(() => {})
    stream.close()
  }
}
