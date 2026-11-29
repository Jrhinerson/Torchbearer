import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import { listProjects, type Project } from './api'

interface ProjectState {
  projects: Project[]
  loading: boolean
  error: string
  refresh: () => void
  upsert: (project: Project) => void
  notice: string
  setNotice: (notice: string) => void
}

const Context = createContext<ProjectState | null>(null)

export function useProjects() {
  const value = useContext(Context)
  if (!value) throw new Error('Project provider is missing.')
  return value
}

export function ProjectProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [request, setRequest] = useState(0)
  const mutation = useRef(0)

  const refresh = useCallback(() => setRequest((value) => value + 1), [])
  const upsert = useCallback(
    (project: Project) => {
      mutation.current++
      setProjects((current) => [
        ...current.filter(
          (item) => item.id !== project.id || item.revision > project.revision,
        ),
        ...(current.some(
          (item) => item.id === project.id && item.revision > project.revision,
        )
          ? []
          : [project]),
      ])
      refresh()
    },
    [refresh],
  )

  useEffect(() => {
    const controller = new AbortController()
    const version = mutation.current
    listProjects(controller.signal, 'all')
      .then((result) => {
        if (controller.signal.aborted || version !== mutation.current) return
        setProjects(result)
        setError('')
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error ? cause.message : 'Could not load projects.',
          )
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [request])

  useEffect(() => {
    window.addEventListener('focus', refresh)
    const timer = setInterval(() => {
      if (!document.hidden) refresh()
    }, 5000)
    return () => {
      window.removeEventListener('focus', refresh)
      clearInterval(timer)
    }
  }, [refresh])

  return (
    <Context.Provider
      value={{ projects, loading, error, refresh, upsert, notice, setNotice }}
    >
      {children}
    </Context.Provider>
  )
}
