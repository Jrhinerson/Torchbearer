export const workspacePath =
  /^\/tasks\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/workspace\/?$/

export function workspaceUrl(
  taskId: string,
  project: string,
  runId?: string | null,
) {
  const params = new URLSearchParams()
  if (project) params.set('project', project)
  if (runId) params.set('run', runId)
  const path = `/tasks/${taskId}/workspace`
  return params.size ? `${path}?${params}` : path
}
