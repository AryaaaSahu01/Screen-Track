import type { ApiError } from '../lib/api'
import { useRetryDelay } from '../lib/useRetryDelay'

export function ErrorNotice({ error, onRetry, onStepUp, pending = false, retryLabel = 'Try again' }: {
  error: ApiError; onRetry?: () => void; onStepUp?: () => void; pending?: boolean; retryLabel?: string
}) {
  const wait = useRetryDelay(error.retryAt)
  const needsConfirmation = error.code === 'step_up_required'
  return (
    <div className="feedback error-notice">
      <p role="alert">{error.message}</p>
      {error.requestId && <p className="support-id">Support request: <span translate="no">{error.requestId}</span></p>}
      {wait > 0 && <p className="retry-hint" role="status">Try again in {wait} {wait === 1 ? 'second' : 'seconds'}.</p>}
      {(onRetry || (needsConfirmation && onStepUp)) && <div className="actions">
        {needsConfirmation && onStepUp
          ? <button type="button" disabled={pending || wait > 0} onClick={onStepUp}>{pending ? 'Opening sign-in…' : 'Confirm identity'}</button>
          : onRetry && <button type="button" className="secondary" disabled={pending || wait > 0} onClick={onRetry}>{retryLabel}</button>}
      </div>}
    </div>
  )
}

export function LoadingFeedback({ children }: { children: string }) {
  return <div className="loading-state" role="status"><span className="loading-mark" aria-hidden="true" />{children}</div>
}
