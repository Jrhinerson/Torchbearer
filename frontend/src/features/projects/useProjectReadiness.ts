import { useEffect, useState } from 'react'
import { getProjectReadiness, type ProjectReadiness } from './api'
import { useProjects } from './projectState'

export function useProjectReadiness(
  projectId: string | undefined,
  enabled = true,
) {
  const { clones } = useProjects()
  const cloneState = clones.find(
    (clone) => clone.project_id === projectId,
  )?.state
  const [result, setResult] = useState<{
    id: string
    readiness: ProjectReadiness
  }>()
  useEffect(() => {
    if (!enabled || !projectId) return
    const id = projectId
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const readiness = await getProjectReadiness(id, controller.signal)
        if (!controller.signal.aborted) setResult({ id, readiness })
      } catch {
        // A later poll or the action itself will retry the readiness check.
      } finally {
        if (!controller.signal.aborted)
          timer = setTimeout(read, document.hidden ? 30000 : 6000)
      }
    }
    void read()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [projectId, enabled, cloneState])

  return result?.id === projectId ? result?.readiness : undefined
}
