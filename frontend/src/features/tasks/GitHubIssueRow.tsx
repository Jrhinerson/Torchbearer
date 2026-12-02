import { useState } from 'react'
import type { GitHubIssue } from './GitHubIssuePicker'

function AssigneeAvatar({ name, url }: { name: string; url: string }) {
  const [failed, setFailed] = useState(false)
  return url && !failed ? (
    <img
      className="github-assignee-avatar"
      src={url}
      alt=""
      width={28}
      height={28}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  ) : (
    <span
      className="github-assignee-avatar github-assignee-initial"
      aria-hidden="true"
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}

export default function GitHubIssueRow({ issue }: { issue: GitHubIssue }) {
  const assignees = issue.assignees ?? []
  return (
    <>
      <span className="github-issue-main">
        <span>
          #{issue.number} {issue.title}
        </span>
        <small>{issue.repository}</small>
      </span>
      <span className="github-issue-assignees" aria-label="Assignees">
        {assignees.length ? (
          assignees.map((assignee) => (
            <span className="github-assignee" key={assignee.login}>
              <AssigneeAvatar name={assignee.name} url={assignee.avatar_url} />
              <span>
                <span>{assignee.name}</span>
                {assignee.name !== assignee.login && (
                  <small>@{assignee.login}</small>
                )}
              </span>
            </span>
          ))
        ) : (
          <span className="github-unassigned">Unassigned</span>
        )}
      </span>
    </>
  )
}
