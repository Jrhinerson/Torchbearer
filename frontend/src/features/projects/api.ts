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

export function addProject(data: {
  name?: string
  path: string
  source: 'local' | 'clone'
  url?: string
}) {
  return projectRequest<Project>('', 'POST', data)
}

export function updateProject(
  project: Project,
  changes: { pinned?: boolean; archive?: boolean; removed?: boolean },
) {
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
