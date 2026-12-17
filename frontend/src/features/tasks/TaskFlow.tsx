import { useLayoutEffect, useRef, useState } from 'react'
import {
  agentLabel,
  type FlowNode,
  type Routing,
  type TaskFlowData,
} from './api'
import { AgentLogo } from './TaskAgent'
import { taskStageLabel } from './workflowLabels'

const stateLabel = (state: string) =>
  ({
    succeeded: 'Recorded complete',
    accepted: 'Accepted',
    waiting: 'Waiting for you',
    planned: 'Planned',
  })[state] ?? state.replaceAll('_', ' ')

// Let long names reserve space for two balanced lines in the horizontal row.
function stepName(label: string) {
  const words = label.split(' ')
  if (words.length < 3) return label
  const distance = (at: number) =>
    Math.abs(
      words.slice(0, at).join(' ').length - words.slice(at).join(' ').length,
    )
  let split = 1
  for (let i = 2; i < words.length; i++) {
    if (distance(i) < distance(split)) split = i
  }
  return (
    words.slice(0, split).join('\u00a0') +
    ' ' +
    words.slice(split).join('\u00a0')
  )
}
function Step({
  node,
  index,
  current,
  active,
  selected,
  routing,
  onInspect,
}: {
  node: FlowNode
  index: number
  current: boolean
  active: boolean
  selected: boolean
  routing: Routing | null
  onInspect: (node: FlowNode) => void
}) {
  const [anchor, setAnchor] = useState<{ left: number; top: number }>()
  const owner =
    node.agent === 'human'
      ? 'You'
      : node.agent
        ? agentLabel(node.agent, routing)
        : 'Unassigned'
  const complete = node.state === 'accepted' || node.state === 'succeeded'
  const status = stateLabel(node.state)
  const show = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    setAnchor({
      left: Math.max(8, Math.min(window.innerWidth - 238, rect.left)),
      top: rect.bottom + 4,
    })
  }
  const inspectable = !!node.run_id && node.state !== 'planned'
  return (
    <li
      data-flow-id={node.id}
      data-current={active || undefined}
      data-complete={complete}
      data-state={node.state}
      data-inspected={selected}
    >
      <button
        type="button"
        aria-label={node.label + ': ' + status}
        aria-description={'Responsible: ' + owner}
        aria-current={current ? 'step' : undefined}
        aria-disabled={!inspectable}
        onClick={() => {
          if (inspectable) {
            setAnchor(undefined)
            onInspect(node)
          }
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') show(e.currentTarget)
        }}
        onPointerLeave={() => setAnchor(undefined)}
        onFocus={(e) => show(e.currentTarget)}
        onBlur={() => setAnchor(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && anchor) {
            e.stopPropagation()
            setAnchor(undefined)
          }
        }}
      >
        <span className="step-dot" aria-hidden="true">
          {complete
            ? '✓'
            : node.state === 'waiting'
              ? 'Ⅱ'
              : node.state === 'failed'
                ? '!'
                : index + 1}
        </span>
        <span className="step-name">{stepName(node.label)}</span>
        <span
          className="step-owner"
          aria-hidden="true"
          data-tip={!!anchor}
          style={anchor}
        >
          <span className="step-tip-title">{node.label}</span>
          <span className="flow-node-owner">
            {node.agent && node.agent !== 'human' && (
              <AgentLogo agent={node.agent} />
            )}
            {owner}
          </span>{' '}
          · {status}
        </span>
      </button>
    </li>
  )
}

export function TaskFlow({
  flow,
  currentStep,
  routing,
  onInspect,
  selectedId,
}: {
  flow: TaskFlowData
  currentStep: TaskFlowData['current_step']
  routing: Routing | null
  onInspect: (node: FlowNode) => void
  selectedId?: string
}) {
  const list = useRef<HTMLOListElement>(null)
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    function center() {
      const current = el?.querySelector<HTMLElement>('[data-current]')
      if (!current || !el || !el.clientWidth) return
      const box = current.getBoundingClientRect(),
        parent = el.getBoundingClientRect()
      el.scrollLeft += box.left - parent.left + (box.width - el.clientWidth) / 2
      el.scrollTop += box.top - parent.top + (box.height - el.clientHeight) / 2
    }
    center()
    const observer = new ResizeObserver(center)
    observer.observe(el)
    return () => observer.disconnect()
  }, [currentStep?.node_id, currentStep?.stage, flow.nodes.length])
  return (
    <div className="task-flow">
      <ol className="execution-steps" ref={list} aria-label="Execution flow">
        {currentStep &&
          currentStep.node_id === null &&
          !flow.nodes.some((node) => node.stage === currentStep.stage) && (
            <li className="step-context" aria-current="step">
              Current · {taskStageLabel(flow.task, currentStep.stage)}
            </li>
          )}
        {flow.nodes.map((node, i) => {
          const current = currentStep?.node_id === node.id
          return (
            <Step
              key={node.id}
              node={node}
              index={i}
              current={current}
              active={
                current ||
                (currentStep?.node_id === null &&
                  currentStep.stage === node.stage)
              }
              selected={selectedId === node.id}
              routing={routing}
              onInspect={onInspect}
            />
          )
        })}
      </ol>
    </div>
  )
}
