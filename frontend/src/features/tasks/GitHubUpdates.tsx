import { useEffect, useRef, useState, type RefObject } from 'react'
import { requestJson } from '../../lib/api'
import { navigateTo } from '../../lib/navigation'
import { getGitHubConnection } from '../settings/api'
import {
  githubIssueUrl,
  hasGitHubPullEvent,
  hasGitHubUpdate,
  writeJson,
  type Task,
  type TaskCard,
} from './api'
import { MergedPullReview, PullLink } from './GitHubChecks'
import { CopyButton } from './MessageActions'
import { PlanningMessage } from './PlanningMessage'
import { workspaceUrl } from './workspaceUrl'
import './github.css'

interface Updates {
  tasks: Task[]
  linked: number
  refreshed_at: string | null
  errors: string[]
}

function IssueLink({
  task,
  compact = false,
}: {
  task: Pick<Task, 'github_repository' | 'github_issue_number'>
  compact?: boolean
}) {
  return task.github_repository && task.github_issue_number ? (
    <a
      href={githubIssueUrl(task.github_repository, task.github_issue_number)}
      target="_blank"
      rel="noreferrer"
      aria-label={
        compact
          ? `${task.github_repository}#${task.github_issue_number}`
          : undefined
      }
      title={
        compact
          ? `${task.github_repository}#${task.github_issue_number}`
          : undefined
      }
    >
      {!compact && task.github_repository}#{task.github_issue_number}
    </a>
  ) : null
}

export function GitHubTaskLinks({
  task,
}: {
  task: Pick<
    TaskCard,
    | 'github_repository'
    | 'github_issue_number'
    | 'github_issue_version'
    | 'github_issue_reviewed'
    | 'github_pull'
  >
}) {
  if (!task.github_issue_number && !task.github_pull) return null
  return (
    <div className="github-card-links">
      <IssueLink task={task} compact />
      {task.github_pull && <PullLink pull={task.github_pull} compact />}
      {(hasGitHubUpdate(task) || hasGitHubPullEvent(task)) && (
        <span className="github-update-badge">GitHub update</span>
      )}
    </div>
  )
}

function ReviewIssue({
  task,
  onUpdated,
  readOnly = false,
}: {
  task: Task
  onUpdated: (task: Task) => void
  readOnly?: boolean
}) {
  const [instructions, setInstructions] = useState('')
  const [include, setInclude] = useState(false)
  const [replacement, setReplacement] = useState('')
  const [relink, setRelink] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const issue = task.github_issue_current
  const closed = issue?.state === 'closed'

  async function review(action: 'review' | 'revise' | 'relink' | 'archive') {
    if (busy || readOnly) return
    setBusy(true)
    setError('')
    try {
      const account =
        action === 'relink' ? (await getGitHubConnection()).account : null
      onUpdated(
        await writeJson<Task>(`tasks/${task.id}/github-review/`, 'POST', {
          action,
          revision: task.revision,
          version: task.github_issue_version,
          instructions: instructions.trim() || undefined,
          include_context: include,
          url: action === 'relink' ? replacement : undefined,
          account_id: account?.id,
        }),
      )
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="github-review">
      <div className="github-preview-meta">
        <IssueLink task={task} />
        {issue?.state && <span className="badge">{issue.state}</span>}
      </div>
      <h3>{issue?.title || task.title}</h3>
      <div className="github-issue-comparison">
        <section>
          <h4>Imported issue</h4>
          <PlanningMessage>
            {task.github_issue_snapshot?.body ||
              task.description ||
              'No description.'}
          </PlanningMessage>
        </section>
        <section>
          <h4>Current GitHub issue</h4>
          <PlanningMessage>{issue?.body || 'No description.'}</PlanningMessage>
        </section>
      </div>
      {issue?.comments?.map((comment) => (
        <div className="github-comment" key={comment.id}>
          <strong>@{comment.author || 'GitHub user'}</strong>
          <PlanningMessage>{comment.body}</PlanningMessage>
        </div>
      ))}
      {!readOnly && (
        <fieldset disabled={busy} className="github-review">
          {closed ? (
            <>
              {relink && (
                <label className="field-label">
                  Replacement GitHub issue URL
                  <input
                    className="field"
                    value={replacement}
                    onChange={(event) => setReplacement(event.target.value)}
                  />
                </label>
              )}
              <div className="dialog-actions">
                <button
                  className="button button-quiet"
                  onClick={() => void review('review')}
                >
                  Keep active
                </button>
                <button
                  className="button button-secondary"
                  disabled={relink && !replacement.trim()}
                  onClick={() =>
                    relink ? void review('relink') : setRelink(true)
                  }
                >
                  Relink issue
                </button>
                <button
                  className="button button-secondary"
                  onClick={() => void review('archive')}
                >
                  Archive task
                </button>
              </div>
            </>
          ) : (
            <>
              {!task.completed_at &&
                task.latest_run &&
                task.status !== 'backlog' && (
                  <>
                    <label className="field-label">
                      Revision instructions
                      <textarea
                        className="field"
                        value={instructions}
                        maxLength={4000}
                        onChange={(event) =>
                          setInstructions(event.target.value)
                        }
                      />
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={include}
                        onChange={(event) => setInclude(event.target.checked)}
                      />{' '}
                      Include the current GitHub issue in the revision
                    </label>
                  </>
                )}
              <div className="dialog-actions">
                <button
                  className="button button-secondary"
                  onClick={() => void review('review')}
                >
                  Mark as reviewed
                </button>
                {instructions.trim() && (
                  <button
                    className="button button-primary"
                    onClick={() => void review('revise')}
                  >
                    Request revision
                  </button>
                )}
              </div>
            </>
          )}
        </fieldset>
      )}
      {error && (
        <p className="feedback feedback-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

export function TaskGitHubSection({
  task,
  onUpdated,
  readOnly,
}: {
  task: Task
  onUpdated: (task: Task) => void
  readOnly?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [review, setReview] = useState(false)
  useEffect(() => {
    if (review) dialog.current?.showModal()
  }, [review])
  if (!task.github_issue_number && !task.github_pull) return null

  return (
    <details
      className="task-github-section"
      open={hasGitHubUpdate(task) || hasGitHubPullEvent(task) || undefined}
    >
      <summary>
        GitHub{' '}
        {hasGitHubUpdate(task) && (
          <span className="github-update-badge">Update</span>
        )}
      </summary>
      <div className="github-review">
        <div className="github-preview-meta">
          <IssueLink task={task} />
          {task.github_issue_current?.state && (
            <span className="badge">{task.github_issue_current.state}</span>
          )}
        </div>
        {task.github_pull && (
          <div className="github-preview-meta">
            <PullLink pull={task.github_pull} />
            <span className="badge">{task.github_pull.state}</span>
            {task.github_pull.failed && (
              <span className="github-update-badge">Check failed</span>
            )}
          </div>
        )}
        <MergedPullReview
          task={task}
          readOnly={readOnly}
          onUpdated={onUpdated}
        />
        {task.branch && (
          <div className="github-preview-meta">
            <code>{task.branch}</code>
            <CopyButton text={task.branch} label="Copy branch" />
          </div>
        )}
        {task.github_issue_current?.comments?.slice(-2).map((comment) => (
          <div className="github-comment" key={comment.id}>
            <small>@{comment.author}</small>
            <PlanningMessage>{comment.body}</PlanningMessage>
          </div>
        ))}
        {hasGitHubUpdate(task) && (
          <button
            className="button button-secondary"
            onClick={() => setReview(true)}
          >
            Review issue update
          </button>
        )}
      </div>
      {review && (
        <dialog
          className="surface surface-overlay task-dialog github-review-dialog"
          ref={dialog}
          aria-label="Review issue update"
          onClose={() => setReview(false)}
        >
          <header className="dialog-heading">
            <h2>Review issue update</h2>
            <button
              className="button button-quiet"
              aria-label="Close issue update"
              onClick={() => setReview(false)}
            >
              ×
            </button>
          </header>
          <ReviewIssue
            task={task}
            readOnly={readOnly}
            onUpdated={(updated) => {
              setReview(false)
              onUpdated(updated)
            }}
          />
        </dialog>
      )}
    </details>
  )
}

export default function GitHubMenu({
  scope,
  repository,
  trigger,
  disabled,
  count,
  onImport,
  onRefresh,
}: {
  scope: string
  repository?: string
  trigger: RefObject<HTMLButtonElement | null>
  disabled: boolean
  count: number
  onImport: () => void
  onRefresh: () => void
}) {
  const [open, setOpen] = useState(false)
  const [updates, setUpdates] = useState<Updates>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [review, setReview] = useState<Task>()
  const menu = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const route = `tasks/github-updates/?project=${encodeURIComponent(scope)}`

  useEffect(() => {
    if (!open) return
    function dismiss(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  async function load(refresh: boolean) {
    setOpen(false)
    setBusy(true)
    setError('')
    setReview(undefined)
    if (!dialog.current?.open) dialog.current?.showModal()
    try {
      setUpdates(
        refresh
          ? await writeJson<Updates>(route, 'POST', {})
          : await requestJson<Updates>(route),
      )
      if (refresh) onRefresh()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="github-menu-anchor"
      ref={menu}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          setOpen(false)
          trigger.current?.focus()
        }
      }}
    >
      <button
        type="button"
        className="button button-secondary"
        ref={trigger}
        aria-label="GitHub"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        GitHub <span aria-hidden="true">⌄</span>
      </button>
      {open && (
        <div
          className="surface surface-overlay github-menu"
          aria-label="GitHub actions"
        >
          <button
            className="button button-quiet"
            disabled={disabled}
            onClick={() => {
              setOpen(false)
              onImport()
            }}
          >
            Import issues
          </button>
          <button
            className="button button-quiet"
            disabled={disabled}
            onClick={() => void load(true)}
          >
            Refresh linked issues
          </button>
          <button
            className="button button-quiet"
            onClick={() => void load(false)}
          >
            Review updates {count ? `(${count})` : ''}
          </button>
          {repository && (
            <a
              className="button button-quiet"
              href={`https://github.com/${repository}`}
              target="_blank"
              rel="noreferrer"
            >
              Open repository ↗
            </a>
          )}
          <button
            className="button button-quiet"
            onClick={() => navigateTo('/settings?section=github')}
          >
            Connection settings
          </button>
        </div>
      )}
      <dialog
        className="surface surface-overlay task-dialog github-review-dialog"
        ref={dialog}
        aria-label="GitHub updates"
        onClose={() => trigger.current?.focus()}
      >
        <header className="dialog-heading">
          <h2>{review ? 'Review GitHub update' : 'GitHub updates'}</h2>
          <button
            className="button button-quiet"
            aria-label="Close GitHub updates"
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
        </header>
        {busy && <p role="status">Checking linked GitHub tasks…</p>}
        {error && (
          <p role="alert" className="feedback feedback-error">
            {error}
          </p>
        )}
        {review ? (
          review.github_pull?.state === 'merged' &&
          hasGitHubPullEvent(review) ? (
            <MergedPullReview
              task={review}
              inline
              readOnly={disabled}
              onUpdated={() => {
                onRefresh()
                void load(false)
              }}
            />
          ) : review.github_pull?.failed &&
            hasGitHubPullEvent(review) &&
            !hasGitHubUpdate(review) ? (
            <div className="github-review">
              <p>
                GitHub reported a failure on commit{' '}
                <code>{review.github_pull.head_sha.slice(0, 8)}</code>.
              </p>
              <button
                className="button button-primary"
                onClick={() =>
                  navigateTo(workspaceUrl(review.id, scope, null, true))
                }
              >
                Review GitHub checks
              </button>
            </div>
          ) : (
            <ReviewIssue
              key={review.id}
              task={review}
              readOnly={disabled}
              onUpdated={() => {
                onRefresh()
                void load(false)
              }}
            />
          )
        ) : (
          updates && (
            <div className="github-review">
              <div className="github-preview-meta">
                <span className="badge">
                  {updates.tasks.length} need review
                </span>
                <span className="badge">
                  {updates.linked - updates.tasks.length} up to date
                </span>
                <span className="badge">{updates.linked} linked tasks</span>
              </div>
              {updates.refreshed_at && (
                <small>
                  Last refresh ·{' '}
                  {new Date(updates.refreshed_at).toLocaleString()}
                </small>
              )}
              {updates.errors.map((item) => (
                <p className="feedback feedback-warning" key={item}>
                  {item}
                </p>
              ))}
              {updates.tasks.map((task) => (
                <article className="github-update-row" key={task.id}>
                  <div>
                    <small>
                      {hasGitHubPullEvent(task) &&
                      task.github_pull?.state === 'merged'
                        ? 'Pull request merged'
                        : hasGitHubPullEvent(task) && task.github_pull?.failed
                          ? 'GitHub check failed'
                          : task.github_issue_current?.state === 'closed'
                            ? 'Issue closed'
                            : 'Issue updated'}
                    </small>
                    <h3>{task.title}</h3>
                    <IssueLink task={task} />
                    {task.github_pull && <PullLink pull={task.github_pull} />}
                  </div>
                  <button
                    className="button button-secondary"
                    onClick={() => setReview(task)}
                  >
                    Review update
                  </button>
                </article>
              ))}
              <div className="dialog-actions">
                <button
                  className="button button-secondary"
                  disabled={busy || disabled}
                  onClick={() => void load(true)}
                >
                  Refresh
                </button>
                <button
                  className="button button-quiet"
                  onClick={() => dialog.current?.close()}
                >
                  Done
                </button>
              </div>
            </div>
          )
        )}
        {!review && !updates && (
          <button
            className="button button-quiet"
            onClick={() => navigateTo('/settings?section=github')}
          >
            Connection settings
          </button>
        )}
        {review && (
          <button
            className="button button-quiet"
            onClick={() => setReview(undefined)}
          >
            ← Updates
          </button>
        )}
      </dialog>
    </div>
  )
}
