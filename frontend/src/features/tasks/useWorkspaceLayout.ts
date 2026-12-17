import { useEffect, useEffectEvent, useState } from 'react'
import {
  canUseShortcut,
  updatePreferences,
  usePreferences,
} from '../../app/preferences'

export function useWorkspaceLayout(onPage: (delta: number) => void) {
  const prefs = usePreferences()
  const [mobile, setMobile] = useState(
    () => matchMedia('(max-width: 850px)').matches,
  )
  const [localOpen, setLocalOpen] = useState(!mobile)
  const [focus, setFocus] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [sheet, setSheet] = useState(false)
  const open =
    !mobile && prefs.rememberWorkflow ? prefs.workflowOpen : localOpen
  function toggleFlow() {
    setFocus(false)
    if (!mobile && prefs.rememberWorkflow)
      updatePreferences({ workflowOpen: !open })
    else setLocalOpen(!open)
  }
  useEffect(() => {
    const query = matchMedia('(max-width: 850px)')
    const resize = () => {
      setMobile(query.matches)
      setLocalOpen(!query.matches)
      setSheet(false)
      setFocus(false)
    }
    query.addEventListener('change', resize)
    return () => query.removeEventListener('change', resize)
  }, [])
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key === 'Escape' &&
      focus &&
      !event.defaultPrevented &&
      !document.querySelector('dialog[open]')
    ) {
      setFocus(false)
      return
    }
    if (!canUseShortcut(event) || event.repeat || event.shiftKey) return
    const key = event.key.toLowerCase()
    if (event.altKey) {
      if (key !== 'arrowdown' && key !== 'arrowup') return
      onPage(key === 'arrowdown' ? 1 : -1)
    } else if (key === 'w') toggleFlow()
    else if (key === 'f' && !mobile) setFocus(!focus)
    else if (key === 'd' && !mobile && !focus) setCollapsed(!collapsed)
    else return
    event.preventDefault()
  })
  useEffect(() => {
    const handler = (e: KeyboardEvent) => shortcut(e)
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])
  return {
    mobile,
    flowOpen: open && !focus,
    toggleFlow,
    focus,
    setFocus,
    collapsed,
    setCollapsed,
    sheet,
    setSheet,
  }
}
