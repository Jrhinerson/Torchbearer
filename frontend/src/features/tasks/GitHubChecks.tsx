import { useEffect, useRef, useState } from 'react'
import { requestJson } from '../../lib/api'
import { navigateTo } from '../../lib/navigation'
import {
  hasGitHubPullEvent,
  writeJson,
  type GitHubPull,
  type Task,
} from './api'
import { workspaceUrl } from './workspaceUrl'

interface Check {
  id: string
  name: string
  state: 'failed' | 'passed' | 'pending' | 'neutral'
  conclusion: string
  details: string
}

interface PullEvidence {
  pull: GitHubPull | null
  checks: Check[]
}

export function PullLink({
  pull,
  compact = false,
}: {
  pull: Pick<GitHubPull, 'repository' | 'number'>
  compact?: boolean
}) {
  return (
    <a
      href={`https://github.com/${pull.repository}/pull/${pull.number}`}
      target="_blank"
      rel="noreferrer"
    >
      {compact ? 'PR' : 'Pull request'} #{pull.number}
      {!compact && ' ↗'}
    </a>
  )
}

export function GitHubChecks({
  task,
  readOnly,
  scope,
  onUpdated,
}: {
  task: Task
  readOnly?: boolean
  scope: string
  onUpdated: () => void
}) {
  const [evidence, setEvidence] = useState<PullEvidence>()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pull = task.github_pull
  const pullNumber = pull?.number
  const checks = evidence?.checks ?? []
  const route = `tasks/${task.id}/github-pull/`
  useEffect(() => {
    if (!pullNumber) return
    const controller = new AbortController()
    requestJson<PullEvidence>(route, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setEvidence(result)
      })
      .catch((cause: Error) => {
        if (!controller.signal.aborted) setError(cause.message)
      })
    return () => controller.abort()
  }, [route, pull?.head_sha, pull?.refreshed_at, pullNumber])

  async function action(action: 'link' | 'followup', checkId?: string) {
    if (busy || readOnly) return
    setBusy(true)
    setError('')
    try {
      if (action === 'link') {
        setEvidence(
          await writeJson<PullEvidence>(route, 'POST', {
            action,
            revision: task.revision,
            url,
          }),
        )
        onUpdated()
      } else {
        const result = await writeJson<{ followup_id: string }>(route, 'POST', {
          action,
          revision: task.revision,
          check_id: checkId,
          version: evidence?.pull?.version,
        })
        onUpdated()
        navigateTo(workspaceUrl(result.followup_id, scope))
      }
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const current = evidence?.pull
  if (!pull && !task.github_issue_number && !task.project?.github_repository)
    return null
  return (
    <section
      className="github-pull-checks github-review"
      aria-label="GitHub pull request checks"
    >
      <div className="dialog-heading">
        <h3>Pull request checks</h3>
        {current && <PullLink pull={current} />}
      </div>
      {current ? (
        <>
          <div className="github-preview-meta">
            <span className="badge">{current.state}</span>
            <small>
              PR head · <code>{current.head_sha.slice(0, 8)}</code>
            </small>
          </div>
          {checks.length === 0 && (
            <p>Refresh linked issues from Operations to load GitHub checks.</p>
          )}
          {checks.map((check) => (
            <article
              className="github-check"
              data-result={check.state}
              key={check.id}
            >
              <div className="github-preview-meta">
                <strong>{check.name}</strong>
                <span className="badge">{check.state}</span>
              </div>
              {check.details && <pre>{check.details}</pre>}
              {check.state === 'failed' && current.failed && (
                <div className="dialog-actions">
                  <a
                    href={`https://github.com/${current.repository}/pull/${current.number}/checks`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View full check ↗
                  </a>
                  <button
                    type="button"
                    className="button button-primary"
                    disabled={busy || readOnly}
                    onClick={() => void action('followup', check.id)}
                  >
                    Create follow-up task
                  </button>
                </div>
              )}
            </article>
          ))}
        </>
      ) : !pull && !readOnly ? (
        <form
          className="github-search"
          onSubmit={(event) => {
            event.preventDefault()
            void action('link')
          }}
        >
          <input
            className="field"
            aria-label="Pull request URL"
            placeholder="Paste a GitHub pull request URL"
            maxLength={2048}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
          <button
            className="button button-secondary"
            disabled={busy || !url.trim()}
          >
            Link pull request
          </button>
        </form>
      ) : (
        <p role="status">Loading GitHub checks…</p>
      )}
      {error && (
        <p role="alert" className="feedback feedback-error">
          {error}
        </p>
      )}
    </section>
  )
}

export function MergedPullReview({
  task,
  readOnly,
  onUpdated,
  inline = false,
}: {
  task: Task
  readOnly?: boolean
  onUpdated: (task: Task) => void
  inline?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [cleanup, setCleanup] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const pull = task.github_pull
  useEffect(() => {
    if (open) dialog.current?.showModal()
  }, [open])
  if (!pull || pull.state !== 'merged' || !hasGitHubPullEvent(task)) return null

  async function finish() {
    if (!pull || readOnly) return
    setBusy(true)
    setError('')
    try {
      const result = await writeJson<Task>(
        `tasks/${task.id}/github-pull/`,
        'POST',
        {
          action: 'complete',
          revision: task.revision,
          version: pull.version,
          cleanup,
        },
      )
      setOpen(false)
      onUpdated(result)
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const panel = (
    <div className="github-review">
      <div className="github-preview-meta">
        <span className="badge">Merged</span>
        <PullLink pull={pull} />
      </div>
      <p>
        <strong>{task.title}</strong> merged into <code>{pull.base}</code>.
      </p>
      {!!task.workspace_path && !readOnly && (
        <label>
          <input
            type="checkbox"
            checked={cleanup}
            disabled={busy}
            onChange={(event) => setCleanup(event.target.checked)}
          />{' '}
          Remove the isolated worktree and keep its branch
        </label>
      )}
      {error && (
        <p role="alert" className="feedback feedback-error">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        {!inline && (
          <button
            className="button button-quiet"
            disabled={busy}
            onClick={() => setOpen(false)}
          >
            Later
          </button>
        )}
        <button
          className="button button-primary"
          disabled={busy || readOnly}
          onClick={() => void finish()}
        >
          {task.completed_at ? 'Confirm merged work' : 'Complete task'}
        </button>
      </div>
    </div>
  )
  if (inline) return panel
  return (
    <>
      <button className="button button-secondary" onClick={() => setOpen(true)}>
        Review merged work
      </button>
      {open && (
        <dialog
          className="surface surface-overlay task-dialog github-review-dialog"
          ref={dialog}
          aria-label="Review merged work"
          onClose={() => setOpen(false)}
        >
          <header className="dialog-heading">
            <h2>Review merged work</h2>
            <button
              className="button button-quiet"
              aria-label="Close merged work review"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              ×
            </button>
          </header>
          {panel}
        </dialog>
      )}
    </>
  )
}
