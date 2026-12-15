import { useEffect, useState } from 'react'
import { requestJson } from '../../lib/api'
import type { Run, Task } from './api'

interface ChangedFile {
  name: string
  added?: number | null
  removed?: number | null
  untracked?: boolean
  patch?: string
}
interface Snapshot {
  diff: string
  tracked_diff?: string
  fingerprint: string
  truncated: boolean
  files?: ChangedFile[]
}
interface DiffLine {
  text: string
  kind: 'add' | 'remove' | 'context' | 'header'
  old?: number
  next?: number
}
function readLines(patch: string) {
  let old = 0
  let next = 0
  let inHunk = false
  const rows: DiffLine[] = []
  for (const line of patch.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      old = Number(hunk[1])
      next = Number(hunk[2])
      inHunk = true
      rows.push({ kind: 'header', text: line })
    } else if (inHunk && line[0] === '+') {
      rows.push({ kind: 'add', next: next++, text: line.slice(1) })
    } else if (inHunk && line[0] === '-') {
      rows.push({ kind: 'remove', old: old++, text: line.slice(1) })
    } else if (inHunk && line[0] === ' ') {
      rows.push({
        kind: 'context',
        old: old++,
        next: next++,
        text: line.slice(1),
      })
    }
  }
  return rows
}

function diffFiles(snapshot: Snapshot) {
  const tracked = snapshot.files?.filter((file) => !file.untracked) ?? []
  const sections = (snapshot.tracked_diff ?? snapshot.diff ?? '')
    .split(/^diff --git /m)
    .slice(1)
  return [
    ...sections.map((patch, index) => {
      const path =
        /^\+\+\+ b\/(.+?)\t?$/m.exec(patch)?.[1] ??
        /^--- a\/(.+?)\t?$/m.exec(patch)?.[1]
      const file = tracked.find((file) => file.name === path) ?? tracked[index]
      return {
        name: file?.name ?? path ?? `File ${index + 1}`,
        added: file?.added,
        removed: file?.removed,
        lines: readLines(patch),
      }
    }),
    ...(snapshot.files ?? [])
      .filter((file) => file.untracked)
      .map((file) => ({
        ...file,
        lines: file.patch
          ? file.patch
              .replace(/\r?\n$/, '')
              .split(/\r?\n/)
              .map((text, index): DiffLine => ({
                text,
                kind: 'add',
                next: index + 1,
              }))
          : [],
      })),
  ]
}

function splitRows(lines: DiffLine[]) {
  const pairs: { old?: DiffLine; next?: DiffLine; header?: string }[] = []
  let removed: DiffLine[] = []
  let added: DiffLine[] = []
  function flush() {
    for (let index = 0; index < Math.max(removed.length, added.length); index++)
      pairs.push({ old: removed[index], next: added[index] })
    removed = []
    added = []
  }
  for (const line of lines) {
    if (line.kind === 'remove') removed.push(line)
    else if (line.kind === 'add') added.push(line)
    else {
      flush()
      pairs.push(
        line.kind === 'header'
          ? { header: line.text }
          : { old: line, next: line },
      )
    }
  }
  flush()
  return pairs
}

export function ReviewChanges({
  task,
  run,
  onComment,
}: {
  task: Task
  run?: Run
  onComment?: (location: string) => void
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [attempt, reload] = useState(0)
  const [split, setSplit] = useState(false)
  const { id, workspace_path: path } = task
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    // Avoid fetching a full diff if the view is immediately unmounted.
    queueMicrotask(() => {
      if (controller.signal.aborted) return
      requestJson<Snapshot>('tasks/' + id + '/workspace/', {
        signal: controller.signal,
        cache: 'no-store',
      }).then(
        (data) => {
          if (!controller.signal.aborted) setSnapshot(data)
        },
        (cause: unknown) => {
          if (!controller.signal.aborted)
            setError(
              cause instanceof Error
                ? cause.message
                : 'Could not load changes.',
            )
        },
      )
    })
    return () => controller.abort()
  }, [id, path, attempt])
  if (!path) return <p>No workspace has been created yet.</p>
  const files = snapshot ? diffFiles(snapshot) : []
  return (
    <section className="change-review">
      <div className="evidence-heading">
        <div>
          <h2>
            {snapshot
              ? `${files.length} changed ${files.length === 1 ? 'file' : 'files'}`
              : 'Current workspace changes'}
          </h2>
          <small>
            Compared with{' '}
            {task.base_branch ||
              task.base_commit.slice(0, 8) ||
              'the task base'}
          </small>
        </div>
        <label className="review-view">
          Diff view
          <select
            className="field"
            value={split ? 'split' : 'unified'}
            onChange={(event) => setSplit(event.target.value === 'split')}
          >
            <option value="unified">Unified</option>
            <option value="split">Split</option>
          </select>
        </label>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !snapshot ? (
        <p role="status">Loading changes…</p>
      ) : (
        <>
          {run?.review_fingerprint && (
            <small>
              {snapshot.fingerprint === run.review_fingerprint
                ? 'Snapshot matches this attempt.'
                : 'Workspace differs from this attempt.'}
            </small>
          )}
          {onComment && (
            <p className="workflow-hint">
              Select + beside a line to leave feedback.
            </p>
          )}
          {snapshot.truncated && (
            <p className="feedback feedback-warning">
              Partial diff. Open the checkout for the full changes.
            </p>
          )}
          {files.map((file, fileIndex) => {
            const newTests = file.lines.filter(
              (line) =>
                line.kind === 'add' &&
                /^\s*(?:(?:async\s+)?def\s+test_|(?:test|it)(?:\.only)?\s*\()/.test(
                  line.text,
                ),
            ).length
            const cell = (line: DiffLine | undefined, side?: 'old' | 'new') => {
              if (!line) return <div className="diff-cell diff-empty" />
              const number = side === 'old' ? line.old : line.next
              return (
                <div className="diff-cell" data-kind={line.kind}>
                  {side !== 'new' && (
                    <span className="diff-number">{line.old}</span>
                  )}
                  {side !== 'old' && (
                    <span className="diff-number">{line.next}</span>
                  )}
                  <span className="diff-sign">
                    {line.kind === 'add'
                      ? '+'
                      : line.kind === 'remove'
                        ? '−'
                        : ' '}
                  </span>
                  <code>{line.text}</code>
                  {onComment && (number ?? line.old) != null && (
                    <button
                      type="button"
                      className="button diff-comment"
                      aria-label={`Leave feedback on ${file.name}, ${side === 'old' || !line.next ? 'old' : 'new'} line ${number ?? line.old}`}
                      onClick={() =>
                        onComment(
                          `${file.name}:${number ?? line.old}${side === 'old' || !line.next ? ' (before)' : ''}`,
                        )
                      }
                    >
                      +
                    </button>
                  )}
                </div>
              )
            }
            return (
              <details className="diff-file surface" open key={fileIndex}>
                <summary>
                  <code>{file.name}</code>
                  {newTests > 0 && (
                    <span className="check-pass">
                      {newTests} new {newTests === 1 ? 'test' : 'tests'}
                    </span>
                  )}
                  <span className="diff-count">
                    <b>+{file.added ?? 0}</b> <span>−{file.removed ?? 0}</span>
                  </span>
                </summary>
                <div
                  className="diff-scroll"
                  tabIndex={0}
                  role="region"
                  aria-label={`Diff for ${file.name}`}
                >
                  {split
                    ? splitRows(file.lines).map((pair, index) =>
                        pair.header ? (
                          <div className="diff-hunk" key={index}>
                            {pair.header}
                          </div>
                        ) : (
                          <div className="diff-pair" key={index}>
                            {cell(pair.old, 'old')}
                            {cell(pair.next, 'new')}
                          </div>
                        ),
                      )
                    : file.lines.map((line, index) =>
                        line.kind === 'header' ? (
                          <div className="diff-hunk" key={index}>
                            {line.text}
                          </div>
                        ) : (
                          <div key={index}>{cell(line)}</div>
                        ),
                      )}
                  {!file.lines.length && <p>No text diff available.</p>}
                </div>
              </details>
            )
          })}
          {!files.length &&
            (snapshot.diff ? (
              <pre className="diff-scroll">{snapshot.diff}</pre>
            ) : (
              <p>No changes.</p>
            ))}
        </>
      )}
      <button
        className="button button-secondary"
        onClick={() => {
          setSnapshot(undefined)
          setError('')
          reload((count) => count + 1)
        }}
      >
        Refresh changes
      </button>
    </section>
  )
}
