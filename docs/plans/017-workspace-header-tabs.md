# Workspace header tabs

No prerequisite commits are needed.

1. `style: move workspace tabs into popup header`
   - **Frontend:** Place Workspace and Changes in the top header row immediately
     before the close button, removing the separate tab strip. On phone widths,
     keep those controls in the top row and place the task title below them.
   - **Backend:** **No changes.**
   - **Database:** **No changes.**

Verify the existing conversation layout checks, production build, lint, formatting,
and tab alignment in the shared desktop and phone preview.

Verified locally: all 20 responsive chat checks, production build, lint, and
formatting passed. Header alignment was inspected in the desktop and phone preview.
