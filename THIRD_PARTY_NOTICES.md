# Third-party notices

## OpenBot

Super Agent adapts interface tokens, styles and component behaviour from [OpenBot at commit 871cb15c4957683de2a156ada116bfbee5bd7e36](https://github.com/nightly-labs/openbot/tree/871cb15c4957683de2a156ada116bfbee5bd7e36).
OpenBot is licensed under the [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0/).

Required Notice: Copyright 2026 Synthetify Labs spółka z ograniczoną odpowiedzialnością.

Required Notice: For a commercial license, contact licenses@openbot.run.

| Upstream files | Super Agent adaptations |
| --- | --- |
| `packages/brand/src/tokens.css`, `packages/brand/src/tokens-light.css` | `packages/web/src/styles/openbot/tokens.css`, `packages/web/src/styles/variables.css`, `packages/web/src/theme/appearance.ts`, `packages/web/src/live/appearance-model.ts` |
| `src/renderer/src/styles/base.css`, `packages/ui/src/styles/sr-only.css` | `packages/web/src/styles/base.css` |
| `packages/ui/src/styles/primitives.css` | `packages/web/src/styles/openbot/primitives.css`, `packages/web/src/styles/components.css` (buttons, badges, inputs, switches, cards, items, tooltips, dialogs, spinners and skeletons) |
| `packages/ui/src/button.tsx`, `packages/ui/src/tooltip.tsx`, `packages/ui/src/badge.tsx`, `packages/ui/src/form.tsx`, `packages/ui/src/confirm-dialog.tsx` | `packages/web/src/ui/Button.tsx`, `packages/web/src/parts/icons.tsx`, and the button, badge, field and dialog markup across `packages/web/src/views` and `packages/web/src/parts` |
| `packages/ui/src/switch.tsx` | `packages/web/src/ui/Switch.tsx` |
| `packages/ui/src/styles/action-menu.css` | `packages/web/src/styles/openbot/action-menu.css` |
| `packages/ui/src/features/conversation/CodeBlock.tsx`, `packages/ui/src/features/conversation/DataTable.tsx` and their `.message-code-*` and `.message-data-table-*` styles | `packages/web/src/parts/MarkdownBlocks.tsx`, `packages/web/src/parts/CopyButton.tsx`, `packages/web/src/styles/page.css` |
| `packages/ui/src/components/ScrollEdges.tsx`, `packages/ui/src/styles/scroll-edges.css` | `packages/web/src/ui/ScrollEdges.tsx`, `packages/web/src/styles/openbot/scroll-edges.css`, `packages/web/src/styles/views.css` (conversation stream edge fade) |
| `packages/ui/src/sliding-tabs.tsx`, `packages/ui/src/styles/sliding-tabs.css` | `packages/web/src/ui/SlidingTabs.tsx`, `packages/web/src/styles/openbot/sliding-tabs.css` |
| `packages/ui/src/features/sidebar/SidebarTabs.tsx`, `packages/ui/src/features/sidebar/sidebar-tabs.css` | `packages/web/src/ui/SlidingTabs.tsx` (`SlidingTabs.Scroller`), `packages/web/src/styles/openbot/sidebar-tabs.css` |
| `packages/ui/src/features/conversation/TabShape.tsx`, `packages/ui/src/features/conversation/styles/header-layout.css`, `src/renderer/src/features/window/window.css` | `packages/web/src/ui/TabShape.tsx`, `packages/web/src/styles/openbot/tab-shape.css` |
| `packages/ui/src/features/conversation/styles/agent-threads.css` | `packages/web/src/styles/openbot/thread-tabs.css` |
| `src/renderer/src/styles/app-shell.css`, `src/renderer/src/features/window/window.css` (window frame, panel and column lines), `packages/ui/src/features/window/page-rail.css`, `packages/ui/src/features/window/PageRail.tsx` | `packages/web/src/styles/shell.css`, `packages/web/src/styles/workspace.css`, `packages/web/src/styles/topics.css`, `packages/web/src/parts/Shell.tsx`, `packages/web/src/parts/Workspace.tsx`, `packages/web/src/parts/Allowance.tsx` |
| `packages/brand/src/ProviderLogo.tsx`, `packages/brand/src/provider-logo-shape.ts` | `packages/web/src/parts/ProviderLogo.tsx` |
| `packages/ui/src/features/account/AccountUsageDetails.tsx`, `packages/ui/src/features/account/account-usage-view.ts`, `packages/team-client/src/plan-limits.ts`, `src/renderer/src/styles/app-shell.css` | `packages/web/src/parts/Allowance.tsx`, `packages/web/src/live/allowance.ts`, `packages/web/src/styles/page.css` |
| `packages/ui/src/features/conversation/MessageRendering.tsx`, `packages/ui/src/features/conversation/styles/message-content.css`, `packages/ui/src/styles/primitives.css` | `packages/web/src/styles/page.css` (brain message bubbles) |
| `packages/ui/src/features/conversation/styles/agent-threads.css` | `packages/web/src/styles/shell.css`, `packages/web/src/styles/workspace.css`, `packages/web/src/styles/page.css` |
| `src/renderer/src/styles/app-shell.css`, `packages/ui/src/features/sidebar/SidebarAgentRow.tsx`, `sidebar-tabs.css`, `sidebar-filter.css`, `sidebar-threads.css` | `packages/web/src/views/TopicBrowser.tsx`, `packages/web/src/styles/topics.css` |
| `packages/ui/src/features/conversation/threads/ThreadTabs.tsx`, `styles/agent-threads.css`, `styles/composer.css` | `packages/web/src/views/ConversationView.tsx`, `packages/web/src/styles/topics.css` |
| `src/renderer/src/styles/app-shell.css` (sidebar top bar, search, agent rows and badges), `packages/ui/src/features/sidebar/sidebar-filter.css`, `sidebar-felt-badges.css`, `sidebar-working-badge.css` | `packages/web/src/styles/openbot/sidebar.css` |
| `packages/ui/src/features/sidebar/SidebarTopbar.tsx`, `SidebarAgentRow.tsx`, `SidebarAgentIndicator.tsx`, `SidebarFilterMenu.tsx` | `packages/web/src/views/TopicBrowser.tsx` (`TopicBrowser`, `TopicList`, `TopicFilterMenu`) |
| `packages/ui/src/features/conversation/styles/header-layout.css`, `header-controls.css`, `agent-threads.css` | `packages/web/src/styles/openbot/conversation-header.css` |
| `packages/ui/src/features/conversation/threads/ThreadHeader.tsx`, `ThreadTabs.tsx`, `ThreadMenu.tsx` | `packages/web/src/views/TopicBrowser.tsx` (`ThreadTabs`, `ThreadShape`) |
| `packages/ui/src/features/conversation/styles/composer.css`, `packages/ui/src/features/conversation/ComposerSendControl.tsx`, `packages/ui/src/features/conversation/createComposerRowsResize.ts` | `packages/web/src/styles/openbot/composer.css`, `packages/web/src/views/composer-rows.ts`, `packages/web/src/views/ConversationView.tsx`, `packages/web/src/views/TransferView.tsx`, `packages/web/src/views/VoiceCall.tsx` |
| `packages/ui/src/features/conversation/ComposerAttachmentRow.tsx`, `packages/ui/src/image-remove-button.tsx`, `packages/ui/src/features/conversation/styles/composer.css` (attachment chips), `packages/ui/src/styles/primitives.css` (removable images) | `packages/web/src/parts/Attachments.tsx`, `packages/web/src/styles/openbot/composer.css`, `packages/web/src/styles/openbot/primitives.css` |
| `packages/ui/src/complex.tsx` (dropdown menu), `packages/ui/src/menu-motion.tsx` | `packages/web/src/ui/Menu.tsx` |
| `packages/ui/src/features/conversation/styles/messages.css`, `file-preview.css` | `packages/web/src/styles/topics.css` |
| `packages/ui/src/features/workflows/workflows.css`, `packages/ui/src/features/workflows/workflow-nodes.css` | `packages/web/src/styles/page.css` (workbench canvas, nodes and connectors) |
| `packages/ui/src/features/conversation/styles/chat-action-card.css`, `packages/ui/src/features/conversation/styles/interaction-cards.css`, `packages/ui/src/features/conversation/styles/open-waits.css` | `packages/web/src/styles/page.css` (waiting cards and decision review) |
| `packages/ui/src/features/conversation/styles/question-prompt.css`, `packages/ui/src/features/conversation/styles/interaction-cards.css`, `packages/ui/src/styles/primitives.css` (questionnaire choices), `packages/ui/src/components/QuestionPromptBubble.tsx` | `packages/web/src/styles/openbot/question-prompt.css`, `packages/web/src/views/QuestionCard.tsx` |
| `packages/ui/src/features/sidebar/sidebar-tabs.css`, `packages/ui/src/features/workflows/workflow-nodes.css` (card ring, selection outline, arrival and press motion) | `packages/web/src/views/ProjectTabs.tsx`, `packages/web/src/views/CanvasWorkbench.tsx`, `packages/web/src/styles/page.css` (board tabs, toolbar and ticket cards) |
| `packages/ui/src/features/conversation/styles/timeline.css`, `packages/ui/src/styles/primitives.css` | `packages/web/src/styles/page.css`, `packages/web/src/styles/views.css`, `packages/web/src/styles/workspace.css`, `packages/web/src/parts/TicketPopup.tsx` (ticket detail, timeline and dialog motion) |
| `packages/ui/src/features/workflows/WorkflowCanvas.tsx`, `WorkflowCanvasHud.tsx`, `WorkflowLlmNode.tsx`, `workflow-node-parts.tsx`, `workflow-nodes.css`, `workflows.css` | `packages/web/src/views/FlowCanvas.tsx`, `packages/web/src/views/FlowsView.tsx`, `packages/web/src/live/flow-editor.ts`, `packages/web/src/styles/page.css` (camera, canvas HUD, node labels, cards and fields, typed ports, edges and menus) |
| `packages/ui/src/features/conversation/styles/interaction-cards.css`, `packages/ui/src/features/sidebar/sidebar-threads.css` | `packages/web/src/styles/page.css` (flow run history, proposal cards and inspector results) |
| `packages/ui/src/features/conversation/styles/task-list.css`, `packages/ui/src/features/conversation/TaskList.tsx` (`TaskMark`), `packages/ui/src/styles/primitives.css` | `packages/web/src/views/TodosView.tsx`, `packages/web/src/styles/todos.css`, `packages/web/src/styles/utility-pages.css` (to-do rows, marks, navigation and dialog surfaces) |
| `packages/ui/src/features/sidebar/sidebar-threads.css`, `packages/ui/src/features/conversation/styles/interaction-cards.css`, `packages/ui/src/features/conversation/styles/voice.css` | `packages/web/src/styles/utility-pages.css` (history, memory, trigger rows and voice) |
| `packages/ui/src/features/settings/settings-modal.css`, `packages/ui/src/features/settings/hosted-servers.css`, `packages/ui/src/styles/primitives.css`, `packages/ui/src/features/window/page-rail.css` | `packages/web/src/styles/utility-pages.css` (remote access and phone navigation) |
| `packages/ui/src/features/settings/settings-modal.css`, `src/renderer/src/features/settings/settings-modal.css`, `src/renderer/src/features/window/window.css` (settings page), `packages/ui/src/features/window/page-header.css`, `src/renderer/src/styles/transitions.css` (accordion), `packages/ui/src/styles/settings-panel.css` (link groups), `packages/ui/src/features/settings/integration-layout.css`, `packages/ui/src/features/settings/hosted-servers.css`, `packages/ui/src/features/settings/logo-color-picker.css` | `packages/web/src/styles/openbot/settings.css`, `packages/web/src/styles/settings.css`, `packages/web/src/styles/page.css` (the 其他 page) |
| `packages/ui/src/features/settings/SettingsDialogShell.tsx`, `src/renderer/src/features/window/SettingsPageFrame.tsx`, `packages/ui/src/features/window/PageHeader.tsx`, `packages/ui/src/settings.tsx`, `packages/ui/src/item.tsx`, `packages/ui/src/switch.tsx` (`SwitchField`), `packages/ui/src/features/settings/LogoColorPicker.tsx` | `packages/web/src/ui/Settings.tsx`, `packages/web/src/views/SettingsView.tsx`, `packages/web/src/views/settings`, `packages/web/src/views/MoreView.tsx` |

## Lucide

Some icon paths in `packages/web/src/parts/icons.tsx`, including the question and sort icons in the topic list, come from [Lucide](https://lucide.dev), the icon set OpenBot uses.
Lucide is licensed under the ISC License.

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).
All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS.
IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## Mermaid

Super Agent loads [Mermaid](https://github.com/mermaid-js/mermaid) to draw fenced Markdown diagrams.

```text
The MIT License (MIT)

Copyright (c) 2014 - 2022 Knut Sveidqvist

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

```
