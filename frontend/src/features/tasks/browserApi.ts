import { requestJson } from '../../lib/api'
import { writeJson } from './api'

export type BrowserFrame = {
  image: string
  url: string
  title: string
  can_go_back: boolean
  can_go_forward: boolean
  version: number
  width: number
  height: number
  scroll: [number, number]
}

export type BrowserPoint = { x: number; y: number }
export type BrowserRect = BrowserPoint & { width: number; height: number }
export type BrowserSize = Pick<BrowserFrame, 'width' | 'height'>
export type BrowserPick =
  | ({ kind: 'element' } & BrowserPoint)
  | ({ kind: 'region'; right: number; bottom: number } & BrowserPoint)

export type BrowserTarget = {
  kind: BrowserPick['kind']
  url: string
  title: string
  scroll: [number, number]
  rect: BrowserRect
  selector?: string
  label?: string
}

export type BrowserAnnotation = BrowserTarget & { id: string; comment: string }

export function browserTargetLabel({
  kind,
  rect,
  selector,
  label,
}: BrowserTarget) {
  if (kind === 'region') return `${rect.width} × ${rect.height} region`
  return selector ?? label ?? 'Selected element'
}

export function annotationFeedback({
  kind,
  url,
  title,
  rect,
  scroll,
  selector,
  label,
  comment,
}: BrowserAnnotation) {
  const point = `(${rect.x + scroll[0]}, ${rect.y + scroll[1]}) in page pixels`
  let target = `Region: ${rect.width} × ${rect.height} at ${point}`
  if (kind === 'element')
    target = selector
      ? `Element: ${selector}${label ? ` (${label})` : ''}`
      : `Element: ${label ?? 'Selected element'} at ${point}`
  return ['Browser annotation', url, title, target, comment]
    .filter(Boolean)
    .join('\n')
}

export type BrowserAction =
  | ({ action: 'resize' } & BrowserSize)
  | { action: 'navigate'; url: string }
  | { action: 'back' | 'forward' | 'reload' }
  | ({ action: 'click' | 'move' } & BrowserPoint)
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
  signal?: AbortSignal,
) => writeJson<void>(browserPath(task, session), 'POST', action, signal)

export const closeBrowser = (task: string, session: string) =>
  writeJson<void>(browserPath(task, session), 'DELETE')

export const pickBrowserTarget = (
  task: string,
  session: string,
  frame: BrowserFrame,
  pick: BrowserPick,
  signal?: AbortSignal,
) =>
  writeJson<BrowserTarget>(
    browserPath(task, session) + 'pick/',
    'POST',
    {
      ...pick,
      version: frame.version,
      scroll_x: frame.scroll[0],
      scroll_y: frame.scroll[1],
    },
    signal,
  )
