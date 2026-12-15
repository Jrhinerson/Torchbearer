import { useEffect, useState } from 'react'
import { requestJson } from '../../lib/api'
import type { Run, Task } from './api'

interface Snapshot {
  diff: string
  fingerprint: string
  truncated: boolean
  files?: {
    name: string
    added?: number | null
    removed?: number | null
    untracked?: boolean
  }[]
}

export function ReviewChanges({ task, run }: { task: Task; run?: Run }) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [attempt, reload] = useState(0)
  const { id, workspace_path: path } = task
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    queueMicrotask(() => {
      if (controller.signal.aborted) return
      requestJson<Snapshot>('tasks/' + id + '/workspace/', {
        signal: controller.signal,
        cache: 'no-store',
      })
        .then((data) => {
          if (!controller.signal.aborted) setSnapshot(data)
        })
        .catch((cause) => {
          if (!controller.signal.aborted)
            setError(
              cause instanceof Error
                ? cause.message
                : 'Could not load changes.',
            )
        })
    })
    return () => controller.abort()
  }, [id, path, attempt])
  if (!path) return <p>No workspace has been created yet.</p>
  return (
    <>
      <h3>Current workspace changes</h3>
      <small>
        Compared with{' '}
        {task.base_branch || task.base_commit.slice(0, 8) || 'the task base'}
      </small>
      {error ? (
        <p role="alert">{error}</p>
      ) : !snapshot ? (
        <p role="status">Loading changes…</p>
      ) : (
        <>
          {run?.review_fingerprint && (
            <p>
              {snapshot.fingerprint === run.review_fingerprint
                ? 'Snapshot matches this attempt.'
                : 'Workspace differs from this attempt.'}
            </p>
          )}
          {snapshot.files?.map((file) => (
            <div className="file-stat" key={file.name}>
              <code>{file.name}</code>
              <span>
                {file.untracked ? (
                  'New'
                ) : file.added == null ? (
                  'Binary'
                ) : (
                  <>
                    <b>+{file.added}</b> −{file.removed}
                  </>
                )}
              </span>
            </div>
          ))}
          {snapshot.truncated && (
            <p className="feedback feedback-warning">
              Partial diff. Open the checkout for the full changes.
            </p>
          )}
          {snapshot.diff ? (
            <details>
              <summary>View diff</summary>
              <pre>{snapshot.diff}</pre>
            </details>
          ) : (
            <p>No changes.</p>
          )}
        </>
      )}
      <button
        className="button button-secondary"
        onClick={() => {
          setSnapshot(undefined)
          setError('')
          reload((n) => n + 1)
        }}
      >
        Refresh changes
      </button>
    </>
  )
}
