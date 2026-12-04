import { useEffect, useRef, useState } from 'react'

type UpdateState = {
  phase:
    | 'idle'
    | 'checking'
    | 'current'
    | 'available'
    | 'downloading'
    | 'ready'
    | 'reserving'
    | 'waiting'
    | 'installing'
    | 'error'
  version?: string
  progress?: number
  message?: string
}

declare global {
  interface Window {
    torchbearerUpdates?: {
      snapshot(): Promise<UpdateState | null>
      action(action: string): Promise<void>
      subscribe(callback: (state: UpdateState) => void): () => void
    }
  }
}

const actions = {
  idle: ['check', 'Check for updates'],
  current: ['check', 'Check again'],
  available: ['download', 'Download update'],
  ready: ['install', 'Restart to install'],
  waiting: ['cancel', 'Cancel restart'],
  error: ['retry', 'Try again'],
} as const

const titles: Record<UpdateState['phase'], string> = {
  idle: 'App updates',
  checking: 'Checking for updates',
  current: 'You’re up to date',
  available: 'Update available',
  downloading: 'Downloading update',
  ready: 'Update ready',
  reserving: 'Checking for active work',
  waiting: 'Waiting for active work',
  installing: 'Installing update',
  error: 'Update unavailable',
}

export default function AppUpdates() {
  const api = window.torchbearerUpdates
  const [state, setState] = useState<UpdateState>({ phase: 'idle' })
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!api) return
    let current = true
    let received = false
    const unsubscribe = api.subscribe((next) => {
      received = true
      setState(next)
    })
    void api
      .snapshot()
      .then((next) => {
        if (current && !received && next) setState(next)
      })
      .catch(console.error)
    return () => {
      current = false
      unsubscribe()
    }
  }, [api])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !container.current?.contains(event.target)
      )
        setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      if (container.current?.contains(document.activeElement))
        trigger.current?.focus()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  if (!api) return null
  const { phase, version, progress, message } = state
  const title = titles[phase]
  const action = actions[phase as keyof typeof actions]
  const dot = phase === 'available' || phase === 'ready'
  return (
    <div className="app-updates" ref={container}>
      <button
        type="button"
        className="button button-quiet button-icon app-updates-trigger"
        ref={trigger}
        aria-label={title}
        title={title}
        aria-expanded={open}
        aria-controls={open ? 'app-update-popover' : undefined}
        onClick={() => setOpen(!open)}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20 5v5h-5M4 19v-5h5M19.5 10a8 8 0 0 0-13-4L4 9m16 6-2.5 3a8 8 0 0 1-13-4" />
        </svg>
        {dot && (
          <span
            aria-hidden="true"
            className="app-updates-dot"
            data-ready={phase === 'ready'}
          />
        )}
      </button>
      {open && (
        <section
          className="app-update-popover"
          id="app-update-popover"
          aria-label="App updates"
        >
          <strong role="status">{title}</strong>
          {version && phase !== 'downloading' && <span>Version {version}</span>}
          {message && <span>{message}</span>}
          {phase === 'downloading' && (
            <div className="app-update-progress">
              <progress
                aria-label="Update download"
                max={100}
                value={progress ?? 0}
              />
              <span>{progress ?? 0}%</span>
            </div>
          )}
          {phase === 'waiting' && (
            <span>
              Torchbearer will restart after active agent runs and clones
              finish.
            </span>
          )}
          {action && (
            <button
              type="button"
              className="button"
              onClick={() => void api.action(action[0]).catch(console.error)}
            >
              {action[1]}
            </button>
          )}
        </section>
      )}
    </div>
  )
}
