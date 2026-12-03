import { useEffect, useState } from 'react'
import { listWorkflowSkills } from './api'
import type { WorkflowSkill } from './api'

export function useSkillsCatalogue(active: boolean) {
  const [result, setResult] = useState<WorkflowSkill[] | string | null>(null)

  useEffect(() => {
    if (!active || result !== null) return
    const controller = new AbortController()
    listWorkflowSkills(controller.signal)
      .then((skills) => {
        if (!controller.signal.aborted) setResult(skills)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setResult(
            cause instanceof Error ? cause.message : 'Could not load skills.',
          )
      })
    return () => controller.abort()
  }, [active, result])

  return {
    skills: Array.isArray(result) ? result : null,
    error: typeof result === 'string' ? result : '',
    retry: () => setResult(null),
  }
}
