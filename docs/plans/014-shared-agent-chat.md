# Shared agent chat

Reference: the local T3 Code source supplied at
`C:/Users/jorda/Downloads/t3code-main/t3code-main`. Its web chat uses a 46rem
content column (`index.css`), right-aligned 80% user bubbles
(`TimelineUserMessageRow.tsx`), a rounded composer (`ComposerSurface.tsx`),
and quiet message-copy controls (`MessageCopyButton.tsx`). Adapt those patterns
to Torchbearer's existing palette and supported agent actions.

No prerequisite commits are needed.

1. `feat: unify agent conversations with T3 chat patterns`
   - **Frontend:** Apply one chat treatment to refinement, planning,
     implementation, code review, final review, and retrospectives in embedded
     and focused workspaces. Add agent identity, Markdown user messages, message
     and code copying, timestamps, and scroll following that respects reading
     position during updates and layout changes. Compact the shared header and
     phone workspace toolbar to leave more room for the conversation.
   - **Backend:** **No changes.**
   - **Database:** **No changes.**

Use the existing send, stop, retry, revision, send-back, and explicit approval
actions. The reference's model selection, attachments, streaming, and queue or
steering controls require capabilities outside this frontend change.

Verification: production build, lint, formatting, project checks, and Chromium
conversation tests. Cover Markdown safety, clipboard success/failure, keyboard
access to quiet actions, live history updates, expanded diagnostics, dark/light
themes, narrow viewports, and the existing approval and recovery flows.

Verified locally: `python scripts/check.py` passed, including 368 backend tests.
The affected Chromium suite passed all 43 tests; the final compact-header layout
also passed all 20 dedicated chat tests. Frontend formatting, lint, and production
build passed after the final changes. Desktop and phone screenshots were inspected
under the ignored `test-results/` directory. No backend code or migrations changed.
