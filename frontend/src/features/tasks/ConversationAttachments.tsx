import { useRef, useState } from 'react'
import type { ConversationAttachment } from './api'

export function ConversationAttachments({
  items,
  images,
  workspace,
  disabled,
  onAdd,
  onRemove,
}: {
  items: ConversationAttachment[]
  images: boolean
  workspace: boolean
  disabled: boolean
  onAdd: (name: string, image?: string) => Promise<void>
  onRemove: (id: string) => Promise<void>
}) {
  const picker = useRef<HTMLInputElement>(null)
  const [editingPath, setEditingPath] = useState(false)
  const [path, setPath] = useState('')
  const [error, setError] = useState('')

  function upload(file: File | undefined) {
    if (!file) return
    setError('')
    if (file.size > 320 * 1024) {
      setError('Choose an image smaller than 320 KiB.')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const [, data] = String(reader.result).split(',')
      void onAdd(file.name, data)
    }
    reader.onerror = () => setError('The image could not be read.')
    reader.readAsDataURL(file)
  }

  return (
    <div
      className="conversation-attachments"
      onPaste={(event) => {
        const image = Array.from(event.clipboardData.files).find((file) =>
          file.type.startsWith('image/'),
        )
        if (images && !disabled && image) {
          event.preventDefault()
          upload(image)
        }
      }}
    >
      {items.length > 0 && (
        <ul
          className="composer-browser-annotations"
          aria-label="Attached context"
        >
          {items.map((item) => (
            <li key={item.id}>
              <span>{item.name}</span>
              <button
                className="button button-quiet"
                type="button"
                disabled={disabled}
                aria-label={`Remove attachment ${item.name}`}
                onClick={() => void onRemove(item.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="conversation-attachment-actions">
        {images && (
          <>
            <input
              ref={picker}
              hidden
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => {
                upload(event.target.files?.[0])
                event.target.value = ''
              }}
            />
            <button
              className="button button-quiet"
              type="button"
              disabled={disabled || items.length >= 4}
              onClick={() => picker.current?.click()}
            >
              Attach image
            </button>
          </>
        )}
        {workspace && (
          <button
            className="button button-quiet"
            type="button"
            disabled={disabled || items.length >= 4}
            onClick={() => setEditingPath((value) => !value)}
          >
            Reference file
          </button>
        )}
        {editingPath && (
          <>
            <input
              className="field"
              value={path}
              placeholder="Relative path"
              aria-label="Workspace file path"
              maxLength={500}
              onChange={(event) => setPath(event.target.value)}
            />
            <button
              className="button button-secondary"
              type="button"
              disabled={disabled || !path.trim()}
              onClick={() => {
                void onAdd(path).then(() => {
                  setPath('')
                  setEditingPath(false)
                })
              }}
            >
              Add file
            </button>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="feedback feedback-error">
          {error}
        </p>
      )}
    </div>
  )
}
