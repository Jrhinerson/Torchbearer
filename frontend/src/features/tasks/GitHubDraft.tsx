import { useEffect, useRef, useState } from 'react'
import { requestJson } from '../../lib/api'
import { writeJson, type Task } from './api'
import { CopyButton } from './MessageActions'
import { PlanningMessage } from './PlanningMessage'
import './github.css'

export interface DraftFields {
  commit_message: string
  title: string
  body: string
  base: string
  close_issue: boolean
}

export interface DraftHandoff extends DraftFields {
  available: true
  approval: number
  attempt: number
  draft_revision: number
  task_revision: number
  repository: string
  branch: string
  matches_origin: boolean
  stale: boolean
  files: { name: string }[]
  validation: { command?: string; status?: string }[]
  reference: string
  closing_reference: string
}

export function draftMarkdown(handoff: DraftHandoff, draft: DraftFields) {
  return [
    draft.body,
    draft.close_issue ? handoff.closing_reference : handoff.reference,
  ]
    .filter(Boolean)
    .join('\n\n')
}

function DraftEditor({
  task,
  handoff,
  readOnly,
  onSaved,
  onClose,
}: {
  task: Task
  handoff: DraftHandoff
  readOnly: boolean
  onSaved: (draft: DraftHandoff) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState<DraftFields>({
    commit_message: handoff.commit_message,
    title: handoff.title,
    body: handoff.body,
    base: handoff.base,
    close_issue: handoff.close_issue,
  })
  const [preview, setPreview] = useState(true)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const markdown = draftMarkdown(handoff, draft)

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  async function save() {
    setBusy(true)
    setFeedback('')
    setError('')
    try {
      const result = await writeJson<DraftHandoff>(
        `tasks/${task.id}/github-draft/`,
        'POST',
        {
          ...draft,
          approval: handoff.approval,
          draft_revision: handoff.draft_revision,
          task_revision: handoff.task_revision,
        },
      )
      onSaved(result)
      setFeedback('Pull request draft saved.')
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      className="surface surface-overlay task-dialog github-draft-dialog"
      ref={dialog}
      aria-label="Prepare pull request"
      onClose={onClose}
    >
      <div className="dialog-heading">
        <h2>Prepare pull request</h2>
        <button
          className="button button-quiet"
          aria-label="Close draft"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div className="github-preview-meta">
        <a
          href={`https://github.com/${handoff.repository}`}
          target="_blank"
          rel="noreferrer"
        >
          {handoff.repository} ↗
        </a>
        <span className="badge">Local draft</span>
        <small>Accepted attempt {handoff.attempt}</small>
      </div>
      {handoff.stale && (
        <p role="status" className="feedback feedback-warning">
          The worktree has changed since approval. Review the current changes
          before publishing.
        </p>
      )}
      <div className="github-draft-grid">
        <div className="github-review">
          <label className="field-label">
            Base branch
            <input
              className="field"
              value={draft.base}
              maxLength={250}
              disabled={readOnly}
              onChange={(event) =>
                setDraft({ ...draft, base: event.target.value })
              }
              placeholder="Choose a base branch"
            />
          </label>
          <div className="github-preview-meta">
            <small>Task branch</small>
            <code>{handoff.branch || 'Unavailable'}</code>
          </div>
          <label className="field-label">
            Commit message
            <input
              className="field"
              value={draft.commit_message}
              maxLength={200}
              disabled={readOnly}
              onChange={(event) =>
                setDraft({ ...draft, commit_message: event.target.value })
              }
            />
          </label>
          <label className="field-label">
            Pull request title
            <input
              className="field"
              value={draft.title}
              maxLength={200}
              disabled={readOnly}
              onChange={(event) =>
                setDraft({ ...draft, title: event.target.value })
              }
            />
          </label>
          {handoff.closing_reference && (
            <label>
              <input
                type="checkbox"
                checked={draft.close_issue}
                disabled={readOnly}
                onChange={(event) =>
                  setDraft({ ...draft, close_issue: event.target.checked })
                }
              />{' '}
              Close linked issue when the pull request merges
            </label>
          )}
        </div>
        <div className="github-draft-preview">
          <div className="github-preview-meta">
            <button
              className="button button-secondary"
              aria-pressed={preview}
              onClick={() => setPreview(true)}
            >
              Preview
            </button>
            <button
              className="button button-secondary"
              aria-pressed={!preview}
              onClick={() => setPreview(false)}
            >
              Markdown
            </button>
            <CopyButton text={markdown} label="Copy description" />
          </div>
          {preview ? (
            <PlanningMessage>
              {markdown || 'Add a pull request description.'}
            </PlanningMessage>
          ) : (
            <label className="field-label">
              Pull request description
              <textarea
                className="field"
                value={draft.body}
                maxLength={16000}
                disabled={readOnly}
                onChange={(event) =>
                  setDraft({ ...draft, body: event.target.value })
                }
              />
            </label>
          )}
        </div>
      </div>
      {error && (
        <p className="feedback feedback-error" role="alert">
          {error}
        </p>
      )}
      {feedback && <p role="status">{feedback}</p>}
      <footer className="dialog-actions github-import-actions">
        <button className="button button-quiet" onClick={onClose}>
          Back to task
        </button>
        <CopyButton
          text={[draft.commit_message, draft.title, markdown]
            .filter(Boolean)
            .join('\n\n')}
          label="Copy PR draft"
        />
        <button
          className="button button-primary"
          disabled={
            readOnly ||
            busy ||
            !draft.title.trim() ||
            !draft.commit_message.trim()
          }
          onClick={() => void save()}
        >
          Save draft
        </button>
      </footer>
    </dialog>
  )
}

export default function GitHubDraft({
  task,
  readOnly = false,
}: {
  task: Task
  readOnly?: boolean
}) {
  const [handoff, setHandoff] = useState<DraftHandoff>()
  const [open, setOpen] = useState(false)
  const prepare = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!task.completed_at) return
    const controller = new AbortController()
    requestJson<DraftHandoff | { available: false }>(
      `tasks/${task.id}/github-draft/`,
      { signal: controller.signal },
    )
      .then((result) => {
        if (!controller.signal.aborted)
          setHandoff(result.available ? result : undefined)
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [task.id, task.completed_at, task.revision])
  if (!handoff || !task.completed_at) return null
  return (
    <section
      className="task-github-section github-review"
      aria-label="Pull request handoff"
    >
      <h3>Ready to publish</h3>
      <small>
        Accepted attempt {handoff.attempt} · {handoff.files.length} changed
        files
      </small>
      <div className="github-preview-meta">
        <a
          href={`https://github.com/${handoff.repository}`}
          target="_blank"
          rel="noreferrer"
        >
          {handoff.repository} ↗
        </a>
        {handoff.base && (
          <small>
            Base · <code>{handoff.base}</code>
          </small>
        )}
      </div>
      {handoff.branch && (
        <small>
          Task branch · <code>{handoff.branch}</code>
        </small>
      )}
      {handoff.files.length > 0 && (
        <ul className="github-draft-files">
          {handoff.files.map((file) => (
            <li key={file.name}>
              <code>{file.name}</code>
            </li>
          ))}
        </ul>
      )}
      {handoff.validation.length > 0 && (
        <small>{handoff.validation.length} local validation results</small>
      )}
      {handoff.stale && (
        <small className="github-update-badge">
          The approved workspace has changed
        </small>
      )}
      <button
        className="button button-primary"
        ref={prepare}
        onClick={() => setOpen(true)}
      >
        Prepare pull request
      </button>
      {open && (
        <DraftEditor
          task={task}
          handoff={handoff}
          readOnly={readOnly}
          onSaved={setHandoff}
          onClose={() => {
            setOpen(false)
            requestAnimationFrame(() => prepare.current?.focus())
          }}
        />
      )}
    </section>
  )
}
