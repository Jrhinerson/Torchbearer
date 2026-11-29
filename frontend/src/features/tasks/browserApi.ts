import { requestJson } from '../../lib/api'
import { writeJson } from './api'

export type BrowserFrame = {
  image: string
  url: string
  version: number
  width: number
  height: number
}

export type BrowserPoint = { x: number; y: number }

export type BrowserAction =
  | { action: 'navigate'; url: string }
  | { action: 'back' | 'forward' | 'reload' }
  | ({ action: 'click' } & BrowserPoint)
  | ({ action: 'wheel'; dx: number; dy: number } & BrowserPoint)
  | { action: 'key'; key: string }
  | { action: 'text'; text: string }

function browserPath(task: string, session?: string) {
  return `tasks/${task}/browser/${session ? session + '/' : ''}`
}

export const openBrowser = (task: string, url: string) =>
  writeJson<BrowserFrame & { session: string }>(browserPath(task), 'POST', {
    url,
  })

export const readBrowser = (
  task: string,
  session: string,
  signal: AbortSignal,
) => requestJson<BrowserFrame>(browserPath(task, session), { signal })

export const browserAction = (
  task: string,
  session: string,
  action: BrowserAction,
) => writeJson<void>(browserPath(task, session), 'POST', action)

export const closeBrowser = (task: string, session: string) =>
  writeJson<void>(browserPath(task, session), 'DELETE')
