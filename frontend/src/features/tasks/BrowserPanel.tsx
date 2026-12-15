import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react'
import { ApiError } from '../../lib/api'
import {
  browserAction,
  browserTargetLabel,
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
  BrowserSize,
  BrowserTarget,
} from './browserApi'
import './browserPanel.css'

const viewports = [
  ['Phone', 390, 844],
  ['Tablet', 768, 1024],
  ['Laptop', 1280, 720],
  ['Desktop', 1920, 1080],
] as const
const iconPaths = {
  Back: 'M19 12H5m7-7-7 7 7 7',
  Forward: 'M5 12h14m-7-7 7 7-7 7',
  Reload: 'M20 10a8 8 0 1 0 0 5m0-10v5h-5',
  element: 'M5 3l14 9-7 1-3 7L5 3z',
  region: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  globe:
    'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20m-10-10a16 16 0 0 1 0 20m0-20a16 16 0 0 0 0 20',
}

function BrowserIcon({ name }: { name: keyof typeof iconPaths }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="browser-icon"
    >
      <path d={iconPaths[name]} />
    </svg>
  )
}

function addressUrl(address: string) {
  const value = address.trim()
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return new URL(value)
  const local = new URL(`http://${value}`)
  return browserScope(local) ? local : new URL(`https://${value}`)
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
  const [address, setAddress] = useState<string | null>(
    () => document.documentElement.dataset.demoSample ?? null,
  )
  const [frame, setFrame] = useState<BrowserFrame | null>(null)
  const [session, setSession] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [customSize, setCustomSize] = useState(false)
  const [resolution, setResolution] = useState<BrowserSize | null>(null)
  const [sizeDraft, setSizeDraft] = useState<{
    width?: string
    height?: string
  }>({})
  const [error, setError] = useState('')
  const [needsReopen, setNeedsReopen] = useState(false)
  const [mode, setMode] = useState<BrowserPick['kind'] | null>(null)
  const [target, setTarget] = useState<BrowserTarget | null>(null)
  const [selection, setSelection] = useState<BrowserRect | null>(null)
  const [comment, setComment] = useState('')
  const [picking, setPicking] = useState(false)
  const [keyboardPoint, setKeyboardPoint] = useState<BrowserPoint | null>(null)
  const [hover, setHover] = useState<{
    target: BrowserTarget
    frame: BrowserFrame
  } | null>(null)
  const addressField = useRef<HTMLInputElement>(null)
  const viewportHelp = useId()
  const viewport = useRef<HTMLImageElement>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const lastResize = useRef<{ session: string; size: BrowserSize } | null>(null)
  const commentField = useRef<HTMLTextAreaElement>(null)
  const pickRequest = useRef(0)
  const drag = useRef<{ start: BrowserPoint; frame: BrowserFrame } | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )
  const hoverRequest = useRef<AbortController | null>(null)
  const hoverPoint = useRef<{
    point: BrowserPoint
    frame: BrowserFrame
    inspect: boolean
  } | null>(null)
  const mounted = useRef(false)
  const handle = useRef<{ id: string; scope: string | null } | null>(null)
  const inputQueue = useRef(Promise.resolve())
  const freezeFrame = Boolean(target || picking || selection)
  const hoveredTarget =
    visible &&
    canAnnotate &&
    mode === 'element' &&
    hover &&
    frame &&
    hover.frame.version === frame.version &&
    hover.frame.scroll[0] === frame.scroll[0] &&
    hover.frame.scroll[1] === frame.scroll[1]
      ? hover.target
      : null
  const highlight = target?.rect ?? selection ?? hoveredTarget?.rect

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
    if (!visible) return
    return () => {
      clearTimeout(hoverTimer.current)
      hoverTimer.current = undefined
      hoverRequest.current?.abort()
      hoverRequest.current = null
      hoverPoint.current = null
    }
  }, [canAnnotate, mode, visible])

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
        if (cause instanceof ApiError && [404, 504].includes(cause.status)) {
          handle.current = null
          setSession(null)
          setNeedsReopen(true)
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

  useEffect(() => {
    const element = canvas.current
    if (!visible || !session || !element || freezeFrame || opening) return
    let timer: ReturnType<typeof setTimeout>
    let stopped = false

    function schedule(size: BrowserSize) {
      clearTimeout(timer)
      timer = setTimeout(() => {
        inputQueue.current = inputQueue.current.then(async () => {
          if (stopped || handle.current?.id !== session) return
          const previous = lastResize.current
          if (
            previous?.session === session &&
            previous.size.width === size.width &&
            previous.size.height === size.height
          )
            return
          try {
            await browserAction(taskId, session, { action: 'resize', ...size })
            lastResize.current = { session, size }
          } catch (cause) {
            if (handle.current?.id === session && !stopped)
              setError(
                cause instanceof Error
                  ? cause.message
                  : 'Could not resize the browser.',
              )
          }
        })
      }, 100)
    }

    if (resolution) {
      schedule(resolution)
      return () => {
        stopped = true
        clearTimeout(timer)
      }
    }
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0)
        schedule({
          width: Math.max(160, Math.min(3840, Math.floor(width))),
          height: Math.max(160, Math.min(2160, Math.floor(height))),
        })
    })
    observer.observe(element)
    return () => {
      stopped = true
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [freezeFrame, opening, resolution, session, taskId, visible])

  function clearHover() {
    clearTimeout(hoverTimer.current)
    hoverTimer.current = undefined
    hoverRequest.current?.abort()
    hoverRequest.current = null
    hoverPoint.current = null
    setHover(null)
  }

  function queueHover(currentFrame: BrowserFrame, point: BrowserPoint) {
    const current = handle.current
    if (!current || opening || target || picking || mode === 'region') return
    const inspect = mode === 'element'
    if (inspect && !canAnnotate) return
    hoverPoint.current = { point, frame: currentFrame, inspect }
    if (hoverTimer.current === undefined && !hoverRequest.current)
      hoverTimer.current = setTimeout(() => void resolveHover(current.id), 65)
  }

  async function resolveHover(sessionId: string) {
    hoverTimer.current = undefined
    const next = hoverPoint.current
    if (!next || handle.current?.id !== sessionId) return
    hoverPoint.current = null
    const controller = new AbortController()
    hoverRequest.current = controller
    try {
      if (!next.inspect) {
        await browserAction(
          taskId,
          sessionId,
          { action: 'move', ...next.point },
          controller.signal,
        )
        return
      }
      const target = await pickBrowserTarget(
        taskId,
        sessionId,
        next.frame,
        { kind: 'element', ...next.point },
        controller.signal,
      )
      if (!controller.signal.aborted && handle.current?.id === sessionId)
        setHover({ target, frame: next.frame })
    } catch {
      if (!controller.signal.aborted) setHover(null)
    } finally {
      if (hoverRequest.current === controller) {
        hoverRequest.current = null
        if (hoverPoint.current)
          hoverTimer.current = setTimeout(
            () => void resolveHover(sessionId),
            65,
          )
      }
    }
  }

  function cancelPick() {
    pickRequest.current++
    clearHover()
    drag.current = null
    setMode(null)
    setKeyboardPoint(null)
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
    if (!current || opening || picking || !canAnnotate) return
    clearHover()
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
          if (cause instanceof ApiError && [404, 504].includes(cause.status)) {
            handle.current = null
            setSession(null)
            setNeedsReopen(true)
          }
          setError(
            cause instanceof Error
              ? cause.message
              : 'The browser action failed.',
          )
        }
      }
    })
    return inputQueue.current
  }

  async function navigateInSession(action: BrowserAction) {
    setOpening(true)
    try {
      await interact(action)
    } finally {
      if (mounted.current) setOpening(false)
    }
  }

  async function navigate() {
    if (opening || readOnly || !(address ?? frame?.url)) return
    cancelPick()
    try {
      const url = addressUrl(address ?? frame?.url ?? '')
      const scope = browserScope(url)
      const current = handle.current
      if (current && current.scope === scope) {
        setAddress(null)
        await navigateInSession({ action: 'navigate', url: url.href })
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
      setNeedsReopen(false)
      if (current) void closeBrowser(taskId, current.id).catch(() => {})
    } catch (cause) {
      if (mounted.current) {
        if (cause instanceof ApiError && cause.status === 504) {
          handle.current = null
          setSession(null)
          setNeedsReopen(true)
        }
        setError(
          cause instanceof Error && !(cause instanceof TypeError)
            ? cause.message
            : 'Enter a public HTTP or HTTPS address, or an HTTP localhost address.',
        )
      }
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
    if (mode) {
      if (mode !== 'element' || !frame) return
      const point = keyboardPoint ?? {
        x: Math.floor(frame.width / 2),
        y: Math.floor(frame.height / 2),
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        void pick(frame, { kind: 'element', ...point })
      } else if (event.key.startsWith('Arrow')) {
        const step = event.shiftKey ? 5 : 25
        const dx =
          event.key === 'ArrowLeft'
            ? -step
            : event.key === 'ArrowRight'
              ? step
              : 0
        const dy =
          event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        event.preventDefault()
        setKeyboardPoint({
          x: Math.max(0, Math.min(frame.width - 1, point.x + dx)),
          y: Math.max(0, Math.min(frame.height - 1, point.y + dy)),
        })
      }
      return
    }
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
      <div className="browser-toolbar">
        <div
          className="browser-navigation"
          role="group"
          aria-label="Navigation"
        >
          {(
            [
              { action: 'back', label: 'Back', enabled: frame?.can_go_back },
              {
                action: 'forward',
                label: 'Forward',
                enabled: frame?.can_go_forward,
              },
              { action: 'reload', label: 'Reload', enabled: Boolean(frame) },
            ] as const
          ).map(({ action, label, enabled }) => (
            <button
              key={action}
              className="button button-quiet button-icon"
              type="button"
              aria-label={label}
              title={label}
              disabled={!session || opening || !enabled}
              onClick={() => void navigateInSession({ action })}
            >
              <BrowserIcon name={label} />
            </button>
          ))}
        </div>
        <form
          className="browser-address"
          onSubmit={(event) => {
            event.preventDefault()
            void navigate()
          }}
        >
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
            {needsReopen ? 'Reopen' : 'Go'}
          </button>
        </form>
        {session && canAnnotate && (
          <div
            className="browser-annotation-toolbar"
            role="group"
            aria-label="Annotation tools"
          >
            <button
              type="button"
              className="button button-quiet"
              aria-pressed={!mode}
              disabled={opening}
              onClick={() => {
                cancelPick()
                viewport.current?.focus()
              }}
            >
              Browse
            </button>
            <button
              className="button button-quiet"
              type="button"
              disabled={opening}
              aria-pressed={mode === 'element'}
              onClick={() => startPick('element')}
            >
              <BrowserIcon name="element" />
              Pick element
            </button>
            <button
              className="button button-quiet"
              type="button"
              disabled={opening}
              aria-pressed={mode === 'region'}
              onClick={() => startPick('region')}
            >
              <BrowserIcon name="region" />
              Select region
            </button>
            {target && (
              <code
                className="picked-selector"
                title={browserTargetLabel(target)}
              >
                Selected · {browserTargetLabel(target)}
              </code>
            )}
          </div>
        )}
      </div>
      {error && (
        <p className="feedback feedback-error browser-help" role="alert">
          {error}
        </p>
      )}
      {opening && (
        <p className="browser-help" role="status">
          Loading page…
        </p>
      )}
      {(!frame || !session) && !opening && (
        <div className="browser-empty">
          <BrowserIcon name="globe" />
          <p>
            Enter a public website or the address of an app running in your task
            checkout.
          </p>
        </div>
      )}
      {frame && session && (
        <>
          <div className="browser-context">
            <span className="browser-page-title" title={frame.title}>
              {frame.title || frame.url}
            </span>
            <select
              className="field viewport-select"
              aria-label="Viewport preset"
              value={
                customSize
                  ? 'custom'
                  : resolution
                    ? String(resolution.width)
                    : 'fit'
              }
              onChange={(event) => {
                const value = event.currentTarget.value
                setCustomSize(value === 'custom')
                if (value === 'custom') return
                cancelPick()
                setSizeDraft({})
                const preset = viewports.find(
                  ([, width]) => String(width) === value,
                )
                setResolution(
                  preset ? { width: preset[1], height: preset[2] } : null,
                )
              }}
            >
              <option value="fit">
                Fit pane · {frame.width} × {frame.height}
              </option>
              {viewports.map(([name, width, height]) => (
                <option value={width} key={name}>
                  {name} · {width} × {height}
                </option>
              ))}
              <option value="custom">Custom size…</option>
            </select>
            {customSize && (
              <form
                className="browser-resolution"
                aria-label="Browser viewport size"
                onSubmit={(event) => {
                  event.preventDefault()
                  cancelPick()
                  setResolution({
                    width: Number(
                      sizeDraft.width ?? resolution?.width ?? frame.width,
                    ),
                    height: Number(
                      sizeDraft.height ?? resolution?.height ?? frame.height,
                    ),
                  })
                  setSizeDraft({})
                }}
              >
                <input
                  aria-label="Viewport width in pixels"
                  className="field"
                  type="number"
                  required
                  min={160}
                  max={3840}
                  value={sizeDraft.width ?? resolution?.width ?? frame.width}
                  onChange={(event) =>
                    setSizeDraft({
                      ...sizeDraft,
                      width: event.currentTarget.value,
                    })
                  }
                />
                <span aria-hidden="true">×</span>
                <input
                  aria-label="Viewport height in pixels"
                  className="field"
                  type="number"
                  required
                  min={160}
                  max={2160}
                  value={sizeDraft.height ?? resolution?.height ?? frame.height}
                  onChange={(event) =>
                    setSizeDraft({
                      ...sizeDraft,
                      height: event.currentTarget.value,
                    })
                  }
                />
                <button className="button button-quiet" type="submit">
                  Set size
                </button>
                <button
                  className="button button-quiet"
                  type="button"
                  aria-pressed={!resolution}
                  onClick={() => {
                    cancelPick()
                    setSizeDraft({})
                    setCustomSize(false)
                    setResolution(null)
                  }}
                >
                  Fit pane
                </button>
              </form>
            )}
            {mode && (
              <div className="browser-pick-instructions">
                <span role="status">
                  {target
                    ? 'Selection ready for a note'
                    : picking
                      ? 'Finding selection…'
                      : mode === 'element'
                        ? 'Click a highlighted element'
                        : 'Drag to select a region'}
                </span>
                <button
                  className="button button-quiet"
                  type="button"
                  onClick={() => {
                    cancelPick()
                    viewport.current?.focus()
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
          <div className="browser-stage">
            <div className="browser-canvas" ref={canvas}>
              <div
                className="browser-screen"
                style={
                  {
                    '--browser-aspect': frame.width / frame.height,
                    '--browser-width': `${frame.width}px`,
                  } as CSSProperties
                }
              >
                <span id={viewportHelp} className="sr-only">
                  In element selection mode, use the arrow keys to position the
                  marker and Enter to select. Escape returns to the browser
                  controls.
                </span>
                <img
                  ref={viewport}
                  className="browser-viewport"
                  data-annotating={mode !== null}
                  src={imageSource(frame)}
                  alt="Browser viewport"
                  aria-describedby={viewportHelp}
                  tabIndex={0}
                  draggable={false}
                  width={frame.width}
                  height={frame.height}
                  onClick={(event) => {
                    event.currentTarget.focus()
                    const point = pagePoint(event, frame)
                    if (mode === 'element' && !target)
                      void pick(frame, { kind: 'element', ...point })
                    if (!mode) {
                      clearHover()
                      interact({ action: 'click', ...point })
                    }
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
                    if (event.pointerType !== 'touch') {
                      if (keyboardPoint) setKeyboardPoint(null)
                      queueHover(frame, pagePoint(event, frame))
                    }
                    if (drag.current)
                      setSelection(
                        rectangle(
                          drag.current.start,
                          pagePoint(event, drag.current.frame),
                        ),
                      )
                  }}
                  onPointerLeave={clearHover}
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
                  onWheel={(event) => {
                    if (target || selection || picking) return
                    if (mode === 'element') clearHover()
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
                  }}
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
                    data-selected={Boolean(target || selection)}
                    aria-hidden="true"
                    style={{
                      left: `${(100 * highlight.x) / frame.width}%`,
                      top: `${(100 * highlight.y) / frame.height}%`,
                      width: `${(100 * highlight.width) / frame.width}%`,
                      height: `${(100 * highlight.height) / frame.height}%`,
                    }}
                  >
                    {hoveredTarget && !target && (
                      <span
                        className="browser-highlight-label"
                        data-flip={
                          highlight.x + highlight.width / 2 > frame.width / 2
                        }
                        data-below={highlight.y < 30}
                      >
                        {browserTargetLabel(hoveredTarget)}
                      </span>
                    )}
                  </div>
                )}
                {mode === 'element' && keyboardPoint && !target && (
                  <span
                    className="browser-keyboard-marker"
                    aria-hidden="true"
                    style={{
                      left: `${(100 * keyboardPoint.x) / frame.width}%`,
                      top: `${(100 * keyboardPoint.y) / frame.height}%`,
                    }}
                  />
                )}
              </div>
            </div>
            {target && (
              <form
                className="browser-annotation-form"
                data-side={
                  target.rect.x + target.rect.width / 2 > frame.width / 2
                    ? 'left'
                    : 'right'
                }
                style={
                  {
                    '--browser-note-top': `${(100 * target.rect.y) / frame.height}%`,
                  } as CSSProperties
                }
                aria-label="Browser annotation"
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
                <div className="browser-note-heading">
                  <BrowserIcon name={target.kind} />
                  <div>
                    <div className="browser-note-title">
                      Add a note · {target.rect.width} × {target.rect.height}
                    </div>
                    <p
                      className="browser-annotation-target"
                      title={browserTargetLabel(target)}
                    >
                      {browserTargetLabel(target)}
                    </p>
                  </div>
                </div>
                <textarea
                  ref={commentField}
                  className="field"
                  aria-label="Annotation comment"
                  placeholder="What should the agent look at?"
                  rows={3}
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
          </div>
        </>
      )}
    </>
  )
}
