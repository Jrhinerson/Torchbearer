import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { ApiError } from '../../lib/api'
import {
  browserAction,
  closeBrowser,
  openBrowser,
  pickBrowserTarget,
  readBrowser,
} from './browserApi'
import type {
  BrowserAction,
  BrowserAnnotation,
  BrowserFrame,
  BrowserPick,
  BrowserPoint,
  BrowserRect,
  BrowserTarget,
} from './browserApi'
import './browserPanel.css'

function addressUrl(address: string) {
  const value = address.trim()
  const url = new URL(value.includes('://') ? value : `https://${value}`)
  if (!value.includes('://') && browserScope(url)) url.protocol = 'http:'
  return url
}

function browserScope(url: URL) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    ? url.origin
    : null
}

function pagePoint(event: MouseEvent, frame: BrowserFrame) {
  const rect = event.currentTarget.getBoundingClientRect()
  return {
    x: Math.max(
      0,
      Math.min(
        frame.width - 1,
        Math.floor(((event.clientX - rect.left) / rect.width) * frame.width),
      ),
    ),
    y: Math.max(
      0,
      Math.min(
        frame.height - 1,
        Math.floor(((event.clientY - rect.top) / rect.height) * frame.height),
      ),
    ),
  }
}

function scrollAmount(value: number, mode: number, viewport: number) {
  const scale = mode === 1 ? 16 : mode === 2 ? viewport : 1
  return Math.max(-2000, Math.min(2000, Math.round(value * scale)))
}

function imageSource(frame: BrowserFrame) {
  return `data:image/jpeg;base64,${frame.image}`
}

function rectangle(start: BrowserPoint, end: BrowserPoint): BrowserRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x),
    height: Math.abs(start.y - end.y),
  }
}

export function BrowserPanel({
  taskId,
  visible,
  readOnly,
  canAnnotate,
  onAttach,
}: {
  taskId: string
  visible: boolean
  readOnly: boolean
  canAnnotate: boolean
  onAttach: (annotation: BrowserAnnotation) => void
}) {
  const [address, setAddress] = useState<string | null>(null)
  const [frame, setFrame] = useState<BrowserFrame | null>(null)
  const [session, setSession] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<BrowserPick['kind'] | null>(null)
  const [target, setTarget] = useState<BrowserTarget | null>(null)
  const [selection, setSelection] = useState<BrowserRect | null>(null)
  const [comment, setComment] = useState('')
  const [picking, setPicking] = useState(false)
  const addressField = useRef<HTMLInputElement>(null)
  const viewport = useRef<HTMLImageElement>(null)
  const commentField = useRef<HTMLTextAreaElement>(null)
  const pickRequest = useRef(0)
  const drag = useRef<{ start: BrowserPoint; frame: BrowserFrame } | null>(null)
  const mounted = useRef(false)
  const handle = useRef<{ id: string; scope: string | null } | null>(null)
  const inputQueue = useRef(Promise.resolve())
  const freezeFrame = Boolean(target || picking || selection)
  const highlight = target?.rect ?? selection

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const current = handle.current
      handle.current = null
      if (current) void closeBrowser(taskId, current.id).catch(() => {})
    }
  }, [taskId])

  useEffect(() => {
    if (!visible || !session || freezeFrame) return
    const controller = new AbortController()
    let nextFrame: ReturnType<typeof setTimeout> | undefined

    async function refresh(current: string) {
      try {
        const updated = await readBrowser(taskId, current, controller.signal)
        const image = new Image()
        image.src = imageSource(updated)
        await image.decode()
        if (!controller.signal.aborted && handle.current?.id === current)
          setFrame(updated)
      } catch (cause) {
        if (controller.signal.aborted || handle.current?.id !== current) return
        if (cause instanceof ApiError && cause.status === 404) {
          handle.current = null
          setSession(null)
        }
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not load the browser page.',
        )
      }
      if (!controller.signal.aborted && handle.current?.id === current)
        nextFrame = setTimeout(() => void refresh(current), 240)
    }

    void refresh(session)
    return () => {
      controller.abort()
      clearTimeout(nextFrame)
    }
  }, [freezeFrame, session, taskId, visible])

  useEffect(() => {
    if (visible && target) commentField.current?.focus()
  }, [target, visible])

  function cancelPick() {
    pickRequest.current++
    drag.current = null
    setMode(null)
    setTarget(null)
    setSelection(null)
    setComment('')
    setPicking(false)
  }

  function startPick(next: BrowserPick['kind']) {
    cancelPick()
    setError('')
    if (mode !== next) setMode(next)
    viewport.current?.focus()
  }

  async function pick(currentFrame: BrowserFrame, selection: BrowserPick) {
    const current = handle.current
    if (!current || picking || !canAnnotate) return
    const request = ++pickRequest.current
    setPicking(true)
    setError('')
    try {
      await inputQueue.current
      const resolved = await pickBrowserTarget(
        taskId,
        current.id,
        currentFrame,
        selection,
      )
      if (handle.current === current && pickRequest.current === request) {
        setFrame(currentFrame)
        setTarget(resolved)
      }
    } catch (cause) {
      if (handle.current === current && pickRequest.current === request)
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not select the browser target.',
        )
    } finally {
      if (handle.current === current && pickRequest.current === request) {
        setPicking(false)
        setSelection(null)
      }
    }
  }

  function interact(action: BrowserAction) {
    const current = handle.current
    if (!current || opening || !visible) return
    if (['navigate', 'back', 'forward', 'reload'].includes(action.action))
      cancelPick()
    inputQueue.current = inputQueue.current.then(async () => {
      if (handle.current !== current) return
      try {
        await browserAction(taskId, current.id, action)
        if (handle.current === current) setError('')
      } catch (cause) {
        if (handle.current === current) {
          setError(
            cause instanceof Error
              ? cause.message
              : 'The browser action failed.',
          )
        }
      }
    })
  }

  async function navigate() {
    if (opening || readOnly || !(address ?? frame?.url)) return
    cancelPick()
    try {
      const url = addressUrl(address ?? frame?.url ?? '')
      const scope = browserScope(url)
      const current = handle.current
      if (current && current.scope === scope) {
        interact({ action: 'navigate', url: url.href })
        setAddress(null)
        return
      }
      setOpening(true)
      setError('')
      const opened = await openBrowser(taskId, url.href)
      if (!mounted.current) {
        void closeBrowser(taskId, opened.session).catch(() => {})
        return
      }
      handle.current = { id: opened.session, scope }
      setSession(opened.session)
      setFrame(opened)
      setAddress(null)
      if (current) void closeBrowser(taskId, current.id).catch(() => {})
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error && !(cause instanceof TypeError)
            ? cause.message
            : 'Enter a public HTTP or HTTPS address, or an HTTP localhost address.',
        )
    } finally {
      if (mounted.current) setOpening(false)
    }
  }

  function press(event: KeyboardEvent) {
    if (!session || event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (mode) cancelPick()
      else addressField.current?.focus()
      return
    }
    if (mode) return
    if (['Control', 'Shift', 'Meta', 'Alt'].includes(event.key)) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v')
      return
    event.preventDefault()
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      interact({ action: 'text', text: event.key })
      return
    }
    const modifiers = [
      event.ctrlKey && 'Control',
      event.metaKey && 'Meta',
      event.altKey && 'Alt',
      event.shiftKey && 'Shift',
    ].filter(Boolean)
    interact({ action: 'key', key: [...modifiers, event.key].join('+') })
  }

  if (readOnly)
    return (
      <p className="browser-help">
        The Browser is unavailable in the read-only demo.
      </p>
    )

  return (
    <>
      <form
        className="browser-toolbar"
        onSubmit={(event) => {
          event.preventDefault()
          void navigate()
        }}
      >
        <div className="browser-navigation">
          <button
            className="button button-quiet"
            type="button"
            disabled={!session || opening}
            onClick={() => interact({ action: 'back' })}
          >
            Back
          </button>
          <button
            className="button button-quiet"
            type="button"
            disabled={!session || opening}
            onClick={() => interact({ action: 'forward' })}
          >
            Forward
          </button>
          <button
            className="button button-quiet"
            type="button"
            disabled={!session || opening}
            onClick={() => interact({ action: 'reload' })}
          >
            Reload
          </button>
        </div>
        <div className="browser-address">
          <input
            ref={addressField}
            className="field"
            type="text"
            inputMode="url"
            aria-label="Browser address"
            placeholder="example.com or localhost:3000"
            autoComplete="off"
            spellCheck={false}
            maxLength={2048}
            value={address ?? frame?.url ?? ''}
            onChange={(event) => setAddress(event.currentTarget.value)}
          />
          <button
            className="button button-primary"
            disabled={opening || !(address ?? frame?.url)?.trim()}
          >
            Go
          </button>
        </div>
      </form>
      {error && (
        <p className="feedback feedback-error browser-help" role="alert">
          {error}
        </p>
      )}
      {opening && (
        <p className="browser-help" role="status">
          Opening Chromium…
        </p>
      )}
      {!frame && !opening && (
        <p className="browser-help">
          Enter a public website or the address of your running local app.
        </p>
      )}
      {frame && session && (
        <>
          {canAnnotate && (
            <div className="browser-annotation-toolbar">
              <button
                className="button button-quiet"
                type="button"
                disabled={opening}
                aria-pressed={mode === 'element'}
                onClick={() => startPick('element')}
              >
                Pick element
              </button>
              <button
                className="button button-quiet"
                type="button"
                disabled={opening}
                aria-pressed={mode === 'region'}
                onClick={() => startPick('region')}
              >
                Select region
              </button>
              {mode && (
                <button
                  className="button button-quiet"
                  type="button"
                  onClick={cancelPick}
                >
                  Cancel annotation
                </button>
              )}
              {mode && !target && !picking && (
                <span role="status">
                  {mode === 'element'
                    ? 'Click an element on the page.'
                    : 'Drag to select an area of the page.'}
                </span>
              )}
            </div>
          )}
          {target && (
            <form
              className="browser-annotation-form"
              onSubmit={(event) => {
                event.preventDefault()
                if (!canAnnotate || !comment.trim()) return
                onAttach({
                  ...target,
                  id: crypto.randomUUID(),
                  comment: comment.trim(),
                })
                cancelPick()
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return
                event.preventDefault()
                cancelPick()
                viewport.current?.focus()
              }}
            >
              <p className="browser-annotation-target">
                {target.selector ??
                  `${target.rect.width} × ${target.rect.height} region`}
              </p>
              <textarea
                ref={commentField}
                className="field"
                aria-label="Annotation comment"
                placeholder="Describe what needs attention"
                rows={2}
                maxLength={700}
                value={comment}
                onChange={(event) => setComment(event.currentTarget.value)}
              />
              <button
                className="button button-primary"
                type="submit"
                disabled={!canAnnotate || !comment.trim()}
              >
                Attach to draft
              </button>
            </form>
          )}
          <div className="browser-stage">
            <div className="browser-screen">
              <img
                ref={viewport}
                className="browser-viewport"
                data-annotating={mode !== null}
                src={imageSource(frame)}
                alt="Browser viewport"
                aria-label="Browser viewport"
                tabIndex={0}
                draggable={false}
                width={frame.width}
                height={frame.height}
                onClick={(event) => {
                  event.currentTarget.focus()
                  const point = pagePoint(event, frame)
                  if (mode === 'element' && !target)
                    void pick(frame, { kind: 'element', ...point })
                  if (!mode) interact({ action: 'click', ...point })
                }}
                onPointerDown={(event) => {
                  if (
                    mode !== 'region' ||
                    target ||
                    picking ||
                    event.button !== 0
                  )
                    return
                  const start = pagePoint(event, frame)
                  drag.current = { start, frame }
                  setSelection(rectangle(start, start))
                  event.currentTarget.setPointerCapture(event.pointerId)
                }}
                onPointerMove={(event) => {
                  if (drag.current)
                    setSelection(
                      rectangle(
                        drag.current.start,
                        pagePoint(event, drag.current.frame),
                      ),
                    )
                }}
                onPointerUp={(event) => {
                  const current = drag.current
                  if (!current) return
                  drag.current = null
                  const { x, y, width, height } = rectangle(
                    current.start,
                    pagePoint(event, current.frame),
                  )
                  if (width > 2 && height > 2) {
                    void pick(current.frame, {
                      kind: 'region',
                      x,
                      y,
                      right: x + width,
                      bottom: y + height,
                    })
                  } else setSelection(null)
                }}
                onPointerCancel={() => {
                  drag.current = null
                  setSelection(null)
                }}
                onWheel={(event) =>
                  !mode &&
                  interact({
                    action: 'wheel',
                    ...pagePoint(event, frame),
                    dx: scrollAmount(
                      event.deltaX,
                      event.deltaMode,
                      frame.width,
                    ),
                    dy: scrollAmount(
                      event.deltaY,
                      event.deltaMode,
                      frame.height,
                    ),
                  })
                }
                onKeyDown={press}
                onPaste={(event) => {
                  event.preventDefault()
                  const text = event.clipboardData
                    .getData('text/plain')
                    .slice(0, 4000)
                  if (!mode && text) interact({ action: 'text', text })
                }}
              />
              {highlight && (
                <div
                  className="browser-highlight"
                  aria-hidden="true"
                  style={{
                    left: `${(100 * highlight.x) / frame.width}%`,
                    top: `${(100 * highlight.y) / frame.height}%`,
                    width: `${(100 * highlight.width) / frame.width}%`,
                    height: `${(100 * highlight.height) / frame.height}%`,
                  }}
                />
              )}
            </div>
          </div>
        </>
      )}
    </>
  )
}
