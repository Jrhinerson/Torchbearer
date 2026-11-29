import { createContext, useContext, useState, type ReactNode } from 'react'
import type { Approach, FrontierAgent } from './api'
import type { Project } from '../projects/api'

interface TaskDraft {
  title: string
  description: string
  project: Project | null
  routingMode: Approach | null
  frontier: FrontierAgent | null
  workType: string | null
  fresh: boolean
}

const initial: TaskDraft = {
  title: '',
  description: '',
  project: null,
  routingMode: null,
  frontier: null,
  workType: null,
  fresh: true,
}

function useDraftState() {
  const [draft, setDraft] = useState(initial)
  function update<K extends keyof TaskDraft>(key: K, value: TaskDraft[K]) {
    setDraft((previous) => ({ ...previous, [key]: value, fresh: false }))
  }
  return {
    draft,
    update,
    prefill: (project: Project | null) =>
      setDraft((current) => ({ ...current, project })),
    reset: (project: Project | null) => setDraft({ ...initial, project }),
    inherit: () =>
      setDraft((current) => ({
        ...current,
        routingMode: null,
        frontier: null,
        workType: null,
      })),
  }
}

const Context = createContext<ReturnType<typeof useDraftState> | null>(null)

export function TaskDraftProvider({ children }: { children: ReactNode }) {
  const state = useDraftState()
  return <Context.Provider value={state}>{children}</Context.Provider>
}

export function useTaskDraft() {
  const state = useContext(Context)
  if (!state) throw new Error('Task draft provider is missing.')
  return state
}
