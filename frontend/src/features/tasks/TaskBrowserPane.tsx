import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { followTheme } from '../../app/theme'
import { BrowserPanel } from './BrowserPanel'

type Props = Omit<ComponentProps<typeof BrowserPanel>, 'visible'> & {
  docked: boolean
  popup: Window | null
  onPopupChange: (popup: Window | null) => void
  onClose: () => void
}

export function TaskBrowserPane({
  docked,
  popup,
  onPopupChange,
  onClose,
  ...browser
}: Props) {
  // Keep the portal target stable so moving it between documents preserves the
  // Chromium session, annotation, and address field.
  const [surface] = useState(() => document.createElement('div'))
  const [popupBlocked, setPopupBlocked] = useState(false)
  const dock = useRef<HTMLDivElement>(null)
  const dragStart = useRef<{ x: number; y: number } | null>(null)

  useLayoutEffect(() => {
    const target = popup && !popup.closed ? popup.document.body : dock.current
    target?.append(surface)
  }, [popup, surface])

  useLayoutEffect(() => {
    if (popup && !popup.closed) return followTheme(popup.document)
  }, [popup])

  useEffect(() => {
    if (docked && window.matchMedia('(max-width: 56rem)').matches)
      dock.current?.scrollIntoView({ block: 'nearest' })
  }, [docked])

  useEffect(() => {
    if (!popup) return
    const dockElement = dock.current
    const redock = () => onPopupChange(null)
    popup.addEventListener('pagehide', redock)
    const checkClosed = window.setInterval(() => {
      if (popup.closed) redock()
    }, 400)
    return () => {
      window.clearInterval(checkClosed)
      if (!popup.closed) {
        popup.removeEventListener('pagehide', redock)
        // Move the portal before closing its window, including during unmount.
        dockElement?.append(surface)
        popup.close()
      }
    }
  }, [onPopupChange, popup, surface])

  function popOut(position?: { x: number; y: number }) {
    if (popup || browser.readOnly) return
    const placement = position ? `,left=${position.x},top=${position.y}` : ''
    const opened = window.open(
      '',
      '_blank',
      `popup,width=980,height=760${placement}`,
    )
    if (!opened) {
      setPopupBlocked(true)
      return
    }
    const doc = opened.document
    doc.title = 'Torchbearer Browser'
    doc.documentElement.lang = document.documentElement.lang
    for (const stylesheet of document.querySelectorAll(
      'link[rel="stylesheet"], style',
    )) {
      doc.head.append(doc.importNode(stylesheet, true))
    }
    doc.body.classList.add('browser-popup')
    setPopupBlocked(false)
    onPopupChange(opened)
    opened.focus()
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return
    dragStart.current = { x: event.screenX, y: event.screenY }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    const start = dragStart.current
    dragStart.current = null
    if (
      start &&
      Math.hypot(event.screenX - start.x, event.screenY - start.y) >= 48
    )
      popOut({ x: event.screenX - 24, y: event.screenY - 16 })
  }

  return (
    <>
      <aside
        id="task-browser-panel"
        aria-label="Browser"
        className="task-browser-dock"
        hidden={!docked || Boolean(popup)}
        ref={dock}
      />
      {createPortal(
        <section
          className="task-browser-pane"
          aria-label={popup ? 'Browser' : undefined}
        >
          <header className="task-browser-heading">
            {!popup && !browser.readOnly ? (
              <button
                className="button button-quiet task-browser-grip"
                title="Drag to detach the browser"
                aria-label="Detach browser"
                type="button"
                onPointerDown={startDrag}
                onPointerUp={finishDrag}
                onPointerCancel={() => {
                  dragStart.current = null
                }}
                onClick={(event) => {
                  if (event.detail === 0) popOut()
                }}
              >
                <span aria-hidden="true">⠿</span> Browser
              </button>
            ) : (
              <span>Browser</span>
            )}
            <div className="task-browser-actions">
              {!browser.readOnly && (
                <button
                  className="button button-quiet"
                  type="button"
                  onClick={() => (popup ? onPopupChange(null) : popOut())}
                >
                  {popup ? 'Dock browser' : 'Pop out'}
                </button>
              )}
              {!popup && (
                <button
                  className="button button-quiet button-icon"
                  type="button"
                  aria-label="Close browser pane"
                  title="Close browser pane"
                  onClick={onClose}
                >
                  ×
                </button>
              )}
            </div>
          </header>
          {popupBlocked && (
            <p className="browser-help" role="alert">
              The browser window was blocked. Allow pop-ups for Torchbearer and
              try again.
            </p>
          )}
          <div className="browser-panel">
            <BrowserPanel {...browser} visible={docked || Boolean(popup)} />
          </div>
        </section>,
        surface,
      )}
    </>
  )
}
