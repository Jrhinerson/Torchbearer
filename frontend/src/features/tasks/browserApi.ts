import { requestJson } from '../../lib/api'
import { writeJson } from './api'

export type BrowserFrame = {
  image: string
  url: string
  version: number
  width: number
  height: number
  scroll: [number, number]
}

export type BrowserPoint = { x: number; y: number }
export type BrowserRect = BrowserPoint & { width: number; height: number }
export type BrowserPick =
  | ({ kind: 'element' } & BrowserPoint)
  | ({ kind: 'region'; right: number; bottom: number } & BrowserPoint)

export type BrowserTarget = {
  url: string
  title: string
  scroll: [number, number]
  rect: BrowserRect
  selector?: string
  label?: string
}

export type BrowserAnnotation = BrowserTarget & { id: string; comment: string }

export function annotationFeedback({
  url,
  title,
  rect,
  scroll,
  selector,
  label,
  comment,
}: BrowserAnnotation) {
  const target = selector
    ? `Element: ${selector}${label ? ` (${label})` : ''}`
    : `Region: ${rect.width} × ${rect.height} at (${rect.x + scroll[0]}, ${rect.y + scroll[1]}) in page pixels`
  return ['Browser annotation', url, title, target, comment]
    .filter(Boolean)
    .join('\n')
}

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

export const pickBrowserTarget = (
  task: string,
  session: string,
  frame: BrowserFrame,
  pick: BrowserPick,
) =>
  writeJson<BrowserTarget>(browserPath(task, session) + 'pick/', 'POST', {
    ...pick,
    version: frame.version,
    scroll_x: frame.scroll[0],
    scroll_y: frame.scroll[1],
  })
