import type { Approach, FrontierAgent } from '../tasks/api'
import { requestJson } from '../../lib/api'

export interface Project {
  id: string
  name: string
  path: string
  archived: boolean
  removed: boolean
  archived_at: string | null
  pinned_at: string | null
  revision: number
  default_routing_mode: Approach | null
  default_frontier_agent: FrontierAgent | null
  default_work_type: string | null
  github_repository?: string
  github_repository_id?: number | null
  github_project_node?: string
  github_base_branch?: string
  github_workflow?: string | null
  github_branch_pattern?: string
  github_refresh_issues?: boolean
  github_default_source?: boolean
  icon: 'folder' | 'code' | 'book' | 'tool'
  color: 'gold' | 'blue' | 'green' | 'purple'
  emblem: { monogram: string; color: string } | null
  created_at: string
  updated_at: string
}

interface FolderLocation {
  name: string
  path: string
}

export interface FolderListing {
  path: string
  parent: string | null
  is_repository: boolean
  breadcrumbs: FolderLocation[]
  locations: FolderLocation[]
  folders: (FolderLocation & { is_repository: boolean })[]
}

export function isActiveProject(project: Project) {
  return !project.removed && !project.archived_at
}

export function listProjects(signal?: AbortSignal, state = 'active') {
  return requestJson<Project[]>(
    state === 'active' ? 'projects/' : `projects/?state=${state}`,
    { signal },
  )
}

async function projectRequest<T>(
  path: string,
  method: string,
  body?: unknown,
  signal?: AbortSignal,
) {
  const { csrfToken } = await requestJson<{ csrfToken: string }>('csrf/', {
    signal,
  })
  return requestJson<T>(`projects/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
}

export interface ProjectReadiness {
  state:
    | 'ready'
    | 'folder'
    | 'uncommitted'
    | 'missing'
    | 'inaccessible'
    | 'git_unavailable'
    | 'cloning'
    | 'clone_failed'
  message: string
}

export function getProjectReadiness(id: string, signal?: AbortSignal) {
  return requestJson<ProjectReadiness>(
    `projects/${encodeURIComponent(id)}/readiness/`,
    { signal, cache: 'no-store' },
  )
}

export interface ProjectBranches {
  ready: boolean
  current_branch: string | null
  branches: string[]
  github_origin?: string
}

export function getProjectBranches(id: string, signal: AbortSignal) {
  return requestJson<ProjectBranches>(
    `projects/${encodeURIComponent(id)}/branches/`,
    { signal, cache: 'no-store' },
  )
}

export interface ProjectClone {
  id: string
  project_id: string
  state:
    'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
  stage: string
  attempt: number
  progress: number | null
  error: string
  cancel_requested: boolean
  stalled: boolean
  worker_interrupted: boolean
}

export function cloneIsActive(clone: ProjectClone) {
  return clone.state === 'queued' || clone.state === 'running'
}

export function listClones(signal?: AbortSignal) {
  return requestJson<ProjectClone[]>('projects/clones/', {
    signal,
    cache: 'no-store',
  })
}

export function startClone(data: {
  name?: string
  path: string
  url: string
  request_key: string
}) {
  return projectRequest<{ project: Project; operation: ProjectClone }>(
    'clones/',
    'POST',
    data,
  )
}

export function changeClone(id: string, action: 'cancel' | 'retry') {
  return projectRequest<ProjectClone>(
    `clones/${encodeURIComponent(id)}/`,
    'POST',
    { action },
  )
}

export function addProject(data: {
  name?: string
  path: string
  source: 'local' | 'clone'
  url?: string
}) {
  return projectRequest<Project>('', 'POST', data)
}

export type ProjectUpdate = Partial<
  Pick<
    Project,
    | 'name'
    | 'removed'
    | 'default_routing_mode'
    | 'default_frontier_agent'
    | 'default_work_type'
    | 'github_repository'
    | 'github_project_node'
    | 'github_base_branch'
    | 'github_workflow'
    | 'github_branch_pattern'
    | 'github_refresh_issues'
    | 'github_default_source'
    | 'icon'
    | 'color'
  >
> & { pinned?: boolean; archive?: boolean }

export function updateProject(project: Project, changes: ProjectUpdate) {
  return projectRequest<Project>(`${project.id}/`, 'PATCH', {
    ...changes,
    revision: project.revision,
  })
}

export function renameProject(id: string, name: string, revision: number) {
  return projectRequest<Project>(`${encodeURIComponent(id)}/`, 'PATCH', {
    name,
    revision,
  })
}

export function removeProject(id: string, revision: number) {
  return projectRequest<void>(`${encodeURIComponent(id)}/`, 'DELETE', {
    revision,
  })
}

export interface GitHubRepository {
  name: string
  private: boolean
  clone_url: string
  ssh_url: string
}

export function findGitHubRepositories(
  repository: string,
  cursor: string,
  signal?: AbortSignal,
) {
  return projectRequest<{
    repositories: GitHubRepository[]
    next: string | null
  }>('github/', 'POST', { repository, cursor }, signal)
}

export function getProjectsRoot(signal?: AbortSignal) {
  return requestJson<{ root: string }>('projects/new/', { signal })
}

export function createManagedProject(name: string, parent?: string) {
  return projectRequest<{ project: Project; warning: string }>('new/', 'POST', {
    name,
    parent,
  })
}

export function browseFolders(path?: string, signal?: AbortSignal) {
  return projectRequest<FolderListing>(
    'folders/',
    'POST',
    path ? { path } : {},
    signal,
  )
}
