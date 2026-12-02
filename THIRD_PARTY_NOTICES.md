# Third-party notices

## OpenBot

Super Agent adapts interface token values and styles from [OpenBot at commit 5bc376e4d778c0ff98833aae9266706a18f75935](https://github.com/nightly-labs/openbot/tree/5bc376e4d778c0ff98833aae9266706a18f75935).
OpenBot is licensed under the [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0/).

Required Notice: Copyright 2026 Synthetify Labs spółka z ograniczoną odpowiedzialnością.

Required Notice: For a commercial license, contact licenses@openbot.run.

| Upstream files | Super Agent adaptations |
| --- | --- |
| `packages/brand/src/tokens.css`, `packages/brand/src/tokens-light.css` | `packages/web/src/styles/material.css` |
| `src/renderer/src/styles/app-shell.css`, `packages/ui/src/features/window/page-rail.css`, `packages/ui/src/features/window/PageRail.tsx` | `packages/web/src/styles/shell.css`, `packages/web/src/styles/workspace.css`, `packages/web/src/parts/Shell.tsx`, `packages/web/src/parts/Allowance.tsx` |
| `packages/ui/src/features/conversation/styles/agent-threads.css` | `packages/web/src/styles/shell.css`, `packages/web/src/styles/workspace.css`, `packages/web/src/styles/page.css` |
| `src/renderer/src/styles/app-shell.css`, `packages/ui/src/features/sidebar/SidebarAgentRow.tsx`, `sidebar-tabs.css`, `sidebar-filter.css`, `sidebar-threads.css` | `packages/web/src/views/TopicBrowser.tsx`, `packages/web/src/styles/topics.css` |
| `packages/ui/src/features/conversation/threads/ThreadTabs.tsx`, `styles/agent-threads.css`, `styles/composer.css` | `packages/web/src/views/ConversationView.tsx`, `packages/web/src/styles/topics.css` |
| `packages/ui/src/features/conversation/styles/messages.css`, `file-preview.css` | `packages/web/src/styles/topics.css` |
| `packages/ui/src/features/workflows/workflows.css`, `packages/ui/src/features/workflows/workflow-nodes.css` | `packages/web/src/styles/page.css` (workbench canvas, nodes and connectors) |
| `packages/ui/src/features/conversation/styles/chat-action-card.css`, `packages/ui/src/features/conversation/styles/interaction-cards.css`, `packages/ui/src/features/conversation/styles/open-waits.css` | `packages/web/src/styles/page.css` (waiting cards and decision review) |
| `packages/ui/src/features/conversation/styles/timeline.css`, `packages/ui/src/styles/primitives.css` | `packages/web/src/styles/page.css`, `packages/web/src/styles/workspace.css` (ticket detail, timeline and dialogs) |
| `packages/ui/src/features/workflows/WorkflowCanvas.tsx`, `WorkflowCanvasHud.tsx`, `WorkflowLlmNode.tsx`, `workflow-nodes.css`, `workflows.css` | `packages/web/src/views/FlowCanvas.tsx`, `packages/web/src/views/FlowsView.tsx`, `packages/web/src/styles/page.css` (camera, canvas HUD, node cards, typed ports and edges) |
| `packages/ui/src/features/conversation/styles/interaction-cards.css`, `packages/ui/src/features/sidebar/sidebar-threads.css` | `packages/web/src/styles/page.css` (flow run history, proposal cards and inspector results) |
| `packages/ui/src/features/conversation/styles/task-list.css`, `packages/ui/src/styles/primitives.css` | `packages/web/src/styles/todos.css`, `packages/web/src/styles/utility-pages.css` (to-do groups and dialog surfaces) |
| `packages/ui/src/features/sidebar/sidebar-threads.css`, `packages/ui/src/features/conversation/styles/interaction-cards.css`, `packages/ui/src/features/conversation/styles/voice.css` | `packages/web/src/styles/utility-pages.css` (history, memory, trigger rows and voice) |
| `packages/ui/src/features/settings/settings-modal.css`, `packages/ui/src/features/settings/hosted-servers.css`, `packages/ui/src/styles/primitives.css`, `packages/ui/src/features/window/page-rail.css` | `packages/web/src/styles/utility-pages.css` (settings, remote access and phone navigation) |
