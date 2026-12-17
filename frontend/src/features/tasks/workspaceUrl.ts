export const workspacePath =
  /^\/tasks\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/workspace\/?$/

export function workspaceUrl(
  taskId: string,
  project: string,
  runId?: string | null,
  review = false,
) {
  const params = new URLSearchParams()
  if (project) params.set('project', project)
  if (runId) params.set('run', runId)
  if (review) params.set('review', '1')
  const path = `/tasks/${taskId}/workspace`
  return params.size ? `${path}?${params}` : path
}
