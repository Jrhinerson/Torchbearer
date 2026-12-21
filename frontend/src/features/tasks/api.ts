import { requestJson, requestJsonWithMetadata } from '../../lib/api'
import type { Project } from '../projects/api'

export type Stage = 'plan' | 'integrate' | 'code_review'
export type SupportStage = 'refine' | 'retro'
export type Agent = 'codex' | 'claude' | 'pi' | 'antigravity' | 'opencode'
export type Approach = 'frontier' | 'local_only'
export type FrontierAgent = Exclude<Agent, 'pi'>
export type WorkspaceMode = 'worktree' | 'local'
export interface AgentModel {
  id: string
  label: string
  thinking_levels: string[]
  speeds: string[]
}
export const thinkingLabel = (level: string) =>
  ({
    default: 'Default',
    off: 'Off',
    minimal: 'Minimal',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra High',
    max: 'Max',
    ultra: 'Ultra',
  })[level] ?? level
export interface ChatSettings {
  agent?: Agent
  model?: string
  thinking?: string
  speed?: string
  sandbox?: 'default' | 'read-only' | 'workspace-write'
}
export interface Repository {
  id: string
  name: string
  path: string
}
export interface Routing {
  read_only?: boolean
  agents: {
    id: Agent
    label: string
    kind: 'frontier' | 'local'
    available: boolean
    interactive?: boolean
    steering?: boolean
    images?: boolean
    models?: AgentModel[]
    capability_note?: string
    sandboxes?: string[]
  }[]
  approaches: { id: Approach; label: string }[]
  worker: {
    available: boolean
    heartbeat: string | null
    active_run: string | null
    capacity?: number
  }
}

export type RunState =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'blocked'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
export interface RunSummary {
  id: string
  stage: Stage | SupportStage | 'test'
  agent: Agent
  state: RunState
  sequence: number
  error: string
  cancel_requested: boolean
}
export interface RunActivityItem {
  id: string
  label: string
  target: string
  status: 'running' | 'complete' | 'failed'
  duration_ms: number | null
  started_at?: string | null
}
type TokenMetric =
  'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_write_tokens'
type UsageMetric = TokenMetric | 'estimated_cost_usd'
type RunUsage = Partial<Record<TokenMetric, number>> & {
  estimated_cost_usd?: string
  models: string[]
  partial_metrics: UsageMetric[]
}
type UsageTotal<T> = { value: T | null; complete: boolean }
export interface TaskUsageSummary {
  attempts: number
  duration_ms: number | null
  metrics: Record<TokenMetric, UsageTotal<number>> & {
    estimated_cost_usd: UsageTotal<string>
  }
}
export interface Run extends RunSummary {
  session?: number | null
  execution_settings?: ChatSettings & { effective_sandbox?: string }
  result: {
    outcome?: string
    summary?: string
    details?: string
    tests?: { command: string; outcome: string; details: string }[]
    workflow_steps?: {
      step_id: string
      outcome: string
      summary: string
      test_indexes: number[]
    }[]
    artifacts?: { decision: DecisionArtifact | null }
  }
  log: string
  activity?: RunActivityItem[]
  live_text?: string
  usage?: RunUsage | null
  duration_ms?: number | null
  feedback: string
  cli_version: string
  review_fingerprint: string
  created_at: string
  started_at: string | null
  finished_at: string | null
  input_context?: {
    conversation_context?: { name: string; kind: 'image' | 'workspace_file' }[]
    provider_commands?: { name: string; description: string }[]
    artifacts?: {
      implementation?: {
        run_id: string
        result: Run['result']
      }
    }
  }
}
export interface Decision {
  id: number
  action: string
  from_stage: string
  to_stage: string
  feedback: string
  created_at: string
}
export interface RunHistory {
  read_only?: boolean
  runs: Run[]
  decisions: Decision[]
  older_before?: number | null
}
export interface DecisionArtifact {
  question: string
  findings: { summary: string; source: string }[]
  options: { name: string; tradeoffs: string }[]
  recommendation: string
  limitations: string
}
export interface WorkflowSnapshot {
  schema_version: number
  key: string
  name: string
  definition_version: number
  execution_mode: 'legacy' | 'code_change' | 'decision'
  result_contract: number
  steps: { id: string; label: string; stage: Stage; conditional: boolean }[]
  stage_labels: Partial<Record<Stage | 'final_approval', string>>
}

export interface Task {
  github_issue_snapshot?: GitHubIssueSnapshot
  github_issue_current?: GitHubIssueSnapshot
  github_issue_version?: string
  github_issue_reviewed?: string
  github_refreshed_at?: string | null
  github_pull?: GitHubPull | null
  archived_at?: string | null
  chat_settings?: Partial<Record<Stage | SupportStage, ChatSettings>>
  id: string
  title: string
  description: string
  github_repository: string
  github_issue_number: number | null
  work_type: string | null
  workflow_snapshot: WorkflowSnapshot
  project: Project | null
  repository: string | null
  routing_mode: Approach | null
  frontier_agent: FrontierAgent | null
  stage_agents: Partial<Record<Stage | SupportStage, Agent>>
  next_stage: Stage | 'final_approval' | null
  status: 'backlog' | Stage | 'final_approval'
  revision: number
  completed_at: string | null
  latest_run: RunSummary | null
  workspace_mode: WorkspaceMode
  base_branch: string
  workspace_path: string
  branch: string
  base_commit: string
  created_at: string
  updated_at: string
  operations?: {
    group: 'backlog' | 'active' | 'needs_you' | 'done'
    reason: string
    state: string
    agent: Agent | null
    next_agent: Agent | null
    running: boolean
    stage_label: string
    workflow_name: string
    since?: string
    queue_position?: number | null
    request_id?: string | null
    live_status?: string
  }
}

export interface GitHubIssueSnapshot {
  id?: string
  title?: string
  body?: string
  state?: 'open' | 'closed'
  comments?: { id: string; author: string; body: string }[]
}

export interface GitHubPull {
  repository: string
  number: number
  base: string
  head_sha: string
  state: 'open' | 'closed' | 'draft' | 'merged'
  failed: boolean
  version: string
  reviewed: string
  refreshed_at: string | null
  cleanup_at: string | null
  completed_from_merge: boolean
}

export function hasGitHubUpdate(
  task: Pick<Task, 'github_issue_version' | 'github_issue_reviewed'>,
) {
  return Boolean(
    task.github_issue_version &&
    task.github_issue_version !== task.github_issue_reviewed,
  )
}

export function hasGitHubPullEvent(task: Pick<TaskCard, 'github_pull'>) {
  const pull = task.github_pull
  return Boolean(pull?.version && pull.version !== pull.reviewed)
}

export type TaskCard = Pick<
  Task,
  | 'id'
  | 'title'
  | 'github_repository'
  | 'github_issue_number'
  | 'github_issue_version'
  | 'github_issue_reviewed'
  | 'routing_mode'
  | 'stage_agents'
  | 'status'
  | 'revision'
  | 'completed_at'
  | 'created_at'
  | 'updated_at'
  | 'operations'
> & {
  github_pull?: Pick<
    GitHubPull,
    'repository' | 'number' | 'failed' | 'version' | 'reviewed'
  > | null
  project: Pick<
    Project,
    'id' | 'name' | 'path' | 'removed' | 'icon' | 'color' | 'emblem'
  > | null
  workflow_snapshot: Pick<
    WorkflowSnapshot,
    'name' | 'steps' | 'execution_mode' | 'stage_labels'
  >
  latest_run: Pick<RunSummary, 'id' | 'stage' | 'agent' | 'state'> | null
}

export interface OperationsSummary {
  next_queued?: string | null
  read_only?: boolean
  change_cursor?: number
  project_activity?: Record<string, Partial<Record<OperationsGroup, number>>>
  counts: Record<'backlog' | 'active' | 'needs_you' | 'done', number>
  agents: (Routing['agents'][number] & { queued: number; running: number })[]
  worker: Routing['worker']
  observed_at: string
  filters: { project: string; q: string }
}

export type OperationsGroup = keyof OperationsSummary['counts']

export interface OperationsOverview extends OperationsSummary {
  tasks: TaskCard[]
  github_update_count?: number
  cursors?: Partial<Record<OperationsGroup, string>>
  order?: string[]
}

export const operationsPageSize = 24

export function getOperations(
  signal?: AbortSignal,
  project = '',
  limits: Partial<Record<OperationsGroup, number>> = {},
  anchor?: string,
  page?: { group: OperationsGroup; cursor?: string },
  previous?: OperationsOverview,
  query = '',
) {
  const params = new URLSearchParams({ q: query, project, view: 'board' })
  for (const [group, limit] of Object.entries(limits)) {
    params.set(`limit_${group}`, String(limit))
  }
  if (anchor) params.set('anchor', anchor)
  if (page) {
    params.set('group', page.group)
    if (page.cursor) params.set('cursor', page.cursor)
  }
  if (previous?.change_cursor !== undefined && previous.tasks.length <= 128) {
    params.set('since', String(previous.change_cursor))
    params.set(
      'known',
      previous.tasks.map(({ id }) => id.replaceAll('-', '')).join(','),
    )
    params.set('worker_available', previous.worker.available ? '1' : '0')
  }
  return requestJson<OperationsOverview>(`operations/?${params}`, { signal })
}

export function reconcileOperations(
  previous: OperationsOverview | undefined,
  response: OperationsOverview,
) {
  if (!response.order) return response
  const byId = new Map(previous?.tasks.map((task) => [task.id, task]))
  for (const task of response.tasks) byId.set(task.id, task)
  const ordered = response.order.map((id) => {
    const task = byId.get(id)
    if (!task) throw new Error('The Operations update is missing a task.')
    return task
  })
  const sameCards =
    previous &&
    ordered.length === previous.tasks.length &&
    ordered.every((task, index) => task === previous.tasks[index])
  return { ...response, tasks: sameCards ? previous.tasks : ordered }
}

export const getOperationsSummary = (signal: AbortSignal, project: string) =>
  requestJson<OperationsSummary>(
    `operations/?${new URLSearchParams({ project, view: 'summary' })}`,
    { signal },
  )

export function watchOperations(cursor: number, refresh: () => void) {
  if (typeof EventSource === 'undefined') return
  const events = new EventSource(`/api/v1/operations/events/?after=${cursor}`)
  events.addEventListener('change', refresh)
  return events
}

export interface FlowNode {
  id: string
  label: string
  kind: 'stage' | 'gate' | 'procedure'
  stage?: Stage
  agent: Agent | 'human' | null
  state: string
  accepted?: boolean
  run_id: string | null
}
export interface TaskFlowData extends RunHistory {
  history_token?: string
  history_unchanged?: boolean
  usage_summary?: TaskUsageSummary
  actions: {
    action: TaskAction | 'cancel' | 'settings'
    label: string
    enabled: boolean
    reason: string
    requires_fingerprint: boolean
  }[]
  task: Task
  task_id: string
  revision: number
  latest_run_id: string | null
  current_step: {
    stage: Stage | SupportStage | 'final_approval'
    node_id: string | null
  } | null
  nodes: FlowNode[]
  edges: {
    source: string
    target: string
    kind: string
    decision_id?: number
  }[]
  operations: NonNullable<Task['operations']>
}
export const getTaskFlow = (id: string, signal?: AbortSignal) =>
  requestJson<TaskFlowData>(`tasks/${id}/flow/`, { signal })
export const getTaskFlowUpdate = (
  id: string,
  signal: AbortSignal,
  etag?: string,
  historyToken?: string,
) =>
  requestJsonWithMetadata<TaskFlowData>(`tasks/${id}/flow/`, {
    signal,
    cache: 'no-store',
    headers: {
      'X-Torchbearer-History': 'recent',
      ...(historyToken && { 'X-Torchbearer-History-Token': historyToken }),
      ...(etag && { 'If-None-Match': etag }),
    },
  })

export const getOlderRuns = (
  taskId: string,
  before: number,
  signal: AbortSignal,
) =>
  requestJson<Pick<RunHistory, 'runs' | 'older_before'>>(
    `tasks/${taskId}/runs/?before=${before}`,
    { signal },
  )

export const getHistoricalRun = (
  taskId: string,
  runId: string,
  signal: AbortSignal,
) =>
  requestJson<Run>(
    `tasks/${taskId}/runs/?${new URLSearchParams({ run: runId })}`,
    { signal },
  )
export const getWorkspaceFingerprint = (id: string, signal: AbortSignal) =>
  requestJson<{ fingerprint: string }>(
    `tasks/${id}/workspace/?fingerprint=1&reuse=1`,
    {
      signal,
      cache: 'no-store',
    },
  )

export function listTasks(
  signal?: AbortSignal,
  { includeArchived = false } = {},
) {
  return requestJson<Task[]>(
    includeArchived ? 'tasks/?include_archived=1' : 'tasks/',
    { signal },
  )
}

export function getTask(id: string, signal?: AbortSignal) {
  return requestJson<Task>(`tasks/${encodeURIComponent(id)}/`, {
    signal,
    cache: 'no-store',
  })
}

export function githubIssueUrl(repository: string, number: number) {
  const path = repository.split('/').map(encodeURIComponent).join('/')
  return `https://github.com/${path}/issues/${number}`
}

export async function writeJson<T>(
  path: string,
  method: string,
  body?: unknown,
  signal?: AbortSignal,
) {
  const { csrfToken } = await requestJson<{ csrfToken: string }>('csrf/', {
    signal,
  })
  return requestJson<T>(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
}

export interface ConversationInput {
  id: string
  run: string
  kind: 'queue' | 'steer'
  state: 'pending' | 'sending' | 'sent' | 'failed'
  text: string
  error: string
}

export interface ConversationRequest {
  id: string
  run: string
  kind: 'question' | 'permission'
  title: string
  detail: string
  fields: {
    id: string
    label: string
    free_text?: boolean
    options?: {
      id: string
      label: string
      description?: string
      recommended?: boolean
    }[]
  }[]
  expired: boolean
  answered: boolean
}

export const getConversationRequests = (taskId: string, signal?: AbortSignal) =>
  requestJson<ConversationRequest[]>(`tasks/${taskId}/requests/`, { signal })

export const answerConversationRequest = (
  taskId: string,
  id: string,
  answers: Record<string, string>,
  instructions = '',
) =>
  writeJson<ConversationRequest>(`tasks/${taskId}/requests/${id}/`, 'POST', {
    answers,
    instructions,
  })

export const getConversationInputs = (taskId: string, signal?: AbortSignal) =>
  requestJson<ConversationInput[]>(`tasks/${taskId}/inputs/`, { signal })

export const sendConversationInput = (
  taskId: string,
  input: Pick<ConversationInput, 'id' | 'run' | 'kind' | 'text'> & {
    attachments?: string[]
  },
) => writeJson<ConversationInput>(`tasks/${taskId}/inputs/`, 'POST', input)

export interface ConversationAttachment {
  id: string
  name: string
  mime: string
}

export const getConversationAttachments = (
  taskId: string,
  signal: AbortSignal,
) =>
  requestJson<ConversationAttachment[]>(`tasks/${taskId}/attachments/`, {
    signal,
  })

export const addConversationAttachment = (
  taskId: string,
  name: string,
  image = '',
) =>
  writeJson<ConversationAttachment>(`tasks/${taskId}/attachments/`, 'POST', {
    name,
    image,
  })

export const removeConversationAttachment = (taskId: string, id: string) =>
  writeJson<void>(`tasks/${taskId}/attachments/${id}/`, 'DELETE')

export const changeConversationInput = (
  taskId: string,
  id: string,
  text?: string,
) =>
  writeJson<ConversationInput[]>(
    `tasks/${taskId}/inputs/${id}/`,
    text === undefined ? 'DELETE' : 'PATCH',
    text === undefined ? undefined : { text },
  )

export function routingForAgent(agent: Agent) {
  return {
    routing_mode: agent === 'pi' ? 'local_only' : 'frontier',
    frontier_agent: agent === 'pi' ? null : agent,
  } as const
}

export function createTask({
  title,
  description,
  agent,
  projectId,
  workType,
  workspaceMode,
  baseBranch,
  githubIssue,
}: {
  title: string
  description: string
  agent: Agent | null
  projectId: string | null
  workType?: string
  workspaceMode?: WorkspaceMode
  baseBranch?: string
  githubIssue?: { repository: string; number: number }
}) {
  return writeJson<Task>('tasks/', 'POST', {
    title: title.trim(),
    description: description.trim(),
    ...(agent && routingForAgent(agent)),
    project_id: projectId,
    workspace_mode: workspaceMode,
    base_branch: baseBranch,
    ...(workType
      ? { work_type: workType }
      : { inherit_project_work_type: true }),
    ...(githubIssue
      ? {
          github_repository: githubIssue.repository,
          github_issue_number: githubIssue.number,
        }
      : {}),
  })
}

export function deleteTask(id: string) {
  return writeJson<void>(`tasks/${encodeURIComponent(id)}/`, 'DELETE')
}

export const getRouting = (signal?: AbortSignal, discover = true) =>
  requestJson<Routing>('routing/', {
    signal,
    headers: discover ? undefined : { 'X-Torchbearer-Routing': 'availability' },
  })
export const agentLabel = (agent: Agent, routing: Routing | null) =>
  routing?.agents.find((entry) => entry.id === agent)?.label ?? agent
export const listRepositories = (signal?: AbortSignal) =>
  requestJson<Repository[]>('repositories/', { signal })
export type TaskSettingsUpdate = Partial<
  Pick<Task, 'title' | 'description' | 'workspace_mode' | 'base_branch'>
> & {
  project_id?: string | null
  chat_stage?: Stage | SupportStage
  chat_settings?: ChatSettings
  repository?: string | null
  routing_mode?: Approach
  frontier_agent?: FrontierAgent | null
  work_type?: string
  refresh_workflow?: boolean
}

export const updateTaskSettings = (task: Task, settings: TaskSettingsUpdate) =>
  writeJson<Task>(`tasks/${task.id}/`, 'PATCH', {
    revision: task.revision,
    ...settings,
  })

export type TaskAction =
  | 'start'
  | 'plan_message'
  | 'approve'
  | 'retry'
  | 'retry_checks'
  | 'revise'
  | 'send_back'
  | 'final_approve'
  | 'refine'
  | 'retro'
export const performAction = (
  task: Task,
  action: TaskAction,
  run?: Run,
  feedback = '',
  attachments: string[] = [],
) =>
  writeJson<Task>(`tasks/${task.id}/actions/`, 'POST', {
    action,
    revision: task.revision,
    ...(run ? { run_id: run.id, fingerprint: run.review_fingerprint } : {}),
    feedback,
    ...(attachments.length ? { attachments } : {}),
  })
export const cancelRun = (task: Task) =>
  writeJson<Task>(
    `tasks/${task.id}/runs/${task.latest_run!.id}/cancel/`,
    'POST',
  )
export const getRuns = (id: string, signal?: AbortSignal) =>
  requestJson<RunHistory>(`tasks/${id}/runs/`, { signal })
