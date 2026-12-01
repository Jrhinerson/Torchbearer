const min = 28
const max = 72

export function BrowserDivider({
  split,
  onResize,
}: {
  split: number
  onResize: (split: number) => void
}) {
  function resize(value: number) {
    onResize(Math.max(min, Math.min(max, Math.round(value))))
  }

  return (
    <div
      className="browser-divider"
      role="separator"
      aria-label="Resize chat and browser panes"
      aria-controls="task-workspace-panel task-browser-panel"
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={split}
      aria-valuetext={`Chat width ${split}%`}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.isPrimary && event.button === 0)
          event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const bounds =
          event.currentTarget.parentElement!.getBoundingClientRect()
        resize(((event.clientX - bounds.left) / bounds.width) * 100)
      }}
      onDoubleClick={() => resize(45)}
      onKeyDown={(event) => {
        const value = {
          ArrowLeft: split - 2,
          ArrowRight: split + 2,
          Home: min,
          End: max,
        }[event.key]
        if (value === undefined) return
        event.preventDefault()
        resize(value)
      }}
    />
  )
}
