import type { WorkflowGraph } from './api'
import { orderedNodes } from './graph'
import { RequirementList, StepSkillList } from './WorkflowRequirements'

interface ComparedWorkflow {
  graph: WorkflowGraph
  skillIds: string[]
}

export function WorkflowComparison({
  latest,
  draft,
  skillNames,
}: {
  latest: ComparedWorkflow
  draft: ComparedWorkflow
  skillNames: ReadonlyMap<string, string>
}) {
  return (
    <div className="workflow-comparison">
      {[
        { name: 'Latest saved version', ...latest },
        { name: 'Your draft', ...draft },
      ].map(({ name, graph, skillIds }) => (
        <section key={name} className="surface">
          <h3>{name}</h3>
          <p className="workflow-muted">
            Entry:{' '}
            {graph.nodes.find((node) => node.id === graph.entry_node_id)?.title}
          </p>
          <h4>Skills</h4>
          {skillIds.length ? (
            <ul aria-label="Attached skills">
              {skillIds.map((id) => (
                <li key={id}>{skillNames.get(id) ?? id}</li>
              ))}
            </ul>
          ) : (
            <p className="workflow-muted">No skills attached.</p>
          )}
          {orderedNodes(graph).map((node) => (
            <details key={node.id}>
              <summary>{node.title}</summary>
              <p>{node.description}</p>
              <StepSkillList
                skillIds={node.skill_ids}
                skillNames={skillNames}
                nested
              />
              <RequirementList requirements={node.requirements} />
              <p>Outputs: {node.outputs.join('; ') || 'None specified'}</p>
              {node.iteration_note && <p>Iteration: {node.iteration_note}</p>}
              <p className="workflow-muted">
                Position: {node.position.x}, {node.position.y}
              </p>
              <ul>
                {graph.edges
                  .filter((edge) => edge.source === node.id)
                  .map((edge) => (
                    <li key={edge.id}>
                      {
                        graph.nodes.find((item) => item.id === edge.target)
                          ?.title
                      }
                      : {edge.condition}
                    </li>
                  ))}
              </ul>
            </details>
          ))}
        </section>
      ))}
    </div>
  )
}
