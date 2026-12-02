# Super Agent interface proposal

This document is historical: `material.css` and `prototype.css` were removed in #504, and the page now follows [the interface section of the design](../../design.md#interface).

Design handoff for ticket CA-2026-12-01.
Open super-agent-openbot.html in a browser to review the local fixture.
The desktop opens the release-regression topic beside its topic browser.
The production contract below applies when the views are connected to the hub.

## Material and type

Use CSS custom properties at the application root.
Put appearance resolution in theme/appearance.ts and live/appearance-model.ts.
Keep consumers on semantic variables so a user-selected accent or system color-scheme change redraws open sheets, dialogs and canvas controls together.

| Semantic role | Light | Dark | Use |
|---|---|---|---|
| Frame | #E8E8EB | #0D0D0D | Outer rail and space between panes |
| Canvas | #F5F5F6 | #1A1A1A | Topic browser, navigation surface |
| Sheet | #FFFFFF | #141414 | Conversation, editor and primary reading area |
| Surface | #F5F5F6 | #212121 | Inset composer, outcome and action cards |
| Raised / hover | #EAEAEC / #DEDEE1 | #292929 / #303030 | Selected rows, fields and pointer feedback |
| Divider / strong edge | #DDDDE0 / #C6C6CA | #333333 / #414141 | One-pixel sheet boundaries, active row and input outline |
| Text / secondary / muted | #212124 / #4F4F54 / #64646C | #EFEFEF / #B9B9BB / #929294 | Body, supporting text and timestamps |
| Success / waiting / failure | #26754A / #86590F / #AC403B | #85C6A2 / #E0B36C / #E8918C | Connected, needs attention, failure; fixed independently of the accent |
| Information / secondary category | #386D9B / #765192 | #86AFD5 / #C0A7D5 | Typed data and verification; pair with a label or glyph |

- **Accent.**
  Use one selected hue for actions, the active navigation cue, attention counts and focus.
  The prototype starts with warm orange #F4985C.
  The selected hue can be changed in appearance settings.
  For small labels, use a darker mixture against light chrome and a lighter mixture against dark chrome.
  In production, preserve saved preset IDs, all seven current swatches, custom six-digit hex and the contrast-aware on-accent/meta values from accentTokens().
  Keep semantic state and data type colors separate.
- **Geometry.**
  Use a 4, 6, 8, 12, 16, 24, 32 px rhythm.
  The desktop reference uses a 64 px rail, 296 px topic pane, 38 px tab band and roughly 57 px two-line topic rows.
  Use 6–8 px radii on controls and rows, approximately 10 px on inline results, 13–16 px on message bubbles and composers, and a circular add action.
  Prefer a one-pixel outline on selected objects.
  Keep drop shadows for floating overlays; reduce the old stacked inset bevels on stationary sheets and controls.
- **Typography.**
  Use the system UI family with PingFang SC and Microsoft YaHei fallbacks.
  Use 12–13 px for time, status and tabs, 14 px for interface labels, 15–16 px for messages and 18–24 px for content titles.
  Use regular body and medium/semibold section or row titles.
  Preserve the existing small, standard, large and extra-large chat scales of 0.90, 1.00, 1.12 and 1.25.
  Set body line height around 1.55 in the message stream and approximately 1.35 in chrome.
  Use tabular numerals for time, usage and phase counts.
  Limit monospace to actual code and identifiers.
- **Icons.**
  Use the existing parts/icons.tsx 24-unit viewBox and round caps/joins.
  Render 14–16 px inline and 18–20 px in rail/toolbar controls.
  Match optical size across repository, daily, unread, link, attachment and typed-port glyphs.
  Use a larger hit area around small glyphs; touch actions should approach 44 px.
  Only the supplied Super Agent orbital mark is a brand asset.
- **Motion.**
  Keep focus, press and popup changes short, at most 120–150 ms.
  Status, quota rings and canvas edges can be static.
  Honor prefers-reduced-motion.
  Keep scroll and selection functional without animation.

## CSS and view integration

| File | Change |
|---|---|
| styles/material.css | Replace material gradients, hard highlights and multiple inset shadows with the palette above. Keep the public semantic properties consumed by existing controls. Preserve high-contrast focus and state-dot tones. |
| styles/workspace.css | Retain panel persistence, tabs and dividers. Add rail, topic browser and sheet tracks; manage the mobile single-surface stack and project/tab strip overflow. Container queries should react to pane size as well as viewport width. |
| styles/page.css | Apply the component measures to topic rows, composers, attachment previews, workbench cards, flow nodes, dialogs and settings forms. Drive visual state from existing model/ARIA state. |
| styles/todos.css | Use the common row and detail-sheet tokens. Keep the completion control and edit/handoff actions separately focusable. |
| styles/prototype.css | Reconcile older selectors used by live views so their defaults do not override the new semantic surfaces. Verify icons, viewport units and safe-area behavior in installed PWA mode. |
| packages/catalog/src/messages.ts | Reuse existing string keys. Add Chinese keys only for genuinely new user-visible affordances. Keep display localization outside data and domain logic. |

## Subject, scope and navigation

A row represents a subject being discussed with the same brain.
The leading mark identifies a repository or a daily topic.
Selecting another row changes the subject.
The right pane retains the same speaker identities across topics.
A transfer is a private delivery with a source and an attachment or text.
Sending to that area must never start a brain turn.

| Destination | Production entry points under packages/web/src | Interaction contract |
|---|---|---|
| Shell, status and workspace | parts/Shell.tsx, Workspace.tsx, Allowance.tsx, useNavigation.ts, live/workspace*.ts | Use a narrow icon rail with the existing orbital mark. Tooltip and accessible name identify each action. Show the brain model, separate hub and brain lamps, and per-provider allowances on demand. Keep one workspace tab per code, daily, tickets, tasks, flows and transfer area, plus file tabs. Preserve layout selection, divider resizing, tab moves, per-pane project linking, saved layout and default restoration. |
| Topics and files | views/ConversationView.tsx, TopicActions.tsx, Entries.tsx, ConversationChains.tsx, TransferView.tsx, parts/Attachments.tsx, FilePreview.tsx, FileViewer.tsx | Code and daily select the message scope. Code also supports all repositories or one project. All/unread selects a reading state. Include recent and archived subjects, aggregate stream, creation, rename, merge/undo and archive. Row opens its conversation. Preserve direct entry links, reply/quote, move message and routing suggestion, local drafts, attachments, retry, results and ticket notices. A start card retains the arrangement fingerprint. Desktop preview uses a file tab with download, browser open, previous/next; phone preview returns to origin. Preserve sandboxed HTML and supported file-type renderers. |
| Workbench | views/WorkbenchView.tsx, CanvasWorkbench.tsx, ProjectTabs.tsx, StartCard.tsx, NewProjectDialogs.tsx | Repository tabs precede the graph and linked conversation. Keep All, daily, pinned repository order, pin/unpin and project creation. Lay connected tickets out in dependency order, wrap on resize and retain off-project predecessor references. Daily tickets use one column. The phase bar presents waiting, execution, verification and merge; display scheduled origin, queued work, repair links and verification state. Opening a pending card shows eligible machine, engine, model and effort, immediate work, and later dependent work. Invalidate a start card when the arrangement changes. |
| Owner actions and ticket detail | views/HoldCard.tsx, StuckCard.tsx, QuestionCard.tsx, TicketView.tsx, TicketParts.tsx, Decisions.tsx, UiScreenshots.tsx, parts/TicketPopup.tsx | The waiting stack belongs to Workbench. A notice in chat opens the corresponding card. Show held operation, target and evidence before its one-press confirm/refuse. Stuck shows cause, guidance and resume/give up. Questions retain options, free text, pending and replied states. Ticket detail includes decisions above the timeline, choice/reason/alternatives, accept or opinion, verification rule/round, logs, linked work, output attachments and before/after screenshot pairs. Preserve shareable ticket URL and return context. |
| Tasks | views/TodosView.tsx, styles/todos.css | Today includes overdue items. Planned groups by day. Inbox contains unlisted open tasks, Completed includes the latest 100. Preserve quick add, details, title, note, list, due date/time, delete, complete/reopen and list management including rename, reorder, archive and restore. Handoff opens a daily topic and completes the task atomically. An existing link reopens its topic. |
| History and memory | views/HistoryView.tsx, MemoryView.tsx, SettingsView.tsx | Keep existing settings deep links and rail or More shortcuts. History supports search, more results, error/retry and ticket detail. Memory separates suggested changes from saved entries. Show origin, scope and the existing text for replacement/removal proposals. Retain accept/decline, share/send when applicable, add, edit and delete. |
| Flows and schedules | views/FlowsView.tsx, FlowCanvas.tsx, FlowInspector.tsx, FlowRuns.tsx, FlowProposals.tsx | Project tabs have their own ordering. All includes daily schedules. Clicking a flow enters its graph with a compact selector and revision actions; list, inspector and flow discussion can collapse. Preserve trigger filters/deep links, enable/pause/resume/delete triggers, next occurrence and schedule-origin tickets. Keep all node kinds, input/output sources and typed ports, validation, module promotion/pinning/upgrades and diffs, graph layout, revision review, run history, approval steps and paused-run resumption. |
| Remote and voice | views/RemoteView.tsx, VoiceCall.tsx, live/voice-call.ts | A remote row uses the friendly peer name, availability and an open action where reachable. Preserve peer-scoped navigation. Voice has availability, connecting, active, muted, disconnected/reconnect, playback recovery, transcript, summary review, confirm/send, open sent message and hang-up. |
| Settings | views/SettingsView.tsx, MoreView.tsx, parts/Allowance.tsx | Keep appearance, machines, repositories, models, connections, usage, history, memory and reminders addressable. Preserve custom accent, chat text scale, worker order/fallback, repository aliases/pins/archive, machine enrollment/revocation, storage/load thresholds, connection/inbox token management, API budgets, reset windows, push subscription, reminder time and sync log. Feature availability still follows the connected installation. |

## Work surfaces and behavior

- **Topic browser.**
  Back, forward and collapse sit above search.
  Place a filter affordance inside the search field and a circular add control beside it.
  All/unread sits above the list with list settings at the trailing edge.
  Each row aligns its title and timestamp on the first baseline and truncates the last message on the second.
  Indicate a waiting owner action with a label; show unread with a dot or count and an accessible name.
  A selected row gets a quiet fill.
  Restore search, scope and scroll when returning from a topic.
- **Conversation.**
  Keep the selected thread attached to the sheet through the 38 px tab strip.
  Inactive tabs sit directly on the frame and show a short separator; the separator clears next to a selected or hovered tab.
  Use an outlined top edge, rounded shoulders and concave joins on the active tab; reveal close on hover or focus.
  Target widths are 96–140 px.
  Keep long streams independently scrollable.
  Anchor the rounded multiline composer below them, with attachment preview and quoted excerpt above the input.
  Preserve the user's reading position on incoming messages.
- **Flow canvas.**
  Put the step name above its rounded surface.
  Show the actual prompt/operation, model and effort where applicable.
  Put typed input/output handles on opposite edges.
  Idle edges are fine, dashed cubic curves; selection increases contrast.
  Drag highlights compatible targets; the inspector also offers a keyboard-accessible connection picker.
  The lower left has zoom, fit, arrange and overview.
  Center the tool shelf independently of the inspector.
  Display node output or failure inside the node.
  Run always identifies an owner-confirmed whole revision.
  Editing creates a draft; accepting a proposal and authorizing a run are separate events.
  A retry resumes a supported run against its confirmed revision.
  A draft has no node execution action.
- **Responsive shell.**
  Wide windows can show more than one work surface.
  As width decreases, drop secondary panes before reducing message measure or control hit areas.
  Tablet keeps navigation available and uses a dismissible inspector/conversation pane when the graph needs the space.
  On phones, select a list row to enter its conversation.
  Back restores the filtered list.
  The six phone destinations remain tasks, tickets, code, daily, transfer and More.
  More reaches flows, remote, settings and status.
  In portrait workbench, place the project strip before the chain and its contextual panels.
  Phone flows retain the existing read-only list/overview contract.
  Keep sticky controls inside safe-area insets; restrict deliberate panning to the canvas.
  Use 100dvh, min-width:0 on flex/grid children, wrapping labels, internal vertical scrolling and independently scrollable tab strips.
- **State handling.**
  Model normal, hover, focus-visible, pressed/selected, pending, unavailable, failed and settled.
  Use native buttons and disabled semantics, accessible names on icon controls, keyboard selection, focus containment/return in dialogs, Escape, and a polite status region for async outcomes.
  On touch, expose hover-only actions in menus.
  A successful action updates the object and every visible representation.
  Preserve entered text on failure; repeated submissions are idempotent.
  State dots must have adjacent text or an accessible label.
  On an empty search, keep the search controls present.
- **Data boundaries.**
  All prototype records and interactions are local examples.
  Keep Chinese visible strings in the existing catalog in production.
  Use friendly display names, basename-only attachment labels and formatted times.
  Preserve existing endpoint contracts, PWA install/offline shell, push/deep links, feature flags and the appearance preferences in local storage.

## Production behavior behind the fixture

The prototype runs entirely in the browser.
Its tasks, files, quotas, connections and flow runs are sample records.
Sending a message, approving a held operation or accepting a revision only changes this fixture.
Keep the existing hub-side authorization, validation, concurrency and persistence when implementing these surfaces.

| User journey | Review the prototype for | Production integration check |
|---|---|---|
| Return to a subject | Search or filter the topic browser, open a subject, open its report, then return | Keep subscriptions, entry anchors, unread state, per-subject drafts and pane links across reconnects. |
| Hand off work | Review the chain and waiting stack, choose a worker, open ticket detail, then give feedback on a decision | Use the current arrangement fingerprint, predecessor checks, verification rules and decision review API. Only the Workbench waiting stack may resolve a held operation. |
| Manage a task | Quick-add a task, set its list/date, hand it to the brain, then reopen its linked discussion | Keep the hub's transaction and installed time zone. Reopening a task retains its topic link. |
| Change a flow | Inspect the node, review a proposal, confirm the revision, run it, then read the result | Validate graph edges, ports, versions and modules on the hub. Keep historical runs bound to their own revision. Trigger changes and scheduling use the same production endpoints as today. |
| Check capacity | Open a usage ring, inspect its provider and reset window, then visit settings | Read the provider's actual usage windows. Missing usage shows an unknown state. Distinguish a disconnected brain from a disconnected hub and a reachable peer from an eligible worker. |
| Reopen a workspace | Carry a topic and related ticket between pane arrangements, then restore the saved layout | Preserve the five layout modes in live/workspace.ts, page-tab uniqueness, dragged assignments, min sizes and previous layout restoration. Existing URLs, phone Back behavior and PWA launch routes still select the same object. |

The working rail, compact project tabs and topic/transfer scope controls are the prototype navigation.
The production multi-pane manager, calendar delivery and service-specific editors should keep the detailed contracts above.
The production file viewer must retain content-type handling and grouped navigation for existing files.
The standalone fixture previews demonstration content and browser-selected attachments.
Remote control, quota consumption, microphone input, enrollment, notification delivery and scheduling remain backed by their existing services in the implementation.

## Source record and attribution

The references below were read from OpenBot main at commit 5bc376e4d778c0ff98833aae9266706a18f75935.
The Super Agent behavior inventory was checked against main at 87fc9411b5245d61e56a35461c7524ba7cc42957, including the “Interface” section of docs/design.md, the Chinese text catalog, the shell, the view components and the appearance model.

| OpenBot source, relative to repository root | Detail carried into the proposal |
|---|---|
| packages/brand/src/tokens.css and tokens-light.css | Canvas, frame, sheet, grouped surfaces, control fills, text hierarchy, border alpha, type sizes, control and glyph sizes, spacing and radii. |
| src/renderer/src/styles/app-shell.css and packages/ui/src/features/window/page-rail.css | Separate the frame, app rail and sheet. Keep the upper control band thin and place persistent status controls low on the rail. |
| packages/ui/src/features/sidebar/SidebarAgentRow.tsx, sidebar-tabs.css, sidebar-filter.css and sidebar-threads.css | Two-line row with a time and waiting state, quiet active background, list settings and filter affordance. Super Agent replaces the avatar slot with a shared scope symbol. |
| packages/ui/src/features/conversation/threads/ThreadTabs.tsx and packages/ui/src/features/conversation/styles/agent-threads.css | Thread selection, hovering and focusing a close action, tab width limits, border joins and inactive separators. |
| packages/ui/src/features/conversation/styles/composer.css | Composer containment and attachment space at the bottom of the conversation surface. |
| packages/ui/src/features/workflows/WorkflowCanvas.tsx, WorkflowCanvasHud.tsx, WorkflowLlmNode.tsx and workflow-nodes.css | Canvas-first composition, corner navigation tools, centered editing shelf, floating labels, typed ports, embedded model configuration and inline run feedback. The source edge is 1.5 px with a 5/5 dash; done, focused or selected edges become solid. Super Agent keeps revision authorization at the flow level. |
| src/renderer/stories/Workflows.stories.tsx | Actual source of the OpenBot workflow comparison, rendered from its Example story with Chinese locale and light appearance. The story supplies some example content in English. |

OpenBot carries the PolyForm Noncommercial 1.0.0 license.
Its NOTICE identifies “Copyright 2026 Synthetify Labs spółka z ograniczoną odpowiedzialnością.”
If implementation incorporates source from these files, retain the applicable license and copyright notice with the adapted material, document the files and upstream commit, and check third-party notices for any separately imported assets.
Use Super Agent's own orbital mark from packages/web/public/icons/mark.svg and its existing icon component for production.
The comparison images are research references.

[OpenBot reference tree](https://github.com/nightly-labs/openbot/tree/5bc376e4d778c0ff98833aae9266706a18f75935) · [Upstream license](https://github.com/nightly-labs/openbot/blob/5bc376e4d778c0ff98833aae9266706a18f75935/LICENSE) · [Upstream notice](https://github.com/nightly-labs/openbot/blob/5bc376e4d778c0ff98833aae9266706a18f75935/NOTICE)
