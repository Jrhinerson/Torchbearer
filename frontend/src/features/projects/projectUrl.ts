export function projectUrl(project = '') {
  const params = new URLSearchParams()
  if (project) params.set('project', project)
  return params.size ? `/?${params}` : '/'
}
