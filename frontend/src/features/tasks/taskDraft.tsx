import { createContext, useContext, useState, type ReactNode } from 'react'
import type { Approach, FrontierAgent, WorkspaceMode } from './api'
import type { Project } from '../projects/api'

export interface TaskDraft {
  title: string
  description: string
  project: Project | null
  routingMode: Approach | null
  frontier: FrontierAgent | null
  workType: string | null
  workspaceMode: WorkspaceMode
  baseBranch: string
  fresh: boolean
}

const initial: TaskDraft = {
  title: '',
  description: '',
  project: null,
  routingMode: null,
  frontier: null,
  workType: null,
  workspaceMode: 'worktree',
  baseBranch: '',
  fresh: true,
}

function useDraftState(initialDraft: TaskDraft) {
  const [draft, setDraft] = useState(initialDraft)
  function update<K extends keyof TaskDraft>(key: K, value: TaskDraft[K]) {
    setDraft((previous) => ({ ...previous, [key]: value, fresh: false }))
  }
  return {
    draft,
    update,
    replace: setDraft,
    selectProject: (project: Project | null) =>
      setDraft((current) => ({
        ...current,
        ...(current.project?.id === project?.id
          ? {}
          : {
              workspaceMode: initial.workspaceMode,
              baseBranch: initial.baseBranch,
            }),
        project,
        fresh: false,
      })),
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

export function TaskDraftProvider({
  children,
  initialDraft = initial,
}: {
  children: ReactNode
  initialDraft?: TaskDraft
}) {
  const state = useDraftState(initialDraft)
  return <Context.Provider value={state}>{children}</Context.Provider>
}

export function useTaskDraft() {
  const state = useContext(Context)
  if (!state) throw new Error('Task draft provider is missing.')
  return state
}
