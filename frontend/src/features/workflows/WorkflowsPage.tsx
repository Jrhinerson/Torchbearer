import { lazy, Suspense, useEffect, useState } from 'react'
import { locationChanged, navigateTo } from '../../lib/navigation'
import { listWorkflows, listWorkTypes } from './api'
import type { WorkflowDefinition, WorkType } from './api'
import { WorkTypeCard } from './WorkTypeCard'
import { WorkflowSkillsLibrary } from './WorkflowSkillsLibrary'
import { useSkillsCatalogue } from './useSkillsCatalogue'
import './workflow-map.css'

const WorkflowMap = lazy(() => import('./WorkflowMap'))
const tabs = [
  { id: 'assignments', label: 'Assignments' },
  { id: 'map', label: 'Workflow map' },
  { id: 'skills', label: 'Skills' },
] as const
type WorkflowTab = (typeof tabs)[number]['id']

function workflowLocation() {
  const params = new URLSearchParams(window.location.search)
  const tab = tabs.find((item) => item.id === params.get('tab'))
  return {
    tab: tab?.id ?? 'assignments',
    workflow: params.get('workflow') ?? 'plan-execute',
  }
}

interface Catalogue {
  workflows: WorkflowDefinition[]
  workTypes: WorkType[]
}

export default function WorkflowsPage() {
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [location, setLocation] = useState(workflowLocation)
  const showWorkflowCatalogue = location.tab !== 'skills'
  const skillsCatalogue = useSkillsCatalogue(location.tab !== 'assignments')

  useEffect(() => {
    const update = () => setLocation(workflowLocation())
    window.addEventListener(locationChanged, update)
    return () => window.removeEventListener(locationChanged, update)
  }, [])

  function navigate(tab: WorkflowTab, workflow = location.workflow) {
    const url = new URL(window.location.href)
    url.searchParams.set('tab', tab)
    url.searchParams.set('workflow', workflow)
    navigateTo(url)
    return window.location.href === url.href
  }

  useEffect(() => {
    if (!showWorkflowCatalogue || catalogue || error) return
    const controller = new AbortController()
    Promise.all([
      listWorkflows(controller.signal),
      listWorkTypes(controller.signal),
    ])
      .then(([workflows, workTypes]) => {
        if (!controller.signal.aborted) setCatalogue({ workflows, workTypes })
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : 'Could not load workflows.',
          )
      })
    return () => controller.abort()
  }, [showWorkflowCatalogue, catalogue, error])

  const workflows = new Map(
    catalogue?.workflows.map((workflow) => [workflow.key, workflow]),
  )
  const workTypes = [...(catalogue?.workTypes ?? [])].sort((left, right) =>
    left.name.localeCompare(right.name, 'en', { sensitivity: 'base' }),
  )
  const search = query.trim().toLocaleLowerCase()
  const matches = (workType: WorkType) =>
    [
      workType.name,
      workType.description,
      workflows.get(workType.assigned_workflow)?.name ?? '',
    ]
      .join(' ')
      .toLocaleLowerCase()
      .includes(search)
  const visibleCount = workTypes.filter(matches).length

  return (
    <section className="workflows-page" aria-labelledby="workflows-heading">
      <header className="workflows-header">
        <div>
          <p className="workflows-eyebrow">Engineering practices</p>
          <h1 id="workflows-heading">Workflows</h1>
          <p>Choose how each kind of work gets done.</p>
        </div>
        {catalogue && (
          <span className="badge">{catalogue.workflows.length} workflows</span>
        )}
      </header>
      <div className="workflows-tabs" role="tablist" aria-label="Workflows">
        {tabs.map(({ id, label }, index) => (
          <button
            key={id}
            id={`workflows-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={location.tab === id}
            aria-controls={`workflows-panel-${id}`}
            tabIndex={location.tab === id ? 0 : -1}
            onClick={() => navigate(id)}
            onKeyDown={(event) => {
              if (
                !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
              )
                return
              event.preventDefault()
              const direction = event.key === 'ArrowLeft' ? -1 : 1
              let nextIndex = (index + direction + tabs.length) % tabs.length
              if (event.key === 'Home') nextIndex = 0
              if (event.key === 'End') nextIndex = tabs.length - 1
              const next = tabs[nextIndex].id
              if (navigate(next))
                document.getElementById(`workflows-tab-${next}`)?.focus()
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {showWorkflowCatalogue && !catalogue && !error && (
        <p role="status">Loading work types and workflows…</p>
      )}
      {showWorkflowCatalogue && error && (
        <div className="feedback feedback-error" role="alert">
          <p>{error}</p>
          <button
            type="button"
            className="button button-secondary"
            onClick={() => setError('')}
          >
            Try again
          </button>
        </div>
      )}
      {catalogue && (
        <div
          id="workflows-panel-assignments"
          role="tabpanel"
          aria-labelledby="workflows-tab-assignments"
          hidden={location.tab !== 'assignments'}
          className="workflow-assignments"
        >
          <p className="workflows-scope">
            Manage defaults for each work type. New selections use the saved
            assignment; existing tasks keep their workflow snapshot. Refresh an
            unstarted task's workflow explicitly to adopt a changed default.
          </p>
          <div className="workflows-toolbar">
            <div className="workflows-search">
              <label className="field-label" htmlFor="work-type-search">
                Search work types or workflows
              </label>
              <input
                id="work-type-search"
                type="search"
                className="field"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by name, description, or workflow"
              />
            </div>
            <p role="status">
              {visibleCount} of {catalogue.workTypes.length} work types
            </p>
          </div>
          {visibleCount === 0 && (
            <p className="workflows-empty">
              {catalogue.workTypes.length
                ? 'No work types match your search.'
                : 'No work types are available.'}
            </p>
          )}
          <ul className="work-types-list" aria-label="Work types">
            {workTypes.map((workType, index) => (
              <li key={workType.key} hidden={!matches(workType)}>
                <WorkTypeCard
                  workType={workType}
                  index={index}
                  workflows={catalogue.workflows}
                  onUpdate={(updated) =>
                    setCatalogue(
                      (current) =>
                        current && {
                          ...current,
                          workTypes: current.workTypes.map((item) =>
                            item.key === updated.key ? updated : item,
                          ),
                        },
                    )
                  }
                />
              </li>
            ))}
          </ul>
        </div>
      )}
      {catalogue && location.tab === 'map' && (
        <div
          id="workflows-panel-map"
          role="tabpanel"
          aria-labelledby="workflows-tab-map"
        >
          <Suspense fallback={<p role="status">Loading workflow map…</p>}>
            <WorkflowMap
              key={location.workflow}
              workflows={catalogue.workflows}
              skillsCatalogue={skillsCatalogue}
              workflowKey={
                catalogue.workflows.some(
                  (item) => item.key === location.workflow,
                )
                  ? location.workflow
                  : 'plan-execute'
              }
              onChoose={(key) => navigate('map', key)}
            />
          </Suspense>
        </div>
      )}
      <div
        id="workflows-panel-skills"
        role="tabpanel"
        aria-labelledby="workflows-tab-skills"
        hidden={location.tab !== 'skills'}
      >
        <WorkflowSkillsLibrary {...skillsCatalogue} />
      </div>
    </section>
  )
}
