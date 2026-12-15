import { useState } from 'react'
import type { KeyboardEvent, DragEvent } from 'react'
import type { Task } from './api'

const storageKey = 'torchbearer:backlog-order'
function loadOrder(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(ids) && ids.every((id) => typeof id === 'string'))
      return ids
  } catch {
    /* Storage can be disabled. */
  }
  return []
}

function moveFocus(link: HTMLElement, key: string) {
  const list = link.closest('.workflow-column')
  if (!list) return
  const links = (el: Element) =>
    Array.from(el.querySelectorAll<HTMLElement>('[data-task-id]')).filter(
      (item) => item.getClientRects().length,
    )
  const row = links(list).indexOf(link)
  const board = list.closest('.operations-board')!
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const cards = links(board)
    cards[cards.indexOf(link) + (key === 'ArrowUp' ? -1 : 1)]?.focus()
  } else {
    const columns = Array.from(
      board.querySelectorAll('.workflow-column'),
    ).filter((item) => links(item).length)
    const column =
      columns[columns.indexOf(list) + (key === 'ArrowLeft' ? -1 : 1)]
    if (column) {
      const cards = links(column)
      cards[Math.min(row, cards.length - 1)]?.focus()
    }
  }
}

// Reorder only the visible backlog. Preserve other projects' relative positions.
export function useBoardOrder(
  tasks: Task[],
  scope: string,
  announce: (value: string) => void,
) {
  const [order, setOrder] = useState(loadOrder)
  const [move, setMove] = useState<{
    id: string
    target: string
    scope: string
    keyboard: boolean
  } | null>(null)
  const rank = new Map(order.map((id, i) => [id, i]))
  const backlog = tasks
    .filter((task) => (task.operations?.group ?? 'backlog') === 'backlog')
    .sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1))
  const ids = backlog.map((task) => task.id)
  const movable = new Set(ids)
  const picked = move?.scope === scope && ids.includes(move.id) ? move : null

  function finish(target?: string) {
    setMove(null)
    if (!picked || !target || !ids.includes(target)) {
      announce('Move cancelled.')
      return
    }
    const pos = ids.indexOf(target)
    const sorted = ids.filter((id) => id !== picked.id)
    sorted.splice(pos, 0, picked.id)
    const visible = new Set(ids)
    const all = scope ? [...ids.filter((id) => !rank.has(id)), ...order] : ids
    let i = 0
    const updated = all.map((id) => (visible.has(id) ? sorted[i++]! : id))
    setOrder(updated)
    try {
      localStorage.setItem(storageKey, JSON.stringify(updated))
    } catch {
      /* Keep the order for this visit. */
    }
    announce(
      'Moved to backlog position ' + (pos + 1) + ' of ' + ids.length + '.',
    )
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          '[data-task-id="' + CSS.escape(picked.id) + '"]',
        )
        ?.focus(),
    )
  }

  function cardProps(task: Task) {
    const canMove = movable.has(task.id) && ids.length > 1
    return {
      draggable: canMove,
      'data-picked': picked?.id === task.id,
      'data-drop':
        picked && picked.target === task.id && picked.id !== task.id
          ? ids.indexOf(task.id) > ids.indexOf(picked.id)
            ? 'after'
            : 'before'
          : undefined,
      'aria-description': canMove
        ? 'Drag to reorder or press Space, use arrow keys, then Space to drop.'
        : undefined,
      onDragStart(event: DragEvent) {
        if (!canMove) return
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', task.id)
        setMove({ id: task.id, target: task.id, scope, keyboard: false })
      },
      onDragOver(event: DragEvent) {
        if (picked && !picked.keyboard && canMove) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          if (picked.target !== task.id) setMove({ ...picked, target: task.id })
        }
      },
      onDrop(event: DragEvent) {
        if (!picked || picked.keyboard || !canMove) return
        event.preventDefault()
        finish(task.id)
      },
      onDragEnd() {
        setMove(null)
      },
      onBlur() {
        if (picked?.keyboard && picked.id === task.id) finish()
      },
      onKeyDown(event: KeyboardEvent<HTMLAnchorElement>) {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
          return
        const key = event.key
        if (picked?.keyboard && key === 'Escape') {
          event.preventDefault()
          finish()
          return
        }
        if (canMove && (key === ' ' || (key === 'Enter' && picked?.keyboard))) {
          event.preventDefault()
          if (event.repeat) return
          if (picked?.keyboard) finish(picked.target)
          else {
            setMove({ id: task.id, target: task.id, scope, keyboard: true })
            announce(
              'Picked up ' +
                task.title +
                '. Use arrows to move, Space to drop or Escape to cancel.',
            )
          }
          return
        }
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key))
          return
        event.preventDefault()
        if (!picked?.keyboard) {
          moveFocus(event.currentTarget, key)
          return
        }
        const pos =
          ids.indexOf(picked.target) +
          (key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1)
        const target = ids[pos]
        if (!target) return
        setMove({ ...picked, target })
        document
          .querySelector('[data-task-id="' + CSS.escape(target) + '"]')
          ?.scrollIntoView({ block: 'nearest' })
        announce('Backlog position ' + (pos + 1) + ' of ' + ids.length + '.')
      },
    }
  }
  return { backlog, cardProps }
}
