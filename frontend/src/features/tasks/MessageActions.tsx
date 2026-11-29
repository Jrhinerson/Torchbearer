import { useEffect, useRef, useState } from 'react'

export function CopyButton({
  text,
  label = 'Copy message',
}: {
  text: string
  label?: string
}) {
  const [status, setStatus] = useState('')
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timeout.current), [])

  async function copy() {
    clearTimeout(timeout.current)
    try {
      await navigator.clipboard.writeText(text)
      setStatus('Copied')
    } catch {
      setStatus('Could not copy. Select the text to copy it.')
    }
    timeout.current = setTimeout(() => setStatus(''), 3000)
  }

  return (
    <span className="message-copy">
      <button
        type="button"
        className="button button-quiet button-icon message-copy-button"
        aria-label={label}
        title={status || label}
        onClick={() => void copy()}
      >
        <svg aria-hidden="true" viewBox="0 0 20 20">
          {status === 'Copied' ? (
            <path d="m4 10 4 4 8-8" />
          ) : (
            <>
              <rect x="7" y="7" width="10" height="10" rx="2" />
              <path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
            </>
          )}
        </svg>
      </button>
      <span
        className="sr-only message-copy-feedback"
        aria-live="polite"
        aria-atomic="true"
      >
        {status}
      </span>
    </span>
  )
}

export function MessageActions({
  text,
  timestamp,
}: {
  text: string
  timestamp: string
}) {
  return (
    <div className="message-actions">
      <time dateTime={timestamp} title={new Date(timestamp).toLocaleString()}>
        {new Date(timestamp).toLocaleTimeString([], {
          hour: 'numeric',
          minute: '2-digit',
        })}
      </time>
      <CopyButton text={text} />
    </div>
  )
}
