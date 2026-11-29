# Compact Operations and workspace

No prerequisite commits are needed.

1. `style: simplify operations and workspace panels`
   - **Frontend:** Remove the Operations subtitle and search/project filters,
     placing Board and Activity beside New Task in the header. Widen the popup,
     show only the workflow diagram in Workflow without an internal scrollbar,
     and make validation Evidence a disclosure that starts closed.
   - **Backend:** **No changes.**
   - **Database:** **No changes.**

Keep approval actions visible independently of the validation evidence disclosure.
Verify header reflow, diagram containment, evidence toggling, retained chat drafts,
and the shared conversation layout in desktop and phone viewports.

Verified locally: all 28 focused Chromium checks passed, including header reflow,
diagram containment, evidence open/close, approval flows, and chat layout. The
production build, lint, and frontend formatting passed. Desktop and phone previews
confirmed the wider popup and an expanded diagram without internal scrolling.
