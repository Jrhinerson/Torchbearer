# Modal task workspace

Apply the Operations preview annotations: fill the available desktop height with
board columns, open task work in a popup of comparable size to the former inline
workspace, and place the conversation below the workflow map. Replace Flow with
Workspace and remove the separate Conversation tab and focus-mode control.

No prerequisite commits are needed.

1. `feat: unify task workspace in a board modal`
   - **Frontend:** Make desktop columns fill the remaining viewport with separate
     scrolling, and present workflow, chat, and evidence in one modal Workspace.
     Retain Changes, responsive disclosure panels, drafts across tabs, explicit
     approvals, historical evidence, Escape dismissal, and focus return.
   - **Backend:** **No changes.**
   - **Database:** **No changes.**

Keep code changes in Changes and human decisions in Workflow & attempts so the
chat column is dedicated to the conversation. Fetch full diff previews only when
Changes opens; fingerprint checks continue to protect approvals in Workspace.

Validation covers production build, lint and formatting, the affected conversation
and workflow checks, viewport-height filling, modal background isolation, draft
retention, keyboard dismissal/focus, and desktop/mobile preview inspection.

Verified locally: production build, TypeScript, lint, and frontend formatting
passed. The affected browser suite passed 44 cases; its stale-approval assertion
was updated to the new inspector location and passed on a focused rerun. Four
final desktop sizing/scroll-lock checks also passed. Desktop and phone layouts
were inspected in the shared localhost preview. No backend or migrations changed.
