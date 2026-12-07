import { useEffect, useState } from 'react'
import type { RunActivityItem, RunHistory } from './api'

type LiveRun = { id: string; live_text?: string; activity?: RunActivityItem[] }

export function useConversationEvents(
  taskId: string,
  enabled: boolean,
  history: RunHistory | null,
  refresh: () => void,
) {
  const [live, setLive] = useState<LiveRun | null>(null)
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return
    const events = new EventSource(`/api/v1/tasks/${taskId}/events/`)
    let refreshTimer: ReturnType<typeof setTimeout> | undefined
    function scheduleRefresh() {
      if (refreshTimer) return
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined
        refresh()
      }, 120)
    }
    const update = (event: MessageEvent<string>) => {
      const { run, text, activity } = JSON.parse(event.data) as {
        run: string
        text?: string
        activity?: RunActivityItem[]
      }
      setLive((previous) => ({
        ...(previous?.id === run ? previous : { id: run }),
        ...(text !== undefined ? { live_text: text } : {}),
        ...(activity !== undefined ? { activity } : {}),
      }))
    }
    events.addEventListener('reply', update)
    events.addEventListener('activity', update)
    events.addEventListener('state', scheduleRefresh)
    events.addEventListener('interaction', scheduleRefresh)
    events.addEventListener('snapshot', scheduleRefresh)
    return () => {
      clearTimeout(refreshTimer)
      events.close()
    }
  }, [taskId, enabled, refresh])
  if (!history || !live || !enabled) return history
  return {
    ...history,
    runs: history.runs.map((run) =>
      run.id === live.id && run.state === 'running' ? { ...run, ...live } : run,
    ),
  }
}
