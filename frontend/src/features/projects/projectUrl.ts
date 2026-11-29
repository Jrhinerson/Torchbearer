export function projectUrl(project = '', view = 'board') {
  const params = new URLSearchParams()
  if (project) params.set('project', project)
  if (view === 'activity') params.set('view', view)
  return params.size ? `/?${params}` : '/'
}
