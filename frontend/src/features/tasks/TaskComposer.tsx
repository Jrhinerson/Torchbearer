import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError } from '../../lib/api'
import { getProjectBranches } from '../projects/api'
import type { Project, ProjectBranches } from '../projects/api'
import ProjectPicker from '../projects/ProjectPicker'
import { useProjects } from '../projects/projectState'
import { navigateTo } from '../../lib/navigation'
import { workspaceUrl } from './workspaceUrl'
import { AgentLogo } from './TaskAgent'
import {
  performAction,
  createTask,
  getTask,
  githubIssueUrl,
  updateTaskSettings,
} from './api'
import type { Repository, Routing, Task, TaskSettingsUpdate } from './api'
import type { GitHubIssue } from './GitHubIssuePicker'
import { canEditBacklogTask } from './taskCardStatus'
import { TaskDraftProvider, useTaskDraft } from './taskDraft'
import type { TaskDraft } from './taskDraft'
import { RoutingFields } from './TaskRouting'
import { WorkflowChoice } from './WorkflowChoice'

export type TaskComposerMode =
  { kind: 'create'; issue?: GitHubIssue } | { kind: 'edit'; task: Task }

interface Props {
  mode: TaskComposerMode
  routing: Routing | null
  repositories: Repository[]
  scope: string
  onStartError: (message: string) => void
  onImport?: () => void
  onClose: () => void
  onSave: (task: Task) => void
  onProjectChange?: (project: Project) => void
}

function draftFromTask(task: Task): TaskDraft {
  return {
    title: task.title,
    description: task.description,
    project: task.project,
    routingMode: task.routing_mode,
    frontier: task.frontier_agent,
    workType: task.work_type,
    workspaceMode: task.workspace_mode,
    baseBranch: task.base_branch,
    fresh: false,
  }
}

export default function TaskComposer(props: Props) {
  if (props.mode.kind === 'edit') {
    return (
      <TaskDraftProvider initialDraft={draftFromTask(props.mode.task)}>
        <ComposerDialog {...props} />
      </TaskDraftProvider>
    )
  }
  return <ComposerDialog {...props} />
}

function ComposerDialog({
  mode,
  scope,
  onImport,
  onStartError,
  routing,
  repositories,
  onClose,
  onSave,
  onProjectChange,
}: Props) {
  const { draft, update, reset, inherit, selectProject, replace } =
    useTaskDraft()
  const { projects, clones } = useProjects()
  const [task, setTask] = useState(mode.kind === 'edit' ? mode.task : null)
  const [issueDraft, setIssueDraft] = useState(
    mode.kind === 'create' ? mode.issue : undefined,
  )
  const [clearLegacyRepository, setClearLegacyRepository] = useState(false)
  const [workflowReady, setWorkflowReady] = useState(false)
  const [refreshWorkflow, setRefreshWorkflow] = useState(false)
  const [projectBusy, setProjectBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [conflict, setConflict] = useState<'stale' | 'locked' | null>(null)
  const [branchLookup, setBranchLookup] = useState<{
    projectId: string
    info?: ProjectBranches
  }>()
  const [custom, setCustom] = useState(!!task)
  const [branchAttempt, setBranchAttempt] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)

  const project =
    projects.find((item) => item.id === draft.project?.id) ?? draft.project
  const projectId = project?.id ?? null
  const cloneState = clones.find(
    (clone) => clone.project_id === projectId,
  )?.state
  const defaultRouting = project?.default_routing_mode ?? 'frontier'
  const defaultFrontier = project?.default_frontier_agent ?? 'codex'
  const defaultWorkType = project?.default_work_type ?? 'maintenance'
  const routingMode = draft.routingMode ?? defaultRouting
  const frontier = draft.frontier ?? defaultFrontier
  const workType = task ? draft.workType : (draft.workType ?? defaultWorkType)
  const overridden = task
    ? routingMode !== defaultRouting ||
      (routingMode !== 'local_only' && frontier !== defaultFrontier) ||
      workType !== defaultWorkType
    : Boolean(draft.routingMode || draft.frontier || draft.workType)

  const branchResult =
    branchLookup?.projectId === projectId ? branchLookup : undefined
  const branches = branchResult?.info
  const localCheckout = draft.workspaceMode === 'local'
  const baseBranch = localCheckout ? '' : draft.baseBranch
  const branchUnavailable = Boolean(
    baseBranch && !branches?.branches.includes(baseBranch),
  )
  const workspaceReady =
    !projectId ||
    (localCheckout ? branches?.ready === true : !branchUnavailable)
  const canRefreshWorkflow = Boolean(
    task?.work_type && workType === task.work_type,
  )
  const legacyRepository =
    task && !task.project && !projectId && !clearLegacyRepository
      ? repositories.find((repository) => repository.id === task.repository)
      : undefined
  const issue =
    issueDraft ??
    (task?.github_repository && task.github_issue_number
      ? { repository: task.github_repository, number: task.github_issue_number }
      : undefined)
  const title = issueDraft?.title ?? draft.title
  const description = issueDraft?.body ?? draft.description
  const heading = task ? 'Edit task' : 'New task'
  const formBusy = saving || projectBusy || reloading

  const changes: TaskSettingsUpdate = {}
  if (task) {
    const projectChanged =
      projectId !== (task.project?.id ?? null) || clearLegacyRepository
    if (title !== task.title) changes.title = title.trim()
    if (description !== task.description)
      changes.description = description.trim()
    if (projectChanged) changes.project_id = projectId
    if (
      projectId &&
      (projectChanged || draft.workspaceMode !== task.workspace_mode)
    )
      changes.workspace_mode = draft.workspaceMode
    if (projectId && (projectChanged || baseBranch !== task.base_branch))
      changes.base_branch = baseBranch
    if (routingMode !== task.routing_mode) changes.routing_mode = routingMode
    const selectedAgent = routingMode === 'local_only' ? null : frontier
    if (selectedAgent !== task.frontier_agent)
      changes.frontier_agent = selectedAgent
    if (workType && workType !== task.work_type) changes.work_type = workType
    if (canRefreshWorkflow && refreshWorkflow) changes.refresh_workflow = true
  }
  const checkoutChanged =
    !task ||
    'project_id' in changes ||
    'workspace_mode' in changes ||
    'base_branch' in changes
  const workflowChanged = !task || changes.work_type || changes.refresh_workflow
  const canSave =
    !formBusy &&
    !conflict &&
    (!checkoutChanged || workspaceReady) &&
    (!workflowChanged || workflowReady) &&
    (!task || Object.keys(changes).length > 0)

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    // A keyboard or pinch zoom can shrink and pan the visible area without
    // resizing the layout viewport that positions a native modal.
    const viewport = window.visualViewport
    const fit = () => {
      if (!viewport) return
      const { width, height, offsetTop, offsetLeft } = viewport
      element.style.setProperty('--visible-width', width + 'px')
      element.style.setProperty('--visible-height', height + 'px')
      element.style.setProperty('--visible-top', offsetTop + 'px')
      element.style.setProperty('--visible-left', offsetLeft + 'px')
      // Narrow dialogs need extra room for the stacked action buttons.
      const stackedActions = width <= 480
      element.toggleAttribute(
        'data-compact',
        height < (stackedActions ? 544 : 432),
      )
    }
    fit()
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    if (!element.open) element.showModal()
    titleInput.current?.focus()
    return () => {
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
    }
  }, [])

  useEffect(() => {
    if (!projectId) return
    const controller = new AbortController()
    void getProjectBranches(projectId, controller.signal).then(
      (info) => {
        if (!controller.signal.aborted) {
          setBranchLookup({ projectId, info })
          if (baseBranch && !info.branches.includes(baseBranch)) setCustom(true)
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setBranchLookup({ projectId })
          setCustom(true)
        }
      },
    )
    return () => controller.abort()
  }, [projectId, cloneState, branchAttempt, baseBranch])

  function restoreProjectDefaults() {
    if (task) {
      replace({
        ...draft,
        routingMode: defaultRouting,
        frontier: defaultFrontier,
        workType: defaultWorkType,
      })
      setRefreshWorkflow(false)
    } else {
      inherit()
    }
  }

  async function reloadTask() {
    if (!task || formBusy) return
    setReloading(true)
    try {
      const latest = await getTask(task.id)
      if (!canEditBacklogTask(latest)) {
        setConflict('locked')
        setSaveError(
          'Agent work has started. Open the task workspace to continue.',
        )
        return
      }
      setTask(latest)
      replace(draftFromTask(latest))
      setClearLegacyRepository(false)
      setRefreshWorkflow(false)
      setConflict(null)
      setSaveError('')
      requestAnimationFrame(() => titleInput.current?.focus())
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : 'Could not reload the task.',
      )
    } finally {
      setReloading(false)
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSave) return
    const start =
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') ===
      'start'
    setSaving(true)
    setSaveError('')
    try {
      const saved = task
        ? await updateTaskSettings(task, changes)
        : await createTask({
            title,
            description,
            projectId,
            routingMode: draft.routingMode ?? undefined,
            frontier:
              routingMode === 'local_only'
                ? undefined
                : (draft.frontier ?? undefined),
            workType: draft.workType ?? undefined,
            workspaceMode: projectId ? draft.workspaceMode : undefined,
            baseBranch: projectId ? baseBranch || undefined : undefined,
            githubIssue: issueDraft,
          })
      if (!task && !issueDraft) reset(project)
      onSave(saved)
      if (start) {
        try {
          await performAction(saved, 'start')
        } catch (cause) {
          onClose()
          onStartError(
            'Task saved. Check the board before retrying planning. ' +
              (cause instanceof Error ? cause.message : ''),
          )
          return
        }
      }
      onClose()
      if (start) navigateTo(workspaceUrl(saved.id, scope))
    } catch (error) {
      if (task && error instanceof ApiError && error.status === 409)
        setConflict('stale')
      setSaveError(
        error instanceof Error ? error.message : 'Could not save your task.',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="surface surface-overlay task-dialog task-composer"
      aria-labelledby="task-composer-heading"
      aria-describedby={issue ? 'task-composer-issue' : undefined}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        if (!formBusy) onClose()
      }}
    >
      <div className="dialog-heading">
        <div>
          <h2 id="task-composer-heading">{heading}</h2>
          {!task && <small>Create &amp; route work</small>}
        </div>
        {!task && !issue && onImport && (
          <button
            type="button"
            className="button button-quiet composer-import"
            disabled={formBusy}
            onClick={onImport}
          >
            Import from GitHub
          </button>
        )}
        <button
          type="button"
          className="button button-quiet button-icon close-dialog-button"
          aria-label={task ? 'Close task editor' : 'Close new task'}
          onClick={onClose}
          disabled={formBusy}
        >
          ×
        </button>
      </div>
      <form
        className="task-composer-form"
        onSubmit={handleSubmit}
        aria-labelledby="task-composer-heading"
      >
        <div className="task-composer-body">
          <div className="task-composer-name">
            <label className="field-label" htmlFor="task-title">
              Title <span className="required-mark">*</span>
            </label>
            <div className="task-composer-title">
              <input
                id="task-title"
                className="field"
                ref={titleInput}
                value={title}
                onChange={(event) => {
                  if (issueDraft)
                    setIssueDraft({ ...issueDraft, title: event.target.value })
                  else update('title', event.target.value)
                }}
                placeholder="What needs to happen?"
                maxLength={200}
                required
                disabled={formBusy}
              />
              {issue && (
                <a
                  id="task-composer-issue"
                  className="button button-link"
                  aria-label={`Open GitHub issue ${issue.repository}#${issue.number}`}
                  href={githubIssueUrl(issue.repository, issue.number)}
                  target="_blank"
                  rel="noreferrer"
                >
                  #{issue.number}
                </a>
              )}
            </div>
          </div>
          <div className="task-composer-description">
            <label className="field-label" htmlFor="task-description">
              Description <span className="optional">optional</span>
            </label>
            <textarea
              id="task-description"
              className="field"
              value={description}
              onChange={(event) => {
                if (issueDraft)
                  setIssueDraft({ ...issueDraft, body: event.target.value })
                else update('description', event.target.value)
              }}
              placeholder="Describe the goal, context, or a useful starting point."
              rows={8}
              maxLength={10000}
              disabled={formBusy}
            />
          </div>
          <section className="task-composer-details" aria-label="Task details">
            <ProjectPicker
              selected={project}
              onSelect={(next) => {
                if ((next?.id ?? null) !== projectId) setBranchLookup(undefined)
                if (!next && task?.repository && !task.project)
                  setClearLegacyRepository(true)
                selectProject(next)
              }}
              disabled={formBusy}
              onBusyChange={setProjectBusy}
              onProjectChange={(project) => onProjectChange?.(project)}
            />
            {legacyRepository && (
              <p className="workflow-hint">
                Execution repository: {legacyRepository.name}
              </p>
            )}
            <WorkflowChoice
              value={workType}
              legacy={task?.work_type === null}
              onChange={(value) => {
                setRefreshWorkflow(false)
                update('workType', value || null)
              }}
              disabled={formBusy}
              onReady={setWorkflowReady}
            />
            <div
              className="route-pills"
              role="group"
              aria-label="Agent routing"
            >
              {routing?.agents
                .filter((a) => a.kind === 'frontier' && a.id !== 'pi')
                .map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    disabled={formBusy}
                    title={a.available ? a.label : 'Not installed'}
                    className="button"
                    aria-pressed={
                      routingMode === 'frontier' && frontier === a.id
                    }
                    onClick={() => {
                      if (a.id !== 'pi') {
                        update('routingMode', 'frontier')
                        update('frontier', a.id)
                      }
                    }}
                  >
                    <AgentLogo agent={a.id} />
                    {a.label}
                  </button>
                ))}
              <button
                type="button"
                className="button"
                disabled={formBusy}
                aria-pressed={routingMode === 'hybrid'}
                onClick={() => update('routingMode', 'hybrid')}
              >
                Hybrid · {frontier} + Pi
              </button>
              <button
                type="button"
                className="button"
                disabled={formBusy}
                aria-pressed={routingMode === 'local_only'}
                onClick={() => update('routingMode', 'local_only')}
              >
                <AgentLogo agent="pi" />
                Local only
              </button>
            </div>
            {project && (
              <div className="project-default-hint">
                <p className="workflow-hint">
                  {overridden
                    ? 'Task settings override project defaults.'
                    : `Using task defaults for ${project.name}.`}
                </p>
                {overridden && (
                  <button
                    type="button"
                    className="button button-link"
                    disabled={formBusy}
                    onClick={restoreProjectDefaults}
                  >
                    Use project defaults
                  </button>
                )}
              </div>
            )}

            <details
              className="checkout-summary"
              open={custom}
              onToggle={(event) => setCustom(event.currentTarget.open)}
            >
              <summary>
                {project
                  ? localCheckout
                    ? 'Local checkout'
                    : 'New worktree from ' +
                      (baseBranch || branches?.current_branch || 'HEAD')
                  : 'No project'}{' '}
                ·{' '}
                {routingMode === 'local_only'
                  ? 'Pi'
                  : routingMode === 'hybrid'
                    ? frontier + ' → Pi → ' + frontier
                    : frontier}{' '}
                · Customize
              </summary>
              {projectId && (
                <div className="task-workspace-fields">
                  <div>
                    <label
                      className="field-label"
                      htmlFor="task-workspace-mode"
                    >
                      Checkout
                    </label>
                    <select
                      id="task-workspace-mode"
                      className="field"
                      value={draft.workspaceMode}
                      onChange={(event) =>
                        update(
                          'workspaceMode',
                          event.target.value === 'local' ? 'local' : 'worktree',
                        )
                      }
                      disabled={formBusy}
                    >
                      <option value="worktree">New worktree</option>
                      <option value="local" disabled={!branches?.ready}>
                        Local checkout
                      </option>
                    </select>
                  </div>
                  {!localCheckout && (
                    <div>
                      <label className="field-label" htmlFor="task-base-branch">
                        Base branch
                      </label>
                      <select
                        id="task-base-branch"
                        className="field"
                        value={baseBranch}
                        onChange={(event) =>
                          update('baseBranch', event.target.value)
                        }
                        disabled={formBusy || (!branches?.ready && !baseBranch)}
                      >
                        <option value="">
                          {branches?.current_branch
                            ? `Current checkout (${branches.current_branch})`
                            : 'Current checkout (HEAD)'}
                        </option>
                        {branchUnavailable && (
                          <option value={baseBranch}>
                            {baseBranch} (
                            {branchResult ? 'unavailable' : 'checking…'})
                          </option>
                        )}
                        {branches?.branches.map((branch) => (
                          <option value={branch} key={branch}>
                            {branch}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {localCheckout && branches?.ready && (
                    <p className="workflow-hint">
                      Agents work directly in the project folder, including
                      local changes. Current branch:{' '}
                      {branches.current_branch ?? 'detached HEAD'}.
                    </p>
                  )}
                  {branchResult && !branches && (
                    <p className="workflow-hint" role="status">
                      Could not load local Git branches.{' '}
                      <button
                        type="button"
                        className="button button-link"
                        disabled={formBusy}
                        onClick={() => {
                          setBranchLookup(undefined)
                          setBranchAttempt((value) => value + 1)
                        }}
                      >
                        Retry branches
                      </button>
                    </p>
                  )}
                </div>
              )}
              <RoutingFields
                mode={routingMode}
                frontier={frontier}
                routing={routing}
                disabled={formBusy}
                onMode={(value) => update('routingMode', value)}
                onFrontier={(value) => update('frontier', value)}
              />
            </details>
            {task && workType === task.work_type && (
              <p className="workflow-hint">
                Saved workflow: {task.workflow_snapshot.name} · version{' '}
                {task.workflow_snapshot.definition_version}
              </p>
            )}
            {canRefreshWorkflow && (
              <label className="workflow-hint">
                <input
                  type="checkbox"
                  checked={refreshWorkflow}
                  disabled={formBusy || !workflowReady}
                  onChange={(event) => setRefreshWorkflow(event.target.checked)}
                />{' '}
                Refresh workflow on save
              </label>
            )}
          </section>
        </div>
        {saveError && (
          <p className="feedback feedback-error form-error" role="alert">
            {saveError}{' '}
            {conflict === 'stale' && (
              <button
                type="button"
                className="button button-link"
                disabled={formBusy}
                onClick={() => void reloadTask()}
              >
                Discard edits and reload
              </button>
            )}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="button button-secondary"
            onClick={onClose}
            disabled={formBusy}
          >
            Cancel
          </button>
          <button
            type="submit"
            className={
              task ? 'button button-primary' : 'button button-secondary'
            }
            aria-busy={saving}
            disabled={!canSave}
          >
            {task
              ? saving
                ? 'Saving changes…'
                : 'Save changes'
              : saving
                ? 'Adding task…'
                : 'Add to backlog'}
            <span aria-hidden="true">↗</span>
          </button>
          {!task && (
            <button
              type="submit"
              value="start"
              className="button button-primary"
              title={
                !project ? 'Select a Git project to start planning' : undefined
              }
              disabled={!canSave || !project || !branches?.ready}
            >
              Create &amp; start planning <span aria-hidden="true">→</span>
            </button>
          )}
        </div>
      </form>
    </dialog>
  )
}
