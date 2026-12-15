import { useSyncExternalStore } from 'react'

const defaults = {
  rememberSidebar: true,
  sidebarCollapsed: false,
  rememberWorkflow: true,
  workflowOpen: true,
  collapseDone: false,
  reduceMotion: false,
  contrast: false,
  focusOutlines: false,
  shortcuts: true,
}
type Preferences = typeof defaults
const storageKey = 'torchbearer:workspace'
const listeners = new Set<() => void>()
function read() {
  const next = { ...defaults }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    for (const key of Object.keys(next) as (keyof Preferences)[])
      if (typeof saved?.[key] === 'boolean') next[key] = saved[key]
  } catch {
    /* Keep the interface usable without browser storage. */
  }
  return next
}
let preferences = read()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function usePreferences() {
  return useSyncExternalStore(subscribe, () => preferences)
}
export function updatePreferences(change: Partial<Preferences>) {
  preferences = { ...preferences, ...change }
  try {
    const saved = { ...preferences }
    if (!saved.rememberSidebar) saved.sidebarCollapsed = false
    if (!saved.rememberWorkflow) saved.workflowOpen = true
    localStorage.setItem(storageKey, JSON.stringify(saved))
  } catch {
    /* Changes still apply during this session. */
  }
  listeners.forEach((listener) => listener())
}

export function canUseShortcut(event: KeyboardEvent) {
  return (
    preferences.shortcuts &&
    !event.defaultPrevented &&
    !event.isComposing &&
    !event.ctrlKey &&
    !event.metaKey &&
    !document.querySelector('dialog[open]') &&
    !(
      event.target instanceof Element &&
      event.target.closest(
        'input, textarea, select, [contenteditable], [role="textbox"], [role="combobox"], .react-flow',
      )
    )
  )
}
