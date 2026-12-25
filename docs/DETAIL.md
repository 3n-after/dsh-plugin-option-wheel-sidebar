# Option wheel sidebar

The left column of the app, rebuilt as two wheels. The left wheel is your
workspace folders; the right wheel is the sessions inside whichever folder the
left wheel is pointing at. Both are the React Bits `OptionWheel` — options laid
out on a circle, the middle one bright and sharp, the ones above and below
curving away, blurred and faded.

## Why two wheels instead of a tree

The shipped browser is a tree: groups, expand arrows, indented rows. It is good
at showing everything at once and bad at the one thing this column is used for —
getting to a different session quickly. A tree makes you aim at a small row and
click. A wheel makes you flick and land, and it uses the column's vertical space
for the whole list rather than for one indented branch.

Two levels because the data has two levels. Folders are stable and few; sessions
are many and churn. Splitting them means the folder list never scrolls away
while you are looking for a session, and a folder switch is one gesture instead
of a scroll.

## Selecting vs opening

Scrolling, dragging and a **single click** on an option move the **highlight**
only. **Double-click** the centred option to open it directly — no button
needed. <kbd>Enter</kbd> on the focused wheel and the footer button also open
the highlighted session; the button is kept as a fallback and reads
`打开 · <session title>`, so what it will open is always spelled out.

The double-click is detected on the wheel layer, not on individual rows. The
first click re-centres the wheel, so the row slides out from under the pointer
before a row-level `dblclick` could fire. Activating the centred option on the
second click keeps the gesture reliable even when it lands on a neighbour.

## Layout

| Area | Contents |
| --- | --- |
| Header | The active folder's name. |
| Left column (38%) | Workspace folders, as a wheel. |
| Right column | Sessions of the highlighted folder, newest first. |
| Under the wheels | A 2×2 glass stats dashboard (input tokens, cache hit rate, context usage, token generation rate in tok/s), each card with an accent icon badge, ring/pill indicator and a full-bleed smooth area sparkline. |
| Below the cards (wide layout) | CPU/GPU usage and temperature strip with VRAM and mini history bars; switch GPU with one click. |
| Footer | `打开 · <title>` primary button, and `+` to add a workspace folder. |
| Error row | Appears above the footer when opening or adding fails. |

The rail (collapsed sidebar) renders a single icon button that expands the
sidebar; a wheel has nothing to show at 36 px wide.

## What is listed

Sessions are filtered the way the shipped browser filters them: blank sessions
and archived sessions are left out, and the rest are ordered by last update.
That keeps the wheel to things you can actually open.

Each session carries a small dot when it has state worth seeing before you open
it — waiting on you, running, or finished with an unread result. The dot reads
the same `useSessionStatus` hook the shipped rows use, so it agrees with the rest
of the UI.

## What replaced what

This plugin occupies the `sidebar.workspaces` slot, which is a `single` slot: one
occupant renders, and a dynamically registered entry is assigned a lower
priority than the shipped one, which makes it the winner. So the shipped
`WorkspaceBrowser` is shadowed, not augmented.

That shadowing is the point — the tree *is* what this plugin replaces — but it
has one consequence worth stating: the row-level slots the shipped browser
declares (`sidebar.workspaces.session.row.action`, `sidebar.session.row.leading`,
`sidebar.session.row.trailing`, `sidebar.session.row.hover`,
`sidebar.workspaces.directoryFlow`) still exist on the slot ledger, because
ui-workspace declares them and this plugin does not re-declare them. Other
plugins that inject into those slots therefore keep working without throwing;
their entries simply have no rows to decorate. Declaring them here would have
thrown `duplicate declaration` at load time.

Not carried over: search, the session context menu, drag-to-reorder, the
directory-flow dialog, archive/unarchive controls, and pinned ordering. Add a
workspace folder is still there (`+`, through the host directory picker).

## Where the stats come from

The dashboard reads two Session projections, and they behave differently
enough to be worth spelling out:

| Projection | Wire value | In a session list row? |
| --- | --- | --- |
| `tokenUsage` | `{ uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }` | yes |
| `contextPressure` | `{ contextWindow?, pressureTokens?, projectedTokens? }` | no — declared `summary: false` |

Because one of the two never reaches the browser through list rows, the panel
does not try to read projections client-side at all: it polls
`/option-wheel-sidebar/stats?sessionId=<id>` every two seconds, and that one
route resolves both projections from the host (live registry first, projection
cache as the fallback for a stored session). Polling one small route also keeps
the Host and Client halves from disagreeing about which numbers are current.

The sparklines are not derived from the projections — those are cumulative
totals with no time dimension. Each card's series is a 24-sample ring buffer
the panel fills as it polls, so a freshly opened sidebar draws no line until it
has observed at least two samples.

Absent a session, or on a host without `sessionProjections`, the route answers
`values: null` and the dashboard renders a single centred empty-state card
rather than four zeroes.

## The wheel itself

The motion is a direct port of React Bits' `OptionWheel`, unchanged in
behaviour:

- one `requestAnimationFrame` loop eases the position toward its target with
  frame-rate independent exponential smoothing (`k = 1 - exp(-dt / tau)`),
- options sit on a circle whose radius keeps the arc between neighbours equal to
  one row height (`R = rowH / tiltRad`), so `tilt` controls how tightly the
  wheel curls and `curve` scales how far it bends away from the edge,
- each option is positioned by writing `transform` / `opacity` / `filter` and a
  `--ow-p` custom property straight onto the node, so no React render happens
  per frame.

Two changes from the original:

1. **The tick sound is gone.** It defaulted to off and needs an asset this
   bundle does not ship.
2. **Labels clip to one line.** The original assumes short words; session titles
   are not short words. Long titles ellipsize with the full text in `title`.

Theme is inherited, not hardcoded: only `--dsw-alias-*`, `--dsw-radius-*` and
`--dsw-font-*` tokens are used, so light and dark both follow the host.

## Behaviour when there is nothing to show

| State | What renders |
| --- | --- |
| No workspaces at all | Left: "No workspaces yet". Right: "Add a folder to start". Footer keeps `+`. |
| Folder with no sessions | Right column shows the empty-folder line; the open button disables. |
| Collapsed sidebar | A single expand button. |

## Folding and cleanup

Everything lives inside `apply` and is registered through `ctx.effect` /
`ctx.slots.inject`, so unloading the plugin removes the injected style node, the
locale dictionaries, the slot entry and every listener the wheels installed. No
timer or animation frame outlives its component: the rAF loop is cancelled on
unmount and the wheel-timer is cleared with the wheel listener.
