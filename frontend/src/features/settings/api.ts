import { requestJson } from '../../lib/api'

export interface GitHubConnection {
  last_successful_refresh?: string | null
  available: boolean
  unavailable_reason: string
  account: {
    id: number
    login: string
    name: string
    avatar_url?: string
    connected_at: string
    reauthorization_required: boolean
  } | null
}

export interface GitHubCLIAccount {
  login: string
  active: boolean
}

export type GitHubHealth = Record<
  'repositories' | 'projects' | 'pull_requests' | 'checks' | 'git',
  { status: 'available' | 'unavailable' | 'unknown'; detail: string }
>

export function getGitHubConnection(signal?: AbortSignal) {
  return requestJson<GitHubConnection>('connections/github/', {
    signal,
    cache: 'no-store',
  })
}

async function connectionRequest<T>(
  path: string,
  {
    method = 'POST',
    login,
    signal,
  }: { method?: string; login?: string; signal?: AbortSignal } = {},
) {
  const { csrfToken } = await requestJson<{ csrfToken: string }>('csrf/', {
    signal,
  })
  return requestJson<T>(`connections/github/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken },
    body: login ? JSON.stringify({ login }) : undefined,
    signal,
  })
}

export const scanGitHub = () =>
  connectionRequest<{ accounts: GitHubCLIAccount[]; guidance: string }>('scan/')
export const autoConnectGitHub = (signal?: AbortSignal) =>
  connectionRequest<GitHubConnection>('auto-connect/', { signal })
export const connectGitHub = (login: string) =>
  connectionRequest<GitHubConnection>('connect/', { login })
export const disconnectGitHub = () =>
  connectionRequest<GitHubConnection>('', { method: 'DELETE' })
export const verifyGitHubConnection = (signal?: AbortSignal) =>
  connectionRequest<GitHubConnection>('verify/', { signal })
export const getGitHubHealth = (signal?: AbortSignal) =>
  connectionRequest<GitHubHealth>('health/', { signal })
