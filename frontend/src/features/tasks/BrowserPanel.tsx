import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { ApiError } from '../../lib/api'
import {
  browserAction,
  closeBrowser,
  openBrowser,
  readBrowser,
} from './browserApi'
import type { BrowserAction, BrowserFrame } from './browserApi'
import './browserPanel.css'

function addressUrl(address: string) {
  const value = address.trim()
  return new URL(value.includes('://') ? value : `http://${value}`)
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

export function BrowserPanel({
  taskId,
  visible,
  readOnly,
}: {
  taskId: string
  visible: boolean
  readOnly: boolean
}) {
  const [address, setAddress] = useState<string | null>(null)
  const [frame, setFrame] = useState<BrowserFrame | null>(null)
  const [session, setSession] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const addressField = useRef<HTMLInputElement>(null)
  const mounted = useRef(false)
  const handle = useRef<{ id: string; origin: string } | null>(null)
  const inputQueue = useRef(Promise.resolve())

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
    if (!visible || !session) return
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
  }, [session, taskId, visible])

  function interact(action: BrowserAction) {
    const current = handle.current
    if (!current || opening || !visible) return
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
    try {
      const url = addressUrl(address ?? frame?.url ?? '')
      const current = handle.current
      if (current && current.origin === url.origin) {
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
      handle.current = { id: opened.session, origin: url.origin }
      setSession(opened.session)
      setFrame(opened)
      setAddress(null)
      if (current) void closeBrowser(taskId, current.id).catch(() => {})
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error && !(cause instanceof TypeError)
            ? cause.message
            : 'Enter an HTTP URL for a running localhost dev server.',
        )
    } finally {
      if (mounted.current) setOpening(false)
    }
  }

  function press(event: KeyboardEvent) {
    if (!session || event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      addressField.current?.focus()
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
            aria-label="Dev server address"
            placeholder="http://localhost:3000"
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
          Start the app in your task worktree, then enter its localhost address.
        </p>
      )}
      {frame && session && (
        <div className="browser-stage">
          <img
            className="browser-viewport"
            src={imageSource(frame)}
            alt="Browser viewport"
            aria-label="Browser viewport"
            tabIndex={0}
            draggable={false}
            width={frame.width}
            height={frame.height}
            onClick={(event) => {
              event.currentTarget.focus()
              interact({ action: 'click', ...pagePoint(event, frame) })
            }}
            onWheel={(event) =>
              interact({
                action: 'wheel',
                ...pagePoint(event, frame),
                dx: scrollAmount(event.deltaX, event.deltaMode, frame.width),
                dy: scrollAmount(event.deltaY, event.deltaMode, frame.height),
              })
            }
            onKeyDown={press}
            onPaste={(event) => {
              event.preventDefault()
              const text = event.clipboardData
                .getData('text/plain')
                .slice(0, 4000)
              if (text) interact({ action: 'text', text })
            }}
          />
        </div>
      )}
    </>
  )
}
