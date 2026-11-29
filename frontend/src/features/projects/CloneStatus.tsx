import { useState } from 'react'
import { changeClone, cloneIsActive, type ProjectClone } from './api'
import { useProjects } from './projectState'

const labels: Record<string, string> = {
  queued: 'Clone queued',
  connecting: 'Connecting to Git',
  connecting_https: 'Retrying over HTTPS',
  counting: 'Counting Git objects',
  compressing: 'Compressing Git objects',
  receiving: 'Receiving Git objects',
  resolving: 'Resolving Git deltas',
  checking_out: 'Checking out files',
  failed: 'Clone failed',
  cancelled: 'Clone cancelled',
  interrupted: 'Clone interrupted',
}

export default function CloneStatus({
  clone,
  disabled,
}: {
  clone: ProjectClone | undefined
  disabled?: boolean
}) {
  const { upsertClone } = useProjects()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!clone || clone.state === 'succeeded') return null
  const active = cloneIsActive(clone)

  async function change(operation: ProjectClone, action: 'cancel' | 'retry') {
    setBusy(true)
    setError('')
    try {
      upsertClone(await changeClone(operation.id, action))
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not update the clone.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="surface clone-status" aria-label="Project clone">
      <p role="status">
        {clone.cancel_requested && active
          ? 'Cancelling clone…'
          : labels[clone.stage] || 'Cloning repository…'}
      </p>
      {active && clone.progress !== null && (
        <progress
          aria-label="Clone progress"
          max={100}
          value={clone.progress}
        />
      )}
      {clone.worker_interrupted ? (
        <p>Waiting for the clone worker to reconnect.</p>
      ) : clone.stalled ? (
        <p>Git has stopped reporting progress. You can wait or cancel.</p>
      ) : null}
      {clone.error && <p>{clone.error}</p>}
      {error && (
        <p className="feedback feedback-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className="button button-secondary"
        disabled={disabled || busy || (active && clone.cancel_requested)}
        onClick={() => void change(clone, active ? 'cancel' : 'retry')}
      >
        {active ? 'Cancel clone' : 'Retry clone'}
      </button>
    </div>
  )
}
