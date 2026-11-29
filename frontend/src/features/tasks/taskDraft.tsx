import { createContext, useContext, useState, type ReactNode } from 'react'
import type { Approach, FrontierAgent } from './api'
import type { Project } from '../projects/api'

interface TaskDraft {
  title: string
  description: string
  project: Project | null
  routingMode: Approach
  frontier: FrontierAgent
  workType: string
  fresh: boolean
}

const initial: TaskDraft = {
  title: '',
  description: '',
  project: null,
  routingMode: 'frontier',
  frontier: 'codex',
  workType: 'maintenance',
  fresh: true,
}

function useDraftState() {
  const [draft, setDraft] = useState(initial)
  function update<K extends keyof TaskDraft>(key: K, value: TaskDraft[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }))
  }
  return {
    draft,
    update,
    reset: (project: Project | null) => setDraft({ ...initial, project }),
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
