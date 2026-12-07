import { useEffect, useState } from 'react'

export function useRetryDelay(retryAt?: number | null): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!retryAt) return
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [retryAt])
  return retryAt ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0
}
