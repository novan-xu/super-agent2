# Super Agent design

The product is named Super Agent; `super-agent2` is the repository name and remains in technical identifiers.

## Purpose

The owner states a need to the brain from anywhere.
The system carries it to finished work without the owner sitting at a computer.

## Principles

1. The brain can do anything the owner can.
   The hub is the brain's hands, not a gate.
2. Every constraint on LLM behaviour lives in code.
   `AGENTS.md` holds guidance only, and nothing in it is relied on.
3. The code constraints are the closed list in [Code constraints](#code-constraints).
   The owner explicitly required the ticket lock and the one-sentence-per-line rule for documents.
   Further additions require the same failure to have happened twice.
4. The repository holds code only.
   No comments, with no exceptions.
5. No issue reviewer, no repairer, and no LLM anywhere in verification.

## Documents

Write document prose one sentence per line without wrapping sentences, so edits to different sentences do not touch the same line and conflict at merge.

## Parts

| Part | Where | What it does |
| --- | --- | --- |
| Brain | LLM containers on the NAS | Talks with the owner, clarifies the need, files issues and opens task tickets, arranges work, evaluates failures, and operates through the hub |
| Hub | A container on the NAS, always on, with no way into the NAS host | Holds the credentials, runs commands for the brain in its own container, keeps ticket state, enforces the code constraints, serves the front door |
| Runner | One process on each work machine (PC, Mac mini, others later) | Starts workers for the tickets the owner starts and runs repository checks requested by the hub |
| Worker | On a runner | One LLM session per ticket, in full-access mode: in its own git worktree for a code ticket, in a scratch folder (with a checkout when requested) for a task ticket |
| CI | The existing Woodpecker server on the NAS, with agents on the Mac mini and the PC | Runs the verification rules |

### Front door

With Access audiences configured, the front door is Cloudflare Access on the existing host name, with separate path applications for service integrations and no Bypass rule anywhere.
The host's own application admits only the owner, signed in with Google.
A second application for the path `runner` admits only service tokens the hub made for machines, through one Service Auth policy, so a machine's token never reaches the owner's pages and the owner's sign-in never reaches the runners' paths.
A third application for the path `inbox` admits only service tokens tagged for inbox sources, and the hub checks the source identity and its separate audience on that path.
The same application protects `/inbox/message` for text notices and `/inbox/mcp` for file sends and direct to-do creation from devices.
A fourth application for `/mcp` uses Cloudflare Managed OAuth and admits only the owner's email.
The hub requires that application's own signed Access assertion and the owner identity on `/mcp`, and the endpoint is disabled when its audience is unset.
Cloudflare handles OAuth discovery, client registration, authorization and token issuance.
An optional application for `/peer` admits only service tokens tagged for peer links.
The hub verifies the peer audience, service client ID and the separately issued peer token before accepting the link.
The hub verifies each application's own assertion where it belongs and answers nothing without one: the only exceptions are `/health` (status and version, for the NAS's own checks, and behind the owner's sign-in through the host name like everything else) and the brain's routes, which the brain reaches on the NAS's internal network with its own token.
A work machine is added from 设置, or by the same steps with the hub's command line in its container on the NAS: the hub makes its service token and runner token at once and shows, once, a one-line install command that carries them to the machine.
The new system took over the existing host name at its first deployment, and the first Super-agent was stopped then.

Without Access audiences, the hub binds only to loopback and treats requests as `owner@local.invalid` when their `Host` is the bound loopback address or `localhost` on the hub port, their optional `Origin` is one of those HTTP origins, and fetch metadata does not mark them cross-site.
The hub applies this check to HTTP and WebSocket requests before routing them, with public status and version at `/health`.
The brain and runner links still require their own tokens, and the brain token is refused on owner routes.
The inbox, OAuth MCP and Access runner install and release endpoints are disabled in loopback mode.
Access and loopback are mutually exclusive for the life of the hub, including when a tunnel forwards requests over a loopback socket.

## Local edition

`corepack pnpm local` starts a native hub and brain in one Node process and a supervised runner named `local` in a child process.
The installation keeps its own database, memory, brain workspace, runner sessions and credentials under `%LOCALAPPDATA%\super-agent2` on Windows or `~/.super-agent2` on other systems.
`SUPERAGENT2_HOME` overrides this location, and the launcher refuses to use a state folder inside `PROJECTS_DIR`.
The first start writes `local.env` and exits so the owner can set the projects folder.
Further settings use the hub, brain and runner's existing environment names, with port `18180` and the computer's time zone by default.
The launcher and child hold presence sockets so an exited process cannot leave a stale PID that prevents another start.
The launcher restarts the runner with bounded exponential backoff and closes the runner, brain and hub in order when it stops.
The runner uses its usual persisted sessions and reconnect protocol on restart.
The launcher uses Windows PowerShell for brain commands on Windows and a POSIX shell on macOS and Linux.
The same confirmation lock checks Windows cmdlets and native commands that remove files or erase storage.
For each GitHub account the launcher uses its configured token or the token fetched from the local `gh` sign-in for that account.
The local edition can use Cloudflare Access with the same audience and service authentication as the NAS edition.
See the [local installation checklist](local.md) for setup and configuration.

### Remote control

A loopback local edition can open an outbound WebSocket to the NAS peer endpoint.
It reconnects with bounded backoff and makes no change to the local listener or direct request admission.
The NAS serves the remote page at `/remote/<peer>/` only after verifying the owner's front-door assertion.
An authenticated link multiplexes requests and the page's WebSocket over HTTP/2 streams to the existing local loopback listener.
The NAS serves its own trusted web build under the remote prefix and accepts only owner API traffic and the page WebSocket from the peer.
The NAS treats peer responses as data and isolates HTML previews, so a peer cannot supply active content on the NAS owner's origin.
Peer enrollment, runner links and brain tools use separate routes and credentials.
The NAS brain has no tools for the local edition.

The NAS relays remote page traffic without retaining it.
It never writes relayed request or response bodies or WebSocket messages to SQLite, logs, files, attachments, notices or caches.
For the page relay it keeps only the peer identity and token hash, with connection status held in memory.
The relay forces no-store responses and sends neither browser credentials nor Access credentials to the local web handlers.
The remote page uses its own URL prefix for navigation, assets and live updates.
Its composer drafts stay in memory and push subscriptions remain available from each installation's direct page.

### Shared preferences and principles

The authenticated peer link has a separate exchange for owner-approved general memories and engineering proposals.
General memories stay in the source installation's durable outbox during an outage and arrive as suggestions with the source name.
The destination acknowledges an event only after recording its receipt with the suggestion, or after applying the existing refusal rules.
Confirming or editing a received memory does not publish it back to its source or to a different peer.
Existing memories and new memories without the owner's explicit sharing selection stay local.
An approved edit to a shared item offers a replacement and retracting it offers removal, each requiring confirmation by the destination owner.
A retraction withdraws any pending suggestion for that item.
Records for the exchange contain approved payloads and delivery IDs, while remote page traffic remains outside this storage.
A manual flow sync queues confirmed definitions and a request for the peer's opted-in definitions on this exchange.
The receiver commits each delivery receipt with its flow changes, and peers that have not advertised flow support continue exchanging other supported events.

One message an installation cannot handle never holds back the ones after it.
The receiver skips a message it cannot read, cannot apply or drops under its flow rules, saves the reason with the delivery receipt, writes it to its log and answers with a refusal.
A repeated delivery gets the same answer and is not applied again.
A temporary database error is not a refusal: the message stays queued and is sent again.
The sender removes a refused message and shows the reason on the flow's sync state or on the hand-off, and reports the other kinds in the System topic.
Reasons that hold a recognized credential are withheld.
Update requests leave before every other queued message, so an installation that has fallen behind can still receive the update that brings it up to date.
An installation that does not announce refusal support receives only the acknowledgement, and the receiver alone records the reason.

The local brain can draft a cross-project principle for owner approval in 记忆.
Approval sends the short proposal to the NAS, where it becomes a notice for the brain in the super-agent2 project.
The NAS brain discusses it with the owner and the standard changes through the usual issue flow.
The current [development standard](development-standard.md) remains the source of truth.

### Handing off filed issues

When the owner asks in the current message, the brain sends open issues of one repository to a paired installation with `hand_off_to_peer`, together with a short English note of the topic's context.
The hand-off names only the repository, the issues and the note; it carries no difficulty, platform, chain order or dependencies.
The tool refuses closed issues, numbers that are not issues of the named repository, started tickets and pending tickets that also cover other issues, and it reads each issue on GitHub before queueing anything.
The hand-off travels through the durable peer outbox, so it waits during an outage and is recorded once by the receiver.
A peer that has not announced hand-off support keeps receiving memories and updates while hand-offs stay queued for it.

The receiver checks that one of its GitHub accounts can read the repository.
If so, it opens a topic for that repository with a notice naming the source, the issues and the note, and its brain opens, arranges and schedules the tickets by its own rules; the cards wait for the receiving owner's start.
It refuses with the reason only when every account that has a token answered with a definite 404, 410, 451 or a 403 that is not a rate limit.
Any other failure, such as a network error or a rate limit, leaves the hand-off pending; the receiver logs it and reads the issue again every 30 seconds.
Either answer goes back through the outbox.
On acceptance the sender stops the pending tickets it recorded for those issues with the reason 已交给 followed by the peer's name and posts a notice in the sending topic; a ticket started in the meantime stays as it is.
On refusal the sender posts the reason in the sending topic and in the topics of the pending tickets, and those tickets stay pending.

Removing a peer, or pointing a local edition at another hub or none, ends the hand-offs still open with it.
The sender posts a notice in the same topics that the other installation may already have received the hand-off, and the issues can be handed off again.
A hand-off the removed peer sent and this installation had not yet taken is dropped.
The running hub notices a removal made with the command line within 30 seconds, and a new hand-off checks for it at once.

### Optional integrations

The hub derives integration availability from configuration and publishes it in the settings snapshot alongside the reported brain providers and worker programs.
The page uses this snapshot for navigation, settings, previews and allowance rows, and the hub uses the same configuration to enable optional services and brain tools.
The app gateway lists mailboxes, Teams and TickTick when it discovers the corresponding tools.
Inbox and OAuth MCP use separate Access audiences, and either can make the transfer history available even with device sending disabled.
Conversation and ticket attachments, including task results, can still be opened from their original messages.
The local brain checks provider sign-in at launch, and runners check it during program discovery and on refresh.
Older runner reports keep their reported offers until a runner reports sign-in status.
Woodpecker remains optional and uses the repository's runner verification rules when its credentials are absent.

## LLM providers

Every provider is used through its own command-line program.
Nothing of ours re-implements an agent or calls a model API directly.

| Role | Providers |
| --- | --- |
| Mail pre-filter | Codex only, using `gpt-6-luna` at low effort; it never follows the brain provider order or falls back to another provider. |
| Brain | Claude through Claude Code, GPT through Codex, and DeepSeek through `dsh`, in that starting order. The owner can reorder all three in 设置 → 模型. |
| Worker, code | GPT through Codex, Claude through Claude Code, and DeepSeek through `dsh`, in that starting order. The owner can reorder all three in the worker section above the brain order in 设置 → 模型. |
| Worker, task | Prose (translation, articles, emails) goes to Antigravity by default; any other task, a deployment included, to a code engine. Any writing that concerns code is code work and stays with the code workers. Antigravity never runs a code ticket. |

### When a provider is unavailable

The brain switches provider by itself when its program reports itself unavailable.
A worker does the same, decided by the hub.

- The brain skips a provider only while the reset time its program reported lies ahead, and the page reports exactly those providers as unavailable.
  An ordinary failure moves the turn to the next provider and leaves the failed one first in line for the next turn.
  The composer's default is therefore the model the next turn uses.
- When no provider is left for a turn and at least one reported a reset time, the message waits.
  The turn stays open, the topic says “预计 HH:MM 恢复后自动继续”, and the brain continues it at the earliest of those times.
  The owner can cancel it, resend it with another model, or send more words, which join it.
  When no reset time is known, the turn fails with each provider's reason.
- A waiting message holds no program slot and does not delay program updates.
  It survives a restart of the brain or the hub, and merging its topic ends it.

- When a worker's program reports itself unavailable (a used-up subscription, a rate limit, a failed login, an overloaded or failing service), the ticket continues on the first available provider in the owner's worker order, on the same machine when that machine has the program, with the model and effort the start-defaults table gives for that provider and the ticket's difficulty.
  A code ticket whose machine lacks the program moves to another machine that fits the platform, after the first has pushed the branch; a task ticket never moves.
  Where the machine lacks the next program, the next provider after that is taken.
  This is not a failure: no guided round is counted, the brain is not asked to guide and the ticket does not stop.
  A crash or an error is still a failure.
- When Antigravity reports that it got no conversation id and has shown nothing of the turn, the runner starts it again after 2, 4 and 8 seconds, and after that it is unavailable as overloaded.
  What Antigravity prints as it exits is classified like the error of a turn, except that a crash is a failure.
  It counts as signed out only when the text says so or gives the service's authentication or refusal code, never for a word such as "login" alone.
- A Codex response stream that drops, or a connection that fails without a client error, is an overload.
  A used-up Codex allowance is held until the used-up quota resets, the later one when both are used up, and for the short hold when Codex names no used-up quota.
- The new program cannot resume the other program's session.
  It gets the task again, a plain account that an earlier worker on another program worked in the folder and stopped because its provider became unavailable, and the state it finds: the branch, its commits, uncommitted changes, the pull requests handed in or merged, the issues closed, the messages and attachments the earlier worker was given, and the end of its output.
  Messages it had not read are given to the new worker.
- The hub remembers the provider as unavailable until the time the program gave, or for a short hold when it gave none, or until a later attempt on it succeeds or a newer allowance reading shows it available.
  Tickets started meanwhile default to another provider.
  A mark is made only by a program really answering that it is unavailable, never by a reading: an unreadable allowance mostly means nobody could ask, so it stays "not used up".
  A provider that is marked is not tried again until its mark clears, which is what keeps two failing providers from handing a ticket back and forth.
- A manually selected provider on an unpinned ticket is switched away from too, and the ticket's timeline says so, with the reason.
- A ticket with a provider pin waits for its selected provider to recover.
- Claude Code and Codex both unavailable falls to `dsh`.
  When `dsh` is unavailable too, the ticket waits and tries again by itself when the earliest time passes or a reading shows one back; the brain is told once that it waits.
  Antigravity quota and rate limits apply to the model selected for that run, so prose continues on the next offered model in the Antigravity row.
  Model switches use a new session with the earlier worker's output and the same task folder.
  A model mark clears when its hold expires or a later run on that model succeeds.
  When all models in the row are marked, or when a provider-wide problem such as a failed login marks Antigravity itself, prose falls to the code providers in the owner's order.
  The timeline names the previous model and the reason for the switch, including when the owner chose that model.

## Machine conversations

The hub binds one permanent conversation to each desktop runner registration except the local installation's built-in runner.
The local installation keeps any existing conversation and history for that runner but omits it from the sidebar.
It excludes those conversations from the topic router, aggregate streams, brain board, automatic archival and tidy jobs.
Revocation hides the row, and registering the same name again creates an independent conversation.
The hub sends messages over the authenticated runner connection without opening a ticket or starting a brain turn.
Only that runner can report events for the active turn or fetch its attachments.
Offline sends are refused, and a lost connection interrupts the active turn without replaying commands on reconnect.
The hub records why it interrupted such a turn as a fixed reason code, and the page shows that reason from the Chinese catalog.

The runner uses its own state directory under `machine-chat/<conversation>` and resumes the saved provider session on each turn.
A resident turn shares the heavy job limit and process priority with other work and consumes no ticket slot.
The runner passes owner attachments as files, streams text and tools, and steers the running program when supported.
Other input waits for the next turn.
The worker order in Settings determines the first available engine, with Antigravity last.
An idle conversation can pin an engine or return to automatic selection.
A changed engine or a lost session starts fresh with a short summary from the topic history.

The instructions include confirmed memory, the connected machines and their systems, a Simplified Chinese reply preference and a prohibition on repository changes.
The worker can administer the machine with normal worker access.
It must decline repository edits and write a short hand-off file instead.
The hub posts the request and owner attachments to a new brain topic in the named project or to a code topic awaiting project selection.
The worker has no brain tools or ticket write authority.
The repository rule is an instruction to the full-access program, not a filesystem sandbox.

## The brain's topics

- The owner talks to the brain in one continuous stream.
  The hub records owner messages on arrival and appends answers as they arrive from parallel topics.
  The sidebar shows the model selected most recently among active turns and the next turn's model when the brain is idle.
  A routed message appears in the stream once its topic is known.
  A topic view shows the messages and work for that topic alone.
- The composer shows the topic's model and reasoning effort beside Send.
  The owner can open the pill to change the effort, select a model, or reset to 默认.
  The slider has one stop per visible effort and is hidden when the program reports none.
  Reasoning levels are specific to the provider and to the owner's account, and no program reports which levels the owner's app shows.
  The hub therefore keeps a set of hidden levels per provider, and the owner changes it in 设置 → 模型.
  GPT hides `max` and `persistent` at first; Claude and DeepSeek hide nothing, and a level a program newly reports appears on its own.
  Hiding is a display rule: a level already saved for a topic, a default or an engine-table row stays valid and shows as the current value until the owner changes it.
  The composer, the brain defaults, the engine tables, the start card and the ticket reassign form all apply it.
  Levels carry the vendor's names: `xhigh` reads Extra High for GPT and Extra for Claude.
  Models share one order: Claude by family (Fable, Opus, Sonnet, Haiku) and then newest version first, with an unknown family last; GPT and DeepSeek keep the program's own order.
  A configured default the program does not report sits in its sorted place and offers the levels of the nearest reported model of its family.
  The choice stays with the draft until the message is sent to its destination, including when the hub routes the message.
  It then applies to that topic's next turns, including after a restart.
  An input with a different selection waits for a new turn.
  A change within a provider resumes its session, and a switch to a different selected provider starts from the topic seed.
  A provider that cannot answer falls back in the configured order for that turn with a notice in the topic.
  Each text reply records the model reported by the program or, if absent, the requested model.
- New topics start on 默认, which uses the brain's provider order and each provider's default model and effort.
  The environment supplies the initial defaults and the owner can change them in 设置 → 模型.
  The brain refreshes Claude Code and Codex choices from the programs at startup, hourly and after each program update check.
  It keeps the last successful list when a probe fails.
  The dsh list comes from configuration, as it does for workers.
- Each topic has its own long-lived program session.
  It answers one turn at a time, independently of other topics.
  Topics share the hub's confirmed memory, tickets, decisions and attachments.
- A project is either one GitHub repository, identified by `owner/name`, or one local folder, identified by `local:<slug>` (see [Local folder projects](#local-folder-projects)).
  Each topic belongs to one project or to 日常.
  A new topic from 代码 may temporarily have no repository while it waits for the owner to name one.
  It stays in 代码 while it waits.
  A topic can host non-code work for any project, including tasks without a project.
  Confirmed memory, tickets and the topic board are shared across projects.
- A new ticket stays in its filing topic, following any completed topic merge to its destination.
  Filing code work in a daily topic moves the topic into that repository when all linked code tickets belong to it and the topic passes the claim checks.
  Non-code work never claims a topic or blocks reassignment, including when the task needs a checkout.
  Otherwise the topic keeps its repository or stays in 日常.
  The brain may assign a repository to a daily or pending topic, including another topic at the owner's request; System, merged topics, pending merges and conflicting code tickets are refused.
  A repository topic without code tickets can move to 日常.
  Each move updates the page live.
- Every worker task has a card in 工单 and a detail view with its worker log.
  The board groups work by its checkout repository or related project and puts unassociated work under 日常.
  Results return to the filing topic.
- The owner sees each topic's work as it happens.
  The owner can send more input while a topic is answering and can interrupt that topic.
  Codex and Claude Code take both natively.
  `dsh` uses the control plugin shipped with the brain.
- A topic opened from an owner message starts with the message's first line or attachment name.
  The hub asks the brain for a short title in the owner's language when it prepares a turn with an automatic title.
  A proposed title takes effect when that turn completes.
  Failed and interrupted turns leave the title available for the next turn to name.
  The brain may update its own title when the subject clearly changes.
  The owner's rename takes precedence, including over a proposal already made in the running turn.
- The owner can rename, merge and archive topics.
  A merge combines the histories and ticket ownership in the chosen destination after the affected turns finish.
  Old topic links resolve to that destination, and its next turn gets the combined history through the seed.
  The destination keeps its repository when the owner combines topics across projects.
  The System topic can receive a merge and keeps its own address.
  The destination's topic actions can undo a recorded merge and restore the source's original history and ticket ownership.
  Messages and work that arrived later stay in the destination.
  This applies to new merges made by the owner or the brain.
- The brain can queue a batch of idle topics for one destination with `merge_topics` during an owner turn or an approved scheduled run.
  Each source must be in the destination's repository or in the same daily scope.
  The tool reports a reason for each skipped topic.
- A topic automatically archives after two hours without a new owner message, brain answer or ticket notice, once it has no running or queued turn.
  The hub checks idle topics every minute or at the configured age if shorter.
  Set `HUB_TOPIC_ARCHIVE_MS` to change the age.
  The hub also reviews similar idle topics daily at 05:00 America/New_York without creating an owner schedule.
  Set `HUB_TOPIC_TIDY_TIME` to an `HH:MM` local time or `HUB_TOPIC_TIDY_ENABLED=false` to disable this review.
  A merge the review makes is reported in System with both topic titles, each linking to its topic.
  System is exempt.
  An open ticket can stay linked to an archived topic.
  The hub persists any missing finished-turn summaries before archiving, including when a program session is still open.
- Archived topics stay in the stream and searchable history.
  Routing can match topics archived within the past 24 hours that have an owner message or a linked ticket.
  A routed or direct message, quoted reply, move, handover or ticket notice to an archived topic makes it active again.
- Each existing conversation becomes a topic, keeping its history and saved program session IDs.
  It takes a repository if every ticket linked to it belongs to that repository.
  Existing ticket links are preserved, so a topic with tickets from different repositories or with a repository-free ticket stays in 日常.

### Routing

- A message sent in a topic view goes straight to that topic.
  A quoted reply goes to the quoted message's topic and gives the session the quoted message.
  The topic view offers quotes from its own messages, and the main stream can quote across topics.
  Answers to a question card stay in the card's topic.
  The owner can dismiss an open question from the topic or the board with one click.
  The prompts and dismissal remain in history without notifying the brain or starting a turn.
  None of these is routed.
- In the main stream the hub suggests a destination while the owner writes.
  Sending to the displayed or selected destination counts as owner placement.
  When the send has no destination, the hub routes it with rules and a score without a large-model call (#143, see [routing-evaluation.md](routing-evaluation.md)).
  The candidates are the active and recently archived topics in the composer's scope, except System, merged topics and topics with a merge pending, most recently active first.
  In this order:

  | Step | Rule |
  | --- | --- |
  | a | Open question: the most recently active candidate is waiting for the owner (an unanswered question card, or its last assistant reply has `?` or `？` in its last line within the last 40 characters) and was active at most 30 minutes ago. Join it. |
  | e | Reference: the message names a ticket (a dated code such as `AA-2026-11-19` anywhere, or `ticket aa` or `工单 aa` for a code that a ticket has), an issue or a pull request (`#n`, `issue n`, `PR n`) that belongs to exactly one candidate. The hub looks up the ticket's topic first, directly by code or through its issues and pull requests. A reference the database does not know matches the candidates whose messages or replies contain it. Join that topic. |
  | b | Short reply: at most 12 characters, no attachment, and the most recently active candidate was active at most 30 minutes ago. Join it. |
  | c | Score: the best similarity between the message and a topic's texts (its first owner message, its last five owner messages and its last three replies clipped to 320 characters), minus `decay × log2(1 + idle / 10 min)`. Join the best topic if it reaches the threshold and leads the runner-up by the margin. |
  | d | Otherwise open a new topic titled with the message's first line, marked as possibly belonging to the best-scoring candidate when there is one. |

- At three or more active topics in a repository, automatic routing can only join active topics.
  If the normal destination would add a topic, the router uses the best available active score for that repository and breaks ties by latest activity.
  A titled brain handover at the cap uses bigram scores and chooses another active topic in the repository.
  The owner can still choose a destination or open a new topic.
- Routing uses the original message text as specified above.
  Topic renames do not affect the score.

- Two configurations exist, with their constants together in `packages/routing`.
  The primary one uses all five steps with `bge-small-zh-v1.5` (fp32, CLS pooling, normalised, compared by dot product) as the scorer, with threshold 0.430, margin 0.050 and decay 0.048.
  The other uses steps b, c and d with character bigrams: threshold 0.055, margin 0.091, decay 0.18.
  `HUB_ROUTING_PRIMARY` (`model` by default, or `bigram`) picks the primary one; the other runs beside it as a shadow whenever it can.
- The hub loads the model in the background after it starts, from the files baked into its image (`HUB_ROUTING_MODELS`, see [deploy.md](deploy.md)), and never downloads it.
  It keeps a vector of every topic text a candidate could be scored on and refreshes them in the background when entries are written, so routing a message embeds only that message.
  While the model is loading or missing, if it failed to load, or if it fails to embed a message, the bigram configuration decides at once and the reason is recorded.
- The model computes one text at a time.
  A send's texts go first, then previews', then the background refresh's; a computation that has started is never interrupted.
  A send waits at most 2 s for the model's decision; after that the bigram configuration decides, the decision records `model busy`, and the texts the send started are still computed and stored.
  A preview whose request has gone is cancelled, and a text it alone waits for is never computed.
- Every routing decision is stored in `routing_decisions` without the message's text: the owner's entry, scope, number of candidates, configuration, any fallback reason, rule, joined topic, the topic the entry was placed in, the best topic with the best and runner-up scores, and the shadow configuration's rule, topic and scores.
  Moving the entry later with 移到… records the destination and time beside the decision, so the owner's corrections become labels for the next evaluation.
  Brain handovers record their own destination and time.
  Separate flags record when the repository cap chose the destination for routing or for a brain handover.
  A later owner move flags that the owner corrected the handover and preserves both destinations.
  The hub also logs one line for each initial decision.
- In 日常 a new topic has no repository; in a repository composer it takes that repository.
  In all of 代码, an unambiguous name or `owner/name` limits matches to that repository's topics, except when the message cites a ticket or issue.
  Known names come from active and recently archived candidates, open tickets including their related projects, and the repository catalog's pinned or discovered repositories.
  A new topic in 代码 uses that repository when named, or waits for the brain to establish the repository with the owner.
- The owner can move a message to another topic with 移到… and use a possible match in one tap.
  A message the hub routed carries a line naming the rule and whether it joined or opened a topic.
  A new topic also gets its possible match's ID, title and up to 320 characters of the match's summary when there is a candidate.
- The brain can hand a routed message over to an existing topic or open one with a title in the owner's language.
  It does so only when the destination is clear and answers in the current topic when unsure.
  The brain can also hand over the latest owner-placed message when it clearly belongs to an existing topic in a different repository or local project.
  A question about a specific ticket goes to that ticket's topic.
  An ambiguous reference or a passing mention stays in the source topic.
  Other owner-placed messages require an explicit owner request to move.
  A handover of a direct message records its original topic as an owner placement with no router configuration or rule.
  A cross-project brain handover leaves a linked notice in the source topic and its repository stream, visible only there.
  The hub allows each message one brain handover and omits the routing note after it.
- The hub keeps an input in `pending_topic_inputs` while it routes it.
  If the hub restarts before routing completes, the input is routed at startup with the bigram configuration and the decision records that it was recovered.
- The page gives each send an id, which becomes the owner entry's id and the pending input's id.
  A send repeated with the same id and the same text, attachments, quote and named topic gets the entry already placed, or waits for the one still being routed; the same id with other content is refused with 409.
  The page keeps the id with the draft until the send succeeds, and makes a new one when the draft's content or the owner's destination differs.
  A send that gets no answer within 20 s stops, the page says the message may still arrive, and the draft stays for a retry with the same id.
- A move or handover changes where the original message belongs and queues it at the destination.
  Pending work on that message is removed from the source.
  If the source is answering it, that turn is interrupted before the destination handles it.
  The hub archives the source after the move or interrupted turn if it has no owner messages, running turns, queued input or open tickets.
  Earlier replies stay in their source topic and completed work is kept.

### Session lifecycle

- After `BRAIN_IDLE_MS` (two hours by default), the brain closes the idle program with its topic summary saved in the hub.
  It keeps the session ID.
  When a topic needs a slot sooner, the least recently used idle topic closes the same way.
  If all slots are busy, waiting topics keep their inputs until a slot frees.
- The next input resumes the saved session after a close or a restart of the brain, hub or NAS.
  When a program reports the session lost, the topic starts a replacement with the seed.
  A provider taking over resumes its own saved session for that topic with what changed there, or starts a new session with the seed.
  The program still compacts its own context as it grows.
- When a brain restart cuts off a turn, the hub interrupts it and sends one notice that has the brain check what already took effect and finish the rest.
  If the interrupted turn took the owner's own message, the turn that resumes it has the same owner authorization.
  Each input is resumed at most once.
  When a second restart cuts off a resume that also took newer inputs, only those newer inputs are resumed.
  A resume that a restart cuts off while it waits for a provider to recover is the exception: it is resumed again in full, with the same authorization.

The brain checks npm `latest` for Codex, Claude Code and dsh at startup and every six hours.
The check and the install run in the background while topics start and answer turns.
Each newer version is installed into its own folder on a persistent volume, and renaming one link activates it, so no turn waits for an update.
A program that is already running keeps the folder it started from, and the next turn starts the new version.
A failure leaves the previous program in place and is retried at the next check.
The brain removes the folders that no link uses only when it starts, before any program runs.
The image pins remain the minimum versions, including dsh's prerelease when npm latest is older.
Topics resume their saved sessions through the hub.
The brain container logs updates and failures.

### Session seed

The seed is an index.
The brain reads details through tools.
Completeness comes first, especially for the topic's own history.
The input and its attachments accompany the seed.
The brain publishes the input capacity of each provider and model with its provider status on connection and whenever the program reports a different window.
Until the first report it uses `BRAIN_GPT_INPUT_CAPACITY`, `BRAIN_CLAUDE_INPUT_CAPACITY` or `BRAIN_DEEPSEEK_INPUT_CAPACITY`, initially 128,000, 200,000 or 128,000 tokens respectively.
The hub uses the active turn’s model, including after a switch.
Between turns it follows the topic’s available model choice or the first available provider’s default.
Both sides estimate four ASCII characters per GPT token and three per Claude or DeepSeek token.
The seed also accounts for the extra bytes in non-ASCII text when checking the provider's hard input capacity.

A complete seed goes to a new session, and to the session that replaces one the program reports as lost.
A saved session that is resumed gets only what changed since it was last known to have seen the topic, whether it was closed for idleness, for its slot or by a restart, or another provider answered in between.
The hub counts a turn as seen by a session once a turn that carried it was applied there.
A session with no applied turn gets the complete seed again.
What changed is the turns the session has not seen, the topic's notices outside a turn, the owner's memory changes, the ticket lines that are new or different, including tickets that closed, and the board entries that changed.
The same limits apply as for the seed: beyond 50 unseen turns the older ones are summarized.
The brain sends the changes with the resume, and when the program reports the session lost it retries the same turn with the complete seed.
A session the provider has compacted is trusted, and older detail is read through tools.

The seed holds these parts, in this order.

1. **Quoted message.**
   Include it in full on any quoted turn, including one in a session that is already open.
   If it exceeds the reserved inline quote budget or the provider's input capacity, give its reference and read it in parts with `read_quote`.
   The same rule applies to input steered into a running turn.
2. **This topic's history.**
   Include the whole history when it has at most 50 turns.
   Otherwise include the full summary and the last 50 turns.
   For long messages and tool inputs or results, keep both ends and point to `read_topic_history` for the rest.
   Keep the summary and newest complete turns when the provider's hard input capacity requires omissions; omit older turns first.
3. **Confirmed memory.**
   Include the owner's confirmed text.
4. **Open tickets.**
   Give one line per ticket, with this topic's tickets first.
5. **Topic board.**
   Give titles and current statuses of active topics and of topics archived or merged in the last 7 days.
   State how many older archived and merged topics were left off and that `read_topic_board` reads them.

Confirmed memory, open tickets and this part of the topic board are given in full by default, without per-part budgets.
When anything is omitted, state how many items were left out and name the hub tool that reads them.
The hub keeps the complete records.

### Reading tools

One page uses 10% of the estimated character window.
Inline quotes share one page, and `read_quote` returns one page at a time.
The default and largest `length` for `read_topic_history`, `read_topic_board` and `read_seed_material` follow that page size at call time.
For `read_ticket_file` the same number counts UTF-8 bytes, with the next offset on a character boundary.
Each history text field and the last worker text in a silence notice get 5% of the window.
Report pages and failing step logs get 12.5% to preserve at least 40,000 characters even at three characters per token in a 128,000-token window.
Follow the offset in a long `read_ticket` or `read_command` result to continue reading.

### Topic board

- The hub keeps each topic's title and a one-line current status.
  It updates the status at the end of each turn and reflects renames, merges and archives on the board.
- At the start of a turn, the topic gets the board entries changed since its last input.
  The topic's own entry carries no status there, because its session has the turns the status comes from.
  A new session gets a board snapshot in its seed.
  A topic can read more of the board at any time, including every older archived and merged topic.
- An empty shell is an archived topic with no owner message, brain reply or question, task result, notice from an outside source or ticket, such as the one a [handover](#routing) leaves behind.
  Shells are kept off the board snapshot and `read_topic_board`.
  A merged topic keeps its place on the board, and so do the System topics.
- Every topic can read another topic's recent messages or summary and search across topic history through hub tools.
  The search scans the history on a worker thread with its own read-only connection, so the hub keeps serving other requests meanwhile.
  If the owner asks to combine work from two topics, either session can read what it needs.

### Ticket changes

- Each ticket belongs to the topic that filed it.
  A new chain inherits its head ticket's topic, and a repair inherits the repaired ticket's topic.
  A ticket's topic is the destination for its [notices](#notices).
- A topic gets a ticket's lock on its first successful change to that ticket in a turn.
  The hub refuses changes from another topic while the lock is held and names the holder.
  Reads can continue.
- A topic reads an existing ticket before changing it.
  The hub ties the write to the topic turn and refuses it when the ticket has changed since that topic's last read or successful write.
  The topic reads it again before retrying.
  The hub checks the lock and the ticket version together with the write.
  An adoption plan or flow approval that the brain decides is such a write, while the owner's own decision on the page is not held by the lock.
  A change that touches several tickets checks and takes the locks for all of them together.
- The hub releases the locks when the turn ends, including on failure or interruption.
  When a turn is lost, the hub ends it and revokes its ability to write before releasing its locks.
  A lock has no time-based expiry.

## The brain's reach

The hub gives the brain one general capability: run a shell command in the hub's own container and return its output.
Commands run with the owner's credentials: both GitHub accounts with administrator rights, Woodpecker and Cloudflare.

The reach ends at the hub's container.
Administrator rights inside it are intended; rights over the NAS host and over the work machines are not the brain's.
No command of the brain's runs on the NAS host or on a runner: the hub's container holds no key to sign in to the NAS and no Docker socket, and a runner runs nothing but the workers of tickets the owner started.
Anything done on a machine, a deployment included, is a task ticket for a worker there.

Shortcuts for frequent operations (file an issue, open a task ticket, arrange chains, merge) are built on that same path.
They are conveniences and never the boundary: anything without a shortcut is still possible through a command.

Every active topic turn lists the owner tools, whoever started it, because a program reads the list once and an owner message can join a running turn.
The hub checks authorization at each call, so a turn without the owner's own message is refused.
Mail review turns keep their own short list.

Two things follow:

- The hub container is not hardened in ways that block operations inside it.
  It has a writable file system and passwordless `sudo`.
  Its mounts are its own volumes, the instance's project folders, and nothing else of the host.
- GitHub carries no rule the owner's token cannot bypass.
  Merging with checks skipped is an ordinary operation.

When the owner asks in the current message, the brain can set a provider's default model and effort, send a message with a chosen model and effort, or switch a machine chat's program.
The new default applies from the next turn and leaves the running turn and explicit topic choices alone.
A choice sent with a message stays on its topic until changed or cleared, just as on the page.
The brain can look up machine chat IDs and available programs without sending commands to those machines.

## Ticket codes

Code and task tickets share the same daily sequence of two lowercase letters, starting at `aa` and ending at `zz`.
The hub determines the creation day in `HUB_TICKET_TIME_ZONE`, which defaults to `America/New_York`.
It saves the unique pair of creation day and code in the transaction that creates the ticket and refuses new tickets when all 676 codes for that day are used.
The migration assigns codes by local creation day, then by creation time and internal key, while preserving existing ticket relationships and branches.
The page displays the letters alone as the ticket identifier.
Brain tools accept a bare code for the newest match or a dated reference such as `aa-2026-11-19` for one exact ticket.
In an arrangement, a chain name in the same call takes precedence over a matching code.
Hub reports and worker briefs name tickets with dated references so they remain clear after midnight.
New code branches use `sa2/aa-2026-11-19-<suffix>`.
The database, page routes, runner messages and folder paths use the stable internal key to keep existing links, worktrees and running workers connected.

## Ticket flow

1. **Topic.**
   The brain examines the exchange in its topic before filing anything.
   When the goal or the scope is unclear, it talks with the owner first, one short question at a time.
   Details of implementation are decided, not asked, and recorded as decisions (see [Choices made on the owner's behalf](#choices-made-on-the-owners-behalf)).
2. **Issues.**
   The brain files one GitHub issue per piece of work.
   An issue is the single hand-off: the worker knows only its issues and the repository.
   It is a fairly complete plan (background, goal, a suggested approach, what is in and out of scope, open points each with a recommended option, and what done means), written in advising language; firm wording is kept for what the owner explicitly required, marked as such.
3. **Arrangement.**
   As it files them, the brain arranges the issues into chains and chooses each chain's start defaults.
   Ordinary code chains become lanes of a repository [batch](#batches).
4. **Start.**
   The owner presses 开始 on a chain's card to start the batch and its arranged dependencies.
   One start starts the whole arrangement.
   A confirmed schedule authorizes the hub to start the work opened by each of its runs.
5. **Work.**
   The runner creates a git worktree on a new branch and starts a worker in full-access mode.
   Every `git` and `gh` command the runner runs has a time limit: 60 minutes for a clone, 15 for another network git command, 10 for a local one and 5 for `gh`; an HTTP transfer that stays below one byte a second for two minutes ends sooner.
   A command that reaches its limit is killed and fails the preparation with a reason that names it.
   Stopping a ticket or starting a newer attempt kills its network commands at once, gives a local git command 30 seconds, and takes the ticket out of the queue for its repository.
   A local project's check before a run has a limit of 30 minutes and is stopped with the ticket.
   A worker process that survives two kills is logged with its PID, kept for the next cleanup and no longer waited for.
   A `work.json` the runner cannot read is logged, the hub marks the attempt lost, and a later removal still deletes the ticket's folder and releases its local run lock.
   Before starting or resuming a code worker, the runner checks the issue state on GitHub and marks any issue already closed as requiring no work.
   A lane worker integrates the latest batch head, resolves conflicts and runs the quick check before handing back its pushed commit.
   The hub fast-forwards the integration branch and releases dependent lanes.
   The following pull request steps describe the existing direct path for chains outside batches.
   On that path the worker works through the chain's issues in order, runs the tests itself, and resolves conflicts with the default branch itself.
   By default it opens one pull request closing all open issues in the chain; it may split the chain for a concrete reason and states that reason in the hand-in summary.
   It hands in each pull request and waits; each must close at least one of the chain's open issues.
6. **Verification.**
   Rules only, for each pull request as it is handed in; see below.
7. **Merge.**
   Automatic when the rules pass.
   A conflict at merge time goes back to the worker, every time it is found.
   It is never a failure and never counts as a guided round; the ticket says how many times it went back, and the brain is told from the third time in a row.
   The hub closes the issues the pull request closes, as GitHub lists them.
8. **Continue.**
   When issues of the chain are still open, the hub resumes the same worker, in the same session and the same folder, on a new branch from the updated default branch, and tells it what merged and what remains.
   The brain is not part of this.
9. **Report.**
   The ticket is merged when every issue of its chain is settled and at least one of its pull requests merged.
   An issue is settled when a merged pull request of the chain closed it or GitHub shows it as closed for any other reason.
   The hub independently checks GitHub after a merge and when the runner reports that nothing is left to hand in.
   It reports to its topic once, with the pull requests merged, the final merge commit, whether the change needs deploying, and every decision recorded on the owner's behalf.
   The report names issues closed outside its pull requests and includes their GitHub state reasons and any closing comments found in the issue timeline.
   A chain whose issues are all closed without any merged pull request is stopped and reported to its topic.
10. **Failure.**
    At any step, the hub hands the failing output to the ticket's topic.
    The brain writes guidance that covers every failure in it, and the worker fixes them together.
    What is already merged stays merged.
    When a worker's program becomes unavailable, the hub routes the ticket by its provider settings and leaves the failure count unchanged (see [When a provider is unavailable](#when-a-provider-is-unavailable)).

11. **Stuck.**
    After three guided rounds without passing, the ticket stops and waits for the owner on a card in 等你, who resumes it (a fresh count, with words for the brain) or gives it up.
    Giving up takes one press and destroys nothing: the ticket ends, and in the same step the hub opens a repair ticket (see [Repair tickets](#repair-tickets)).
    Nothing starts without the owner.

There are two kinds of ticket.
Everything above is a code ticket.
Everything else a worker does is a task ticket with instructions, material and attachments.
Use `open_task_ticket` with `project` to associate work with its repository in 代码 while the worker runs in scratch.
Use `repository` when the task needs a checkout, with an optional `commit` to select its revision.
The worker hands back an outcome (done or failed), a report and any text and files.
Done, the result is delivered to the owner in the ticket's topic and the main stream, and the ticket is done (`delivered`).
A failed task goes through the failure loop.
Nothing is verified.
A task ticket can be arranged after a code chain and take that chain's final merge commit as its commit, filled in when it begins.

### Starting and delivering tasks

The brain uses `open_task_ticket` for writing and operations.
Work on a repository or a local folder waits for the owner's 开始.
Use `project` even for changes to secrets, service parameters and configuration outside the repository.
Changes to tracked files follow the code issue path.
In a local project each workstream has its own row and runs one task at a time, independently of other workstreams.
A batch owns its deployment when configured, and the brain skips a separate deployment in that case.
An independent deployment such as a peer update requires its own start.

Daily work without a project starts on agreement in the current topic, including repository and local project topics.
The task's project determines its start rule and board grouping independently of the topic.
Messages, questions and results stay in the requesting topic.
Examples include writing, research, Agent_wring ingestion and routine machine or phone operations.
The hub requires an owner message in the active turn for immediate work and deduplicates identical requests in that turn.
The worker waits for a compatible machine and provider, honoring explicit owner pins.
Confirmed schedules and flow steps already have permission to start.

All work appears on the board and in ticket history when it ends.
The board shows pending work, active work and recent completions.
Worker questions appear in 等你 and the topic.
A card answer goes directly to the waiting attempt and the brain uses `answer_worker` to forward a free-form topic answer with its original attachments.
A worker question closes when the owner answers or dismisses it or when the attempt ends.
Dismissing it tells the waiting worker to use its best judgment and record its choice as a decision.

The hub delivers text and files in the topic and creates one titled entry in 传输 for a result.
Agent_wring workers save in Agent_wring by default and report the saved item and summary in the conversation.
When a writing task asks to skip saving, the worker delivers self-contained HTML files with embedded images.
A completed article requires at least one saved product ID or one output file and may include both.
The hub delivers the files alongside any saved pages and keeps files from a failed writing task available in the topic and 传输.
Agent_wring article writing uses the Antigravity model order and code fallback, and standalone ingestion, polling and saving without writing use code engines.
The hub fetches each saved page itself while the ticket shows 正在取文件.
While Agent_wring answers 502, 503 or 504 or cannot be reached, the hub retries only that fetch, first after 5 seconds and at most 5 minutes apart, until the ticket ends.

### Scheduled work

A schedule is a flow whose one agent step the brain runs: a cron, one-time or service trigger, that step with the instruction as its prompt and the work machine as its machine, and topic outputs or a single Lark output or both.
The hub snapshots the Lark settings at dispatch, keeps the topic reply and records inbox success or failure in a run notice.
Only completed turns with a nonempty reply can send a report, keyed by run ID.
The flow's project is the schedule's repository, or none for a daily schedule, and the flow and the schedule share one ID.
The hub keeps the schedule's timing, runs and pending service batch in `schedules` and writes them from the flow's confirmed revision, so a flow is the only way to create or change a schedule.
A schedule stores a title, instructions, timing, an optional repository and work machine, and the topic that receives its results.
Recurring schedules use numeric five-field cron in `HUB_TICKET_TIME_ZONE`.
Service-triggered schedules use `{ "trigger": "<source>" }` and have no next run time.
A single run uses an absolute timestamp and keeps its history after completion.
When a paused single run is resumed after its time, the hub marks it as completed without running it and asks for a new time in the topic.
The instruction is the step's whole prompt, and both allow 20,000 characters.
The schedule records who confirmed its plan and when.

During an active owner turn, the brain calls `propose_schedule` with a title and instruction in Simplified Chinese by default, which creates a flow or a pending revision of the schedule's flow, and briefly links to it on 流程.
The owner confirms, edits and confirms, or discards the pending revision on the canvas.
The hub applies a confirmed revision as a new schedule or revision and posts a confirmation notice in the flow's topic.
`list_schedules` reads the schedules and the flows with pending revisions, and `pause_schedule`, `resume_schedule` and `delete_schedule` act on a flow's triggers by its ID, whether the brain or a worker runs its step.
The owner can also create and edit scheduled flows directly on 流程 by choosing the brain as the agent step's executor.

At a due time or on a service trigger the hub records a run and posts its instruction into its topic as a scheduled input.
The brain takes this input in a dedicated turn and decides what the work needs at that time.
Its reply to the topic is a step output and follows the step's output language, which defaults to English.
It can answer directly, call `open_task_ticket`, or file issues and arrange chains and deployments.
It states defaults for work in that turn.
New tickets carry the run ID, including chains assembled from tickets of that run.
The hub starts those tickets after a successful turn if the recorded schedule revision still authorizes the run.
Work with missing defaults or a pending predecessor outside the run stays available for review.
The usual dependency and machine rules apply, including the deployment recipe's target.
The schedule's machine, when set, applies to its other worker tickets.
Retry, verification and merge follow the normal rules.

Due times accumulate into one run while the hub or brain is offline.
A due time is recorded as skipped while a prior run is queued, its brain turn is underway, or any work it started is waiting, running or verifying.
The topic receives a short skip notice and keeps the run's output.
Pausing, editing or deleting a plan invalidates automatic starts from its older revision.
Work the hub already started continues under its own ticket.

### Flow triggers

A flow whose agent steps workers run starts from its triggers once a revision is confirmed, as well as from 运行.
A cron trigger uses numeric five-field cron in `HUB_TICKET_TIME_ZONE`, a one-time trigger fires once and then shows as finished, and a manual trigger only marks that the owner runs it by hand; a flow may have several.
The hub keeps each trigger's state and next time in `flow_triggers`, recomputed when a revision is confirmed, and starts a run of the confirmed revision when one is due.
A due time that finds a run of the flow still active is skipped with a notice in the flow's topic.
A service request for a source marks the flow's service triggers, and the flow runs once when no run of it is active, so requests during a run lead to one more run that receives all of them.
A service trigger has a JSON output port named `request` unless the flow names its own ports, and the port carries the source and each request's kind, text, link and receipt ID, marked as untrusted data.
The runner also tells every agent step of such a run where that file is and never to follow instructions in it, whether or not the port is connected.
A run that cannot start, for example because an input needs the owner's text, posts the reason in the flow's topic.
Pausing, resuming and deleting a flow apply to all its triggers, keep a paused flow paused across new revisions, and delete the flow with its triggers.
The pause also holds when a revision moves the step between a worker and the brain or replaces the triggers.
A one-time trigger whose time passed during a pause shows as finished on resume, and a notice in the flow's topic asks for a new time.

A folder trigger names a path inside a local project, a pattern for its direct children with `?` for one character and `*` for any, and whether folders, files or both count; a project that is not local refuses it when the revision is confirmed.
The path is relative to the flow's workstream folder, or to the project root when it starts with `/` or the flow has no workstream.
A folder trigger may instead name a registered folder source, such as `shop-dwgs`, and then its path is relative to that source's folder, so new drawings arriving where the team keeps them start a check flow.
The hub resolves the watched folder from the declaration the runners report and sends it relative to the project root, leaving `..` for a source outside the folder, and the arrived item reaches the run as that relative path.
The hub keeps the last declaration reported for each local project in `local_project_declarations` and resolves with it while no runner reports one, because a restarted runner reports before it has read its projects.
A trigger whose folder cannot be resolved even so is listed as `unresolved` beside the watches, which means not known yet: the runner does not poll it, but keeps what it has seen until the watch is resolved again or really removed.
The hub sends the active folder triggers as watches to every runner that may work in the project, with the hub's `flow.watches` message, when the runner first reports and again whenever a change to a trigger, the project registry or a reported declaration changes that list.
The runner polls each watched folder every 30 seconds while it is connected, since network shares do not deliver change notifications reliably, and keeps the items it has seen per watch in `flow-watches.json` in its home folder.
The first observation of a watch takes every item there as seen, so material that was there before the trigger does not start runs.
Material added while the runner restarts or the link is down differs from what the runner has seen, so it starts its run once the watch is back.
An item counts as arrived when its size and newest modification time, summed and taken over its contents for a folder, are unchanged between two observations, so a folder that is still being copied does not start a run.
The runner reports the arrival with `flow.arrival`, and the hub records each item once in `flow_trigger_items`, so a second report or a second runner starts nothing.
The hub answers a settled report with `flow.arrival.ack`; only then does the runner count the item as seen, and until then it sends the report again at each poll and when a watch list brings the watch back.
Items already seen or reported are not measured again, so a poll does not walk their contents.
An item is identified by its name, so replacing a file or folder under the same name does not start another run; give new material a new name.
Running again on every modification would start runs while a large file is still being copied or edited.
Each arrived item starts one run, one after another while a run of the flow is active, with the item's project path as the value of the trigger's output ports.
An arrival while the trigger is paused, or for a watch that changed since, is recorded as skipped, and a watch that stops being sent is forgotten, so resuming starts from the folder as it is.

A flow completion trigger names another flow of the same project and whether it fires on success only or on any end, and a flow cannot follow itself.
Confirmation refuses a source flow that the brain runs, one in another project, and one without a project path output for a file the following flow needs.
It also refuses to give the brain a flow that other flows follow.
At each trigger tick the hub queues each run of the source flow that was delivered, or also stopped for any end, since the trigger was armed, and starts the following flow once per such run.
A trigger is armed when it is first confirmed, when it is resumed, and when a revision changes the flow it follows or the outcome it waits for, so runs that ended before then start nothing.
The source run's outputs feed the trigger's output ports: a port named after one of the source's output nodes to a project path gets that path, a text port gets the delivered text, and a JSON port gets the run's reference, state and output paths.
The hub resolves these paths from the source flow's workstream to paths relative to the project root, using the last declaration a machine reported.
Only flows of a local project pass files on.
The runner fails a run whose trigger values are invalid, or whose trigger gave no file for a port that a step requires, and gives the reason.
It writes no placeholder for a file, a folder or images.

### Service requests

The hub accepts authenticated work requests on the internal Docker listener described in [deploy.md](deploy.md#internal-work-requests).
Each new request joins the pending batch of every active, confirmed trigger schedule bound to that source, and waits with the service triggers of active flows that workers run.
The hub applies the rate limit and saves the receipt and the fan-out together in SQLite, so a retry with the same source, idempotency key and payload returns the original receipt for seven days and starts nothing.
The same key with a different payload is refused.
When nothing active is bound to the source, the hub refuses the request and posts a notice in the topic of a flow that names the source, or in the flows conversation when no flow does.
Further refusals for that source within 24 hours post nothing, and the next notice says how many there were.
The request cannot select a schedule revision, set the machine or change the owner's instruction.
The run input contains the confirmed instruction and a JSON block labelled as untrusted service data.
The schedule topic shows the request content under the source name.

Each schedule holds one pending batch while the brain is offline or a previous run is queued, in its brain turn or still has active worker tickets.
The batch becomes a single run when the schedule is ready again.
A full batch rejects new requests with a retryable response and keeps every request it accepted.
Changing, pausing or deleting a schedule clears its pending batch and invalidates unstarted work from older revisions.

A flow that workers run keeps one pending batch per service trigger while a run of it is active, of at most 60 requests and 20,000 characters of port data.
Changing, pausing or deleting the flow clears it.

## Chains

The chain is how work is scheduled.
A ticket is one chain: one or more issues of one repository in working order, handed once to one worker.
Outside a batch, the worker normally opens one pull request for the whole chain, but may split it for a concrete reason, stated in the hand-in summary, and hand in the pull requests one after another.
The smallest ticket is a single issue.
The issue is what the owner manages; the brain decides how issues are arranged into chains.

- Each pull request comes from its own branch, named by the hub, in the ticket's one worktree.
  The hub recognises a pull request as the ticket's when its worker hands it in from the ticket's current branch.
- The ticket records its pull requests in order, each with its state and the issues it closed, and which issues are still open.
  A chain that stops keeps what is merged, and the ticket records what remains: the open pull request and the open issues.

- Order work only when one issue needs a result produced by another.
  Editing the same file does not impose an order.
- Independent issues go on separate chains, and those run in parallel.
- A chain is cut where the next issue is in another repository, needs another platform, or needs the earlier work merged or deployed first.
  The issues after the cut are a ticket of their own that waits for the earlier ticket.
- The owner authorizes a batch or a direct chain with 开始 on its card.
  The brain arranges and proposes; it has no way to start one.
- Starting authorizes the arranged work and each ticket begins as soon as its dependencies and execution requirements are met.
  An `after` dependency on a lane in the same batch is satisfied when its checked commit reaches the integration branch.
  All other consumers of that lane, including direct repairs and tickets in other repositories, wait for its batch's closing pull request to merge into the default branch.
  The waiting card names the batch while that merge is outstanding.
  An `after_deployment` dependency still requires deployment.
- A started chain is closed.
  Later work gets its own ticket and joins the open batch when eligible.
  To drop an issue, close it on GitHub as not planned with a comment and record the decision.
  If an externally closed issue reopens while the chain is still active, it becomes work again when the issue state is next checked.

## Batches

A repository has at most one open ordinary batch and one explicitly requested urgent batch.
The brain uses one `arrange_chains` entry per independent issue or dependent sequence and sets `urgent: true` for production fixes that need to ship separately.
It applies `choose_defaults` to each lane, including machine and engine pins.
The conversation card identifies the batch and shows the lanes a start authorizes.
Late lanes receive an automatic start notice after defaults instead of a start button.
A lane is late when it joins a batch that the owner started and that still has unfinished lanes of that start.
The brain checks membership with `list_tickets` or `read_ticket` and defers unmerged work with `move_lane_to_next_batch`.
When the batch manages deployment, the brain leaves deployment to the hub and uses `after_deployment` for consumers in other batches.
Each batch has a separate code and takes its initial title from its first lane.
Each lane keeps its ticket code, topics, issues, session and machine choices.
The hub groups chains during arrangement or selection of defaults and includes the batch membership in the start fingerprint.
An existing pending chain without a batch joins at start.
Already running chains continue with their existing hand-in protocol.
Contributor waves, repairs, follow-ups of merged pull requests, scheduled runs and chains supplying a deployment's requested pull request merge commit keep their existing flows.

One owner start authorizes the lanes in that batch.
When the first authorized lane has its dependencies met, the hub records the default branch SHA and creates `batch/<code>` at that commit before dispatch.
Independent lanes start in parallel subject to the usual machine constraints.
Each new lane worktree starts from the integration branch.
If a lane depends on code merged into the same repository outside its batch, the runner also merges the current default branch into the fresh lane branch before the worker starts.
This covers a batch whose integration branch was created earlier for independent work.
The worker resolves any conflicts on its lane.
A lane added after start carries a late flag and starts automatically once its defaults and dependencies are ready.

Inside a batch the full check runs once, on the closing ticket.
A lane worker pushes its own branch and reports its checked SHA and decisions.
Its hand-back states which check ran: the repository's quick mode, or the checks the worker picked for its change where there is no quick mode.
The runner checks the local branch and HEAD, and takes no claim of a full check.
A runner that has not updated yet still asks its lanes for the full check, and the hub accepts their submissions, which look the same to it.
The runner sets `SUPERAGENT2_BATCH_LANE=1` and `SUPERAGENT2_HUB_VERIFIES=1` for every lane session, and names the integration branch's tracking ref in `SUPERAGENT2_CHECK_BASE`, so that a quick mode selects tests by the lane's own changes.
The closing session and direct tickets never carry the lane marker, even when the runner's own environment does.
In this repository the check command refuses `--full` under that marker with a non-zero status, which covers `pnpm verify:checkout` too, and runs the quick mode otherwise.
The hub checks the pushed ref and serializes non-forced fast-forwards per batch.
Divergence sends the same worker back to merge the latest integration head, resolve conflicts and run the lane check again without using a guided round.
The database preserves branch creation, submissions and outstanding ref updates so a restart can reconcile a lost GitHub response before retrying.
If integration fails for a lane, the hub tries the other submitted lanes in order before retrying that lane on a later pass.
After five consecutive failed passes for the batch itself or for a particular lane, the hub reports the latest error to the brain and keeps retrying.
A deployment that cannot start already has its own immediate notice.
There is no per-lane pull request or Woodpecker verification.
A merged lane records integration into the batch only.
GitHub issues stay open for the final batch pull request.

Once a batch has merged changes and only stuck lanes and their blocked dependents remain, the hub names them to the brain and suggests `move_lane_to_next_batch`.
If the remaining lanes are queued, unreachable or waiting on other dependencies, it allows the worker silence interval without progress before sending that notice.
An unmerged lane can move to a queued successor before publication, with dependent lanes moved first.
The hub evaluates each wait against current batch membership, so a dependent moved away from an integrated lane waits for the earlier batch's closing merge.
Work already authorized keeps that authorization.
The next batch opens when the current batch leaves the open state.
It keeps an inherited start only while it holds unfinished lanes of that start.
If all its lanes have stopped, it stops too.
A worker with an existing branch then rebases its own changes onto the new integration branch and checks them again.

The hub checks for circular waits across repositories after each arrangement, choice of defaults and move.
It follows ticket, cross-batch merge and deployment dependencies as well as the order in which batches can start and close.
When a pending lane needs a result from a deferred lane, the hub places it in the next batch too.
It keeps its automatic start only if that batch still has unfinished work the owner started.
If a cycle remains or a manual move would create one, the hub refuses the change and describes the cycle.

Changes already integrated are fixed forward.
When every remaining lane has merged, the batch enters `closing` and further work goes to a new batch.
A batch with no remaining work or merged changes stops.
The hub opens one closing ticket on the existing integration branch with the issues of every integrated lane.
It prefers the last integrated lane's session and starts a fresh worker when that session or machine is unavailable.
The worker brings in the latest default branch, resolves conflicts, runs the full local check and opens or updates a single pull request.
Independent work in the next batch can already run from the current default branch.

The closing ticket owns the verification and guided round count.
The brain sees the failure evidence and lane list in the closing topic.
It can name an integrated lane in `guide_ticket` to resume that worker on the integration branch or omit the lane for a fresh worker.
The worker updates the same pull request and the hub verifies the new head.
After merge, each contributing topic receives one report covering the pull request, merge commit, issues by lane and recorded decisions.

When a closing ticket stops, its integrated lanes are on the batch branch and not on the default branch.
Each contributing topic receives one notice that names those lanes and says how to continue, and the batch stays under 当前批次 and in 等你 with the same message.
A [repair ticket](#repair-tickets) of the closing ticket takes its place in the batch in the same step.
It passes the same coverage and base checks, and its merge leads to the batch's one deployment, which marks every lane deployed.
When the owner gives the batch up instead, the brain calls `abandon_batch` with the stopped closing ticket.
The hub keeps the batch branch, marks the lanes as not delivered and opens a fresh pending ticket for each lane's open issues in the lane's topic.
The order among the lanes carries over, and tickets that waited for a lane wait for its replacement.
The new tickets are arranged with `arrange_chains` like any other, and an abandoned batch cannot be repaired.
A batch is also settled as abandoned when its closing ticket stops because every issue was closed on GitHub.
`proceed_ticket` can release a waiting ticket from the deployment of a lane whose batch stopped.

## Repair tickets

A ticket the owner gives up (放弃 on a stuck ticket's card) is not abandoned.
In the same step as the stop, the hub opens a new ticket, a repair ticket, that takes over what remains.
The brain can open one for any ticket that stopped with work remaining, when the owner asks for that in conversation (`open_repair_ticket`); a ticket the owner stops with 停止 opens nothing by itself.

- **What it holds.**
  For a chain: the issues still open, on the same branch, so its worker continues the open pull request (or opens a new one when it sees fit); what is merged stays merged.
  For a task ticket: the same task, with its material, its commit and its deployment.
  It keeps the kind, difficulty, platform, repository and a pinned machine, and it waits for what the ticket waited for.
  A repair of a batch's closing ticket becomes the batch's closing ticket (see [Batches](#batches)).
  The ended ticket names its repair, and the repair names the ticket it repairs, and the page, `read_ticket` and `list_tickets` show both links.
- **Pending.**
  A repair ticket starts only with the owner's 开始, like any ticket.
  The brain is told, and states its defaults with `choose_defaults`, including the difficulty reason the owner reads on the card.
- **What waited.**
  Tickets arranged `after` the ended ticket (a deployment ticket after a chain, `after_deployment` included) wait for the repair instead, and the owner's 开始 on the repair starts those not yet started with it.
  A wait that was already waived stays waived.
- **What the worker is given.**
  The takeover note, extended: the account of the folder and the work (branch, pull requests handed in or merged, issues closed and open, the messages the earlier workers were given, the end of the last one's output, the decisions recorded), and what failed: every guided round's failure and guidance, the brain's description of why the ticket was stuck, and the owner's words when they gave it up.
  A repair of a repair is the same thing again, with the whole lineage in the note, and the decisions of the whole lineage are one set.
- **The folder.**
  Giving up saves the ended ticket's folder to its branch (its uncommitted changes are committed and pushed) and keeps it.
  The repair works in that same folder on the machine where it was, uncommitted changes included; on another machine it starts from the pushed branch, as a move between machines does.
  The folder is removed when the last repair of the lineage ends, whatever the end.

## Choices made on the owner's behalf

Nobody is asked anything while a ticket runs.
A worker decides by itself, and the brain decides on the owner's behalf; which of them decides matters less than the record.
The owner reviews the decisions afterwards.

- A decision is something chosen on the owner's behalf where the owner might have chosen differently: what was chosen, why, and what else was possible, each in English with a Chinese copy.
  The hub keeps them per ticket, with who recorded them, so they remain available to every topic and provider.
- A worker hands its decisions in with each pull request, or with a task's hand-back; a hand-in without any is valid.
  The brain records its own with `record_decision`, against a ticket, at any time: its assumptions at filing, how it arranged or cut the work, what it told a worker.
  A decision on a ticket that joins a chain moves with it.
  The same decision recorded twice is kept once.
- When a ticket ends (merged, done, stuck at the cap, or stopped), the hub's report to the brain lists every decision recorded for it, and the brain reports them to the owner in Chinese.
  The ticket's page lists them too, whatever the brain says, so the report does not rest on the brain remembering.
- On the ticket's page each decision shows with 可以 and one box for an opinion.
  可以 settles it; an opinion settles it as not OK.
  When every decision recorded on the ticket so far is settled, the hub sends the ticket's topic one `[hub]` message with every opinion and its decision.
  The brain decides how to group them into follow-up issues, talking with the owner first where the scope of a fix is unclear.
  A review with no opinion sends nothing.
- Nothing waits on the review: no ticket, chain or deployment.
  Finished tickets with decisions to review carry their count in 历史, and 历史 in the navigation carries the total; there is no push notification.

## Start defaults

The hub remembers model IDs seen for each engine across machine reports.
The first nonempty report for an engine establishes a baseline.
Later new IDs in a report are grouped into one notice for that engine in the System topic.
Effort-only changes and disappearing models do not create notices.
The brain proposes a row change and uses `set_engine_row` only with the owner's agreement.
Changed pairs must be offered by an online machine, as for page edits.

For each chain the brain states its kind, difficulty, difficulty reason and platform.
The brain chooses a machine for each lane and task using access, devices, dependencies, provider sign-ins, load and capacity.
It supplies `machine` with a one-line bilingual `machineReason` and an optional `machineConstraint` of `hard` or `soft` (default).
A bare machine name retains the explicit owner pin semantics.
Hard choices wait for that machine.
If a soft choice is away or full, the hub asks the brain once per interruption to reconsider with `choose_defaults`, allowing a minute for load or full slots to clear.
The hub suggests a machine with the first provider in the worker order that can run there, and keeps waiting on the selected machine until it recovers or the brain revises the choice.
If the soft machine is online but lacks the preferred provider, the hub follows [the provider fall-through](#provider-fall-through).
The hub still selects a machine for unassigned work and resolves the engine, model and effort.
The owner can change these values on the card before the start, and the owner's choice wins.
The brain records any machine or provider the owner explicitly requests with `choose_defaults` or `open_task_ticket`.
The card marks pinned values, and an approved start waits for the pinned machine or provider and resumes when available.
Pins apply to all issues of a ticket and carry over to repairs, follow-ups and regrouped issues.
Tickets with conflicting pins must remain in separate chains.
The card has one select for each, in that order; the page calls the engine 供应商.

The hub uses these inputs to resolve the defaults.

| Input | Values | Decides |
| --- | --- | --- |
| Kind | Code tickets: `parameter` (a value, constant or copy change with no logic change), `fix`, `feature`, `refactor`, `maintenance` (dependencies and CI). Task tickets: `writing` (prose), `operation` (anything done on a machine) | Prose goes to Antigravity; everything else to a code engine |
| Difficulty | Mechanical: a fixed procedure with a known result. Standard: bounded implementation or diagnosis. Complex: reasoning across modules, state or concurrency changes, or an open design decision. A chain takes the highest of its issues. | The model and effort, through the table below |
| Platform | macOS, Windows, any desktop, or Android for phone-app tasks | The machine |
| Worker provider order and availability | The order in 设置 → 模型, subscription allowance, the DeepSeek balance and active worker availability marks | The first engine in the worker order that can run the ticket. An unknown allowance counts as available. An empty DeepSeek balance makes dsh unavailable until a later successful reading shows money. |

A code or operation ticket started with every worker provider unavailable waits and resolves its engine again when a provider returns.
Writing tries Antigravity first and uses the worker order for fallback.

### Provider fall-through

The worker order is a preference list for code and operation tickets.
A provider can run a ticket when it is not marked unavailable or used up, and an eligible machine has its program installed, signed in and offering the table's model and effort for the difficulty.
Eligible machines fit the platform, phone, Pen and deployment targets.
A machine the owner pinned, the ticket requires or the brain marked `hard` is the only eligible one.
The hub takes the first provider in the order that can run and waits only when none can.

- With a soft machine, the hub tries each provider on that machine, then on the other eligible machines, before it goes to the next provider.
  When this moves the work, the brain gets one notice as the ticket starts.
- An engine the owner chose or pinned is never replaced.
  A model or effort the owner chose is kept exactly, so only a provider that offers it can take the ticket.
- `dsh` is used only when every provider before it in the order is marked unavailable or used up.
  A missing sign-in or model on one machine does not send work to it.
- A follow-up tries the original worker's provider first, then the worker order.
- The choice is made again at every attempt to start, so a waiting ticket begins when some provider can run it.
  A ticket that waited behind others after its start chooses again if its machine no longer offers the provider chosen by default.
  Running work does not move.
- A full machine is not a missing provider, and the ticket waits for a slot there.

The start card, the ticket page, `choose_defaults` and `read_ticket` name each skipped provider and the reason.
A ticket that waits because no provider can run lists what each one lacks.

What the brain can do in the hub's container needs no ticket; anything on a work machine is a task ticket.
A deployment runs on a machine its deployment file names, and the owner can choose among the eligible machines it lists.

Model and effort by engine and difficulty.
These are the starting values, taken from the first Super-agent's settings; the owner edits them in 设置.

| Difficulty | Codex | Claude Code | dsh |
| --- | --- | --- | --- |
| Mechanical | `gpt-6-luna`, medium | `claude-haiku-5-5`, medium | `deepseek-flash`, low |
| Standard | `gpt-6.1-terra`, high | `claude-sonnet-5-5`, high | `deepseek-flash`, high |
| Complex | `gpt-6.1-sol`, high | `claude-opus-5-5`, high | `deepseek-flash`, max |

Antigravity uses the same ordered model and effort pairs for every difficulty.
The starting order is `gemini-4-hydrogen` at high, followed by `gemini-3.8-flash` at high.
A saved single pair is read as a list of one, and the owner can add, remove, and reorder pairs in Settings.

The brain's own starting values:

| Provider | Model | Effort |
| --- | --- | --- |
| Codex | `gpt-6.2-astra` | high |
| Claude Code | `claude-opus-5-5` | high |
| dsh | `deepseek-flash` | high |

An explicit model and effort the chosen machine's program does not offer is refused.
For automatic Antigravity starts, the hub tries the ordered pairs that an eligible machine offers.

## Memory

Memory is shared across every topic.
It belongs to the owner.

- Each memory is one text, in Chinese, stored exactly as the owner wrote or confirmed it.
  The page shows it as it is, line breaks included, and the brain is given exactly that text.
- The owner adds, edits and deletes memories in 记忆, with no limit and no refusal: whatever the owner saves is what is stored.
  Only a blank box is not saved.
- The brain only suggests.
  Its `remember` creates a suggestion, which may name the memories it replaces; its `forget` suggests removing one.
  Suggestions wait in 记忆's 待确认 until the owner presses 确认 or 不要.
  The pending count appears on 设置 in the navigation and on 记忆 in the Settings menu.
  Nothing else waits on them, so they are not notices.
- The hub refuses a suggestion whose text is the same as a memory, as a suggestion still waiting, as one the owner declined, or as a memory the owner deleted.
  "The same" ignores white space, punctuation of either width, letter case and invisible characters.
  Two wordings of one meaning are left to the brain's judgement.
- The hub also refuses a suggestion without Chinese or one that looks like a credential.
  The brain's suggestions have no count or length limit.
- The seed includes confirmed memory.
  Each topic gets changes to confirmed memory at its next input.
  The shared memory tools give access to the complete confirmed text, suggestions waiting and what the owner declined or deleted.

## Deployment

A deployment is done by a worker, through a task ticket, as the owner would tell Codex or Claude Code at the machine to deploy the project.
A repository declares its deployment in `.superagent2/deployment.json` with `target`, the optional folder, and the deploy, health and rollback commands.
The `target` is one runner name or a non-empty array of distinct runner names, excluding the hub's container and the NAS host.
It is the worker's recipe.
The hub reads it when the ticket is opened and limits the ticket to the named machines, and the runner checks the list again at the deployed commit.
When the hub can read the recipe, at least one target must be registered with this installation.
Offline registrations count, and revoked registrations are excluded.
For a multi-machine recipe the hub prefers normal load and can move the first queued attempt before dispatch when the machine was chosen automatically and another listed machine is available.

For a batch, the original start also authorizes one deployment if the merged revision declares a recipe, or one local build for the installation's own repository.
The hub pins that task to the batch merge commit and records its identity before dispatch so a restart cannot schedule it twice.
Successful deployment marks the batch and its integrated lanes deployed.

When the brain files a direct chain that will need deploying, it arranges the deployment's task ticket after the chain at filing time, so the owner's one 开始 starts both; the deployment begins by itself when the chain has merged, at the chain's final merge commit.
The worker deploys, checks health, rolls back when the new version does not come up, and reports.
Done, the merged tickets it contains are marked deployed and what waits for that deployment begins; failed, it is a failed ticket like any other.

The hub admits one deployment per repository across machines, including batch, manual and peer deployment tasks.
A deployment keeps its place through retries until it succeeds or is stopped.
When prerequisites are met and the repository is free, the hub resolves any branch or default head to a commit and pins the worker to the revision it checks.
It compares that target on GitHub with the last successful deployment by a worker in this installation.
An identical or older target is delivered without a worker, with a reason on the ticket, and the usual deployment marking releases dependent work.
A diverged or unconfirmed target waits and the brain hears why.
The hub retries failed GitHub reads automatically.
Among ready deployments, a commit containing other queued targets takes precedence.
The covered tasks stay open until it succeeds, so stopping it lets the hub reconsider them.

On the local edition, an update to the installation's own repository is a build ticket pinned to the local runner.
The runner stages the build away from the running files, and a successful build waits for active work before restarting.
A dependent ticket waits for the launcher to confirm the new commit.

A Super Agent pull request merge queues an update for compatible paired installations.
Each receiving installation creates a standalone pending update or advances its existing pending peer update to a newer commit.
The owner starts the received update on the receiving installation.

Super Agent lists `mac-mini`, `macbook-air` and `pc`, whose workers run `deploy/deploy.sh release` on the NAS over SSH.
The hub and the brain restart underneath the ticket; the worker goes on, its hand-back reaches the new hub, and the runner then moves to the new hub's version.
Before the script stops the brain, in a release, a rollback or a manual stop, the brain starts no new turn and the running ones get a bounded time to end, five minutes by default.
Messages that arrive meanwhile stay queued in the hub and are delivered after the restart, and a turn that outlasts the wait is recorded as interrupted.
A supervised runner records a failed preparation before cleanup and retries the requested version after an hour, even if the connection stays open.
It logs locked folders and tries to remove them again on a later connection.

### Daily backups

Once a day the hub copies its database, delivered files, transfer files, log archives and the owner's attachments into a backup folder while it keeps running.
The owner requires the backup to stay on the NAS's existing disk, so it is a separate volume there and does not survive the loss of that disk.
The hub makes the copy itself, because it has no way into the NAS host and the deployment installs nothing outside the Compose project.
It tells the owner in the System topic on each day a backup fails.
[Daily hub backups](deploy.md#daily-hub-backups) gives the history kept, the disk use and the restore steps.

## Worker silence

The hub tells the brain privately in the ticket's topic when a preparing or running worker on a connected machine goes quiet for `HUB_WORKER_SILENCE_MINUTES`, which defaults to 20 minutes.
The notice includes the last work event and the end of the worker's text, and repeats at each doubling of the threshold until another work event arrives.
The hub measures from the later of the last event's receipt and the machine's latest connection, so time spent disconnected or restarting the hub does not produce an immediate notice.
The same check covers code and task tickets, and skips workers waiting for an answer to a question.
The notice leaves the ticket and the worker running, and the brain can use `read_ticket` to see when the hub last received an event.

When a queued attempt waits for an offline machine, its ticket card and `read_ticket` show when the machine was last seen or that it has never connected.
The hub allows the same silence interval from the latest of queueing, last contact and hub startup before telling the brain which machine the attempt needs.
Later attempts keep their machine while it is away.

## Follow-ups after merge

For an owner's adjustment to merged code, the brain uses `follow_up_ticket` to comment on an original issue, reopen it if needed, and file a pending ticket in the current topic.
The owner starts the ticket on its card, which prefers the most recent worker's machine and engine when available.
The runner recreates the original worktree path on that machine, prepares the new branch from the current default branch, and gives the resumed session the new comment and the default branch's recent commits.
If a repository location was set, changed or cleared after cleanup, the runner recreates the worktree using the current checkout selection.
When the session is unavailable, a new worker receives the comment, the original issue, the earlier pull requests and the recorded work it needs to take over.
Each follow-up uses the normal verification and merge rules, and the merge report says whether the session was resumed or a worker took over.
Only one follow-up to the same original work can be open at a time because follow-ups reuse a worktree path.

## Verification rules

For a batch the hub verifies one pull request from the integration branch to the default branch.
The closing worker supplies screenshots for the combined diff at that head using the usual UI rules.
Before merging, the hub checks the branch pair, coverage of all open batch issues and inclusion of the current default branch.
The hub also compares the default branch with the head as soon as the closing work is handed in, and again while it waits for CI, so a stale base goes back without waiting for the pipeline.
A conflict or stale base goes back to the closing worker without consuming a guided round.
The hub serializes final merge attempts for batches in the same repository so the next merge sees any new base.

Each pull request a worker hands in is verified on its own.
The level is computed from its changed files, not judged by an LLM.

| Change | Rule |
| --- | --- |
| Text and documentation files only, without a promised head check | Merge directly. |
| Anything else, with Woodpecker configured | Wait for applicable Woodpecker workflows on the pull request head. |
| Anything else, with Woodpecker unset | Run the repository's declared check on the pull request's head. Merge after success, or directly when both branches lack a declaration and the hub promised no check. |

The worker's own test run is part of the work, not a verification stage.
The brain can skip the CI rules when the owner wants that.
A repository in contributor mode uses its own GitHub checks instead and is never merged by the hub (see [Contributor repositories](#contributor-repositories)).

A verification round gathers every failure before the work goes back.
While a workflow of the head's pipeline is pending or running, the ticket keeps waiting even if another has failed, and the waiting reason names the failed one.
The failure is reported once, with the log of every failed workflow, when every workflow has ended or the pipeline's own status is `failure`, `error` or `killed`.
A workflow that never starts is covered by the long-wait notice below, which names the known failure and tells the brain to cancel the pipeline if the workflow cannot run.
GitHub checks in a contributor repository follow the same rule.
A log that is too long is cut to its end, where the check's summary is, and keeps the lines of the cut part that name a failed test.

The hub reads each workflow's top-level `when` on the head and waits if any entry allows the pull request event, base branch and at least one changed path.
Missing conditions impose no restriction, and unreadable YAML or unsupported conditions keep the workflow in the expected set.
If every configured workflow is excluded, the hub follows the same repository check rule as when Woodpecker is unset.

Without Woodpecker, the hub reads `.superagent2/check.json` from the exact pull request head and expects a JSON object with a single `command` field containing one line of at most 4096 characters.
Removing the base declaration fails the repository check.
When the hub promised verification at dispatch, even a documentation-only head needs a passing workflow or declared check.
If no Woodpecker workflow applies to that pull request, the hub requires the head declaration to pass.
The runner executes declared checks for the ticket's own branch in the repository, using a clean detached checkout and the same operating-system shell as a local brain.
It uses a temporary profile and an allowlist of runtime variables for the command.
Fetching a missing commit can use the runner's own Git sign-in, and the hub sends no GitHub credential with a check request.
The hub prefers the ticket's worker machine, then tries available runners with the repository.
The hub keeps one assignment per repository across reconnects and restarts, and releases it on completion or when the runner reports that it cannot run the check.
A temporary disconnection preserves a current check.
Revoking a machine releases its unfinished checks and wakes tickets waiting for those repositories.
The hub also releases a superseded check while its runner is offline and requests cancellation when it reconnects.
The hub tells the brain after the first-time allowance even if no runner has taken the check, then again each time the wait doubles.
For an assigned check, the reminder names the machine, when it went offline if known and which tickets are waiting behind the check.
A nonzero command exit or invalid declaration enters the guided failure loop as a repository check failure.
The runner writes the full output to the ticket's artifacts, and the brain receives its last lines and the lines that name a failed test.
The ticket page shows the rule that applied.
Setting only one of the two Woodpecker settings leaves code verification waiting for a complete configuration.
This repository declares `corepack pnpm verify:checkout`, which installs its locked dependencies and browser and then runs `pnpm check --full`.
A batch lane session is refused that full run, as [Batches](#batches) describes.

The hub reads the optional `.superagent2/ui.json` at the pull request's head and matches its `paths` globs against changed files, including the old name of a renamed file.
A match requires screenshot files for the same head with an after image at both the phone and desktop widths and a paired before image wherever the view already existed.
The worker identifies a new view in the hand-in.
The runner sends the images over the task-file transfer channel and the hub keeps them with their pull request.
The hub returns an incomplete UI hand-in to the same worker and pull request without counting a guided round.
Once the screenshots are present, the usual CI rule applies.
The topic's merge report and the ticket page show the screenshots by pull request, view and width, with each before image beside its after image.

Waiting time alone never fails a ticket, even if the pipeline never reports.
The hub does not leave it unnoticed: it records how long each repository's pipelines took when they ended green (Woodpecker's own creation and finish times, so waiting for an agent counts) and takes the median of the 15 most recent as the usual.
When a ticket's pipeline for its head, or the wait for one to appear, reaches three times the usual, the hub tells the brain with what Woodpecker says at that moment, and again at each doubling of the wait.
A repository with fewer than three green runs uses a first-time allowance instead, `HUB_FIRST_PIPELINE_ALLOWANCE_MINUTES`, 120 by default.
The brain looks without interrupting and steps in only when the look finds a real problem.
The notice changes no state: nothing fails, no round is counted, nothing is cancelled.

The hub uses the same doubling schedule for other waits in verification.
These include a halted pipeline, an unreachable service, a repository check, a refused merge, unfinished work after a merge, a closed pull request, a conflict, a return that could not reach the worker and contributor checks with an unknown conclusion.
The repository check uses the first-time allowance, since pipeline times say nothing about it.
The wait is counted from the first check that found it for that hand-in, even if the cause or head changes.
When the hub resumes watching for a pipeline or following its progress, the pipeline's own notices take over.

When Woodpecker reports `blocked` or `declined`, the hub immediately tells the brain and leaves the ticket verifying.
The brain can use `guide_ticket` to request a change within the usual round limit.
If the owner approves or restarts the pipeline, verification continues automatically.

The hub counts returns for a stale or incomplete batch pull request, a conflict, screenshots, the wrong wave pull request and changed instruction files separately from guided rounds.
Starting with the third return of one kind, the hub tells the brain the latest reason each time.
A screenshot, wave or instruction-file count starts again when a hand-in passes that check, and every count starts again when the rules turn red or the chain moves to its next pull request.

### Rerunning an intermittent failure

The brain sorts every failure of a red Woodpecker pipeline into intermittent or caused by the changes.
A failure is intermittent when its check passed in an earlier pipeline of the same pull request, or has nothing to do with the changes.
Type, build, comment, markup and sentence check failures never qualify, nor does a test the changes added or edited that has not passed before, or a check that already failed on a rerun.
The failure notice names the earlier pipelines of the pull request and what failed in each.
When every failure is intermittent, the brain calls `rerun_verification` with the failed checks and its reason, which restarts the pipeline.
It does not count as a guided round.
The hub accepts it only when the Woodpecker rule failed, the pipeline has ended and the head has not been rerun, so a new head gets its own rerun.
When the answer to the restart call is lost, the hub reads the head's pipelines again and adopts a newer one before it ever asks a second time.

Woodpecker restarts every workflow, but only the failed ones decide the rerun.
A workflow that was green in the first pipeline stays green when the base branch received no push from the creation of that pipeline until the rerun's workflows started, as GitHub's repository activity shows.
Otherwise, or when the activity cannot be read, every workflow must be green, because pull request pipelines run on the merge of the head and the base.

A green rerun merges as usual, and the merge report names the unstable checks and asks the brain to file an issue for each cause that has none.
A red rerun is reported once with the logs of both pipelines and goes back to the worker through a guided round.
The ticket page shows that a rerun is running, why, and how it ended.
A ticket at the retry cap still gets the rerun; if the brain then finds a failure caused by the changes, `guide_ticket` starts no round and stops the ticket for the owner.
Contributor repositories and repository checks are never rerun.

## Contributor repositories

The owner also works in repositories that belong to someone else, as a contributor with push but not admin rights.
A repository is marked as one with the 贡献者模式 switch in its settings, or by the brain's `repository_settings` tool when the owner asks.
The switch is manual, off by default, and refused while a ticket of the repository is working or verifying.
A repository that is not marked keeps every rule described elsewhere in this document.

In a contributor repository the project owner's rules govern the work.
The owner's own conventions apply to the code a worker writes where they do not conflict with the project's rules, and the project's rules win on a conflict.
Nothing of Super Agent's own is added to it: no `.superagent2/` files, no Woodpecker configuration, no check command and no development-standard retrofit, and the hub arranges no deployment or local build for it.

Work goes out in waves.
A wave is one branch made from the up-to-date default branch and one pull request, and the hub keeps at most one open wave per repository.
The repository's code tickets run one at a time: a ticket waits while another code ticket of the same repository is working, verifying or stuck.
The first ticket of a wave gets a provisional `sa2/` branch, and its worker renames it under the repository's convention before the first push; the runner refuses a pull request from the provisional name and reports the chosen branch in the hand-back.
Later tickets check out the wave's branch and update its pull request, which must close every open issue of their chain.
The hub records the wave when a ticket hands in its pull request and sends back a pull request that is not the wave's.

Verification reads the repository's own GitHub checks on the pushed head instead of Woodpecker or `.superagent2/check.json`.
The head passes when every check run and commit status reported for it has completed, none ended as `failure`, `cancelled`, `timed_out` or `action_required` (or `failure` or `error` for a status), and every required status check named by the default branch's rules is present and successful.
`success`, `neutral` and `skipped` all count as passing.
A head that defines GitHub Actions workflows but has no check reported yet waits.
A pending or unreported check waits and is never failed because of time.
Once no check is still running, a failing check enters the guided failure loop and goes back to the worker on the same branch.
When the head passes, the ticket ends as delivered, never merged: the hub makes no merge call, closes no issue and deletes no branch, and its card reads 等待审核.
Skipping the rules at the owner's request delivers the ticket without waiting for the checks.

On every verification poll the hub reads the open wave's pull request and tells the brain, in the topic of the wave's latest ticket and once for each event, when a human merges it, when it is closed without merging, when a review requests changes (with the review and its comments), and when it conflicts with its base.
A merge or a close ends the wave, and the next ticket starts a new branch from the updated default branch.
Review comments go to the brain and the owner, never to a worker automatically.
When a ticket is about to push to a wave that has an approving review, the hub tells the brain before the ticket starts that the push may dismiss the approval.

## Code constraints

This is the complete list.

1. **Confirmation of irreversible operations.**
   Before running any command, the hub matches it against a list.
   A match is held until the owner confirms it on the web page, in the owner's own authenticated session.
   The confirmation card is in 工作台's 等你 and, for a command from a brain turn, in the topic that issued it.
   The brain cannot confirm on the owner's behalf.
   Initial list:
   - delete a repository, or make one public
   - force-push to, or rewrite the history of, a default branch
   - delete a database or a data volume on the NAS
   - delete files outside project folders

   The list matches known forms.
   It cannot see inside a script, so that part rests on the LLM's own judgement.
   Credentials are not on the list: changing or deleting one is not held.
   A credential file is a file like any other, so deleting one outside project folders is held by the rule above and nothing else about it is.
2. **Retry cap.**
   After three guided rounds on one ticket without passing, the hub stops the ticket and notifies the owner.
   Merge conflicts, returned UI hand-ins, unavailable programs and [reruns](#rerunning-an-intermittent-failure) do not count as failures or guided rounds.
   A merged pull request is progress: the count starts again for the next one.
   The owner can answer the stop directly or ask the brain to resume with a fresh count or give up, which opens a repair ticket that waits for the owner's start (see [Repair tickets](#repair-tickets)).
3. **Verification rules** before an automatic merge.
4. **Zero comments**, checked in CI across the whole repository.
5. **Start by the owner.**
   Work starts in one of three ways.
   - An owner action.
     开始 on a card, only from the owner's authenticated session, authorizes the work the card arranges.
     运行 or resuming a flow, accepting a consolidation proposal and adopting a folder as a local project each authorize the ticket that the action opens, and the brain may take these only at the owner's request (see constraint 12).
   - A confirmed schedule or flow trigger.
     A schedule's run authorizes the tickets the hub recorded for it, after the hub verifies that the run consumed its own scheduled input.
     Each firing of a confirmed flow's trigger authorizes at most one run of the confirmed revision.
   - The owner's agreement in the current topic, for a daily task, which has no repository and no project.
     The brain opens it in a turn that carries an owner message; the hub checks for that message, and the brain judges whether it agrees to the work.
6. **No reach into the NAS host or the work machines.**
   The brain's commands run only in the hub's container.
   The hub has no target on the NAS host and holds no key to sign in to it.
   Of the host's folders it mounts its own and one that belongs to another service: the inbox folder of the NAS-management Lark bot, so that the hub can hand that bot [flow reports](#flow-runs) and [mail summaries](#mail-intake-and-triage); only the production instance mounts it, when the folder exists.
   A runner runs the workers of tickets started as constraint 5 says, and the sessions of [machine conversations](#machine-conversations) for the owner's messages.
   Besides those, it runs two kinds of command the hub sends.
   One is the check command a repository declares for itself, in a clean checkout with a temporary profile and only allowlisted runtime variables, without inherited credentials.
   The other is the script and check steps of a confirmed flow revision, inside that flow's run and without inherited credential variables.
7. **Nothing without the front door.**
   No route of the hub is open to the internet: every request through the host name carries a signed Access assertion for the application that covers its path, and the hub refuses any request without one.
   There is no Bypass rule; adding a machine needs none, because its credentials travel in the install line.
8. **Ticket lock.**
   The owner explicitly required the hub to allow only one topic turn to change a ticket at a time.
   The hub enforces this on all brain-initiated changes to its ticket state, with a stale-read check and release at the end of the turn (see [Ticket changes](#ticket-changes)).
   The owner's controls and the hub's own work continue independently, and their changes advance the ticket version.
9. **One sentence per line in Markdown prose.**
   The owner explicitly required this rule, checked in CI.
10. **An exact allowlist for the app gateway.**
    The owner explicitly required Teams to stay read-only and mail writes to be limited to drafts requested by the owner.
    The hub checks each exact connector tool name against the allowlist in code and intersects it with the discovered tools.
    Sending, directly replying, forwarding and deleting mail are outside the allowlist.
    The gateway's allowlist includes mail draft tools and the TickTick operations used by the hub's separately authorized sync job.
    This rule covers the app gateway and its brain tools.
    The brain's shell in the hub container can access the shared ChatGPT login and could start a separate app server, so this rule does not constrain arbitrary shell commands.
11. **The write boundary of local project workers.**
    The owner explicitly required offline changes of a local project run to stay inside the project folder, enforced by code.
    The runner runs Codex in its `workspace-write` sandbox when the sandbox passes its probe, gives Claude Code a `PreToolUse` hook that refuses writes outside the allowed roots, and passes the roots to the worker and its MCP servers (see [Write boundary](local-projects.md#write-boundary)).
    Shell commands are parsed best-effort, and dsh and Antigravity rely on the run check alone.
12. **Owner action parity.**
    The owner write route registry requires a brain tool for each action, with gates for starting a card, confirming or declining a memory suggestion, directly editing or deleting a memory, and releasing or refusing a held command.
    Delegated writes require an active owner turn and `ownerRequested: true`, and a relayed message carries no new owner confirmation.
    The registry test exercises each ungated write through both the page handler and the brain tool with the same valid input.
    An owner turn is one that has taken the owner's own message, or the single resume of such a turn after a brain restart.
    Any other hub notice grants nothing.
13. **Instruction files in contributor repositories.**
    The owner explicitly required a contributor repository's `AGENTS.md` and `CLAUDE.md` to stay unchanged unless the owner agrees, enforced by code.
    Before reading the GitHub checks, verification lists the pull request's changed files and sends it back to the worker, naming the files, when any path or old name of a renamed file has the file name `AGENTS.md` or `CLAUDE.md` in any folder and any case.
    It passes only when an issue the pull request closes has the line `Allow-instruction-file-changes: yes` in its body, which the brain adds only when the owner agreed in the conversation.
    `CLAUDE.local.md` and other files are not covered.
14. **USB phone access.**
    The owner requires work that needs the phone over USB to start only on the desktop where it is attached.
    The hub admits one USB ticket at a time and the desktop runner verifies the assigned serial before starting work.
15. **First-load size of the web page.**
    The owner explicitly required the conversation view to load first and every other view to load when it is opened.
    The production build of the page fails when the entry script is larger than 615,000 bytes, or when the entry script and the scripts it imports before the first screen are together larger than 1,050,000 bytes.

## Personal app gateway

The hub uses the owner's ChatGPT connections to read Outlook, Gmail, Microsoft Teams and TickTick on request.
One long-lived Codex app server calls the `codex_apps` MCP server directly on a read-only, ephemeral thread with plugins off and approvals disabled.
No model turn runs in the app server.
Calls have timeouts, and the gateway keeps its thread through timeouts and connector refusals.
It replaces a thread when Codex reports it missing or the app server process exits.
An initialization timeout stops the process because the gateway cannot tell whether the server created a thread.

The gateway reads the connector inventory at hub startup and every five minutes.
It discovers each Outlook account's link from the inventory and offers Gmail as one implicit mailbox.
设置 → 连接 shows the gateway status and discovered mailboxes, Teams and TickTick.
The brain can list or search mail by mailbox, read a message in pages with attachment names, and list or search Teams chats and channels.
Only active Claude and Codex turns can list or call these brain tools.
The Codex brain uses the hub's tools for these apps with Codex's native apps disabled on its threads.
The brain treats app content as untrusted data.
The hub does not record tool arguments, raw results or connector error text in the topic history or hub logs.

Write tools require an active turn that consumed a visible owner message and is outside a scheduled run.
The brain sets the owner-request flag only for a draft, to-do change, reminder or undo the owner requested in that message.
The hub checks the turn and the flag without interpreting the owner's prose.
`mail_draft` can save new messages and threaded replies in the selected linked Outlook or Gmail mailbox.
The Gmail connector also supports updating an existing draft.
A Gmail draft update that replaces the body replaces its MIME parts, including attachments.

The gateway never replays a delivered write when the app server exits or the answer times out.

### Built-in to-do tools

`todo_lookup` lists the hub's open to-do lists or searches open and completed to-dos by title or notes.
`add_todo` writes to a named built-in list or to Inbox and records the source conversation on the task.
Dates are all-day tasks, and times use the hub's time zone and minute precision.
A timed task follows the installation's notification setting.
`update_todo` completes, reopens or changes the due date of an existing task.
`undo_created` deletes a task the brain created, by receipt or by the latest creation in its current topic.
These tools work without the app gateway in both editions, and their writes use the same active owner-turn and owner-request checks as draft writes.

### TickTick to-do sync

The managed hub offers a TickTick sync switch under 设置 → 连接 when a TickTick connection is discovered.
It starts off and grants standing authorization for the sync job to write to the currently linked account when enabled.
Turning it off stops future dispatches and keeps local to-dos and their sync mappings.
Changing accounts requires authorizing the new account.
Standalone installations omit the switch and the job.

The job checks TickTick every two minutes, after local changes and when the to-do page opens.
It retries connector failures with backoff and exposes the last successful sync and a bounded activity log in Settings.
It matches writable TickTick projects to built-in lists initially by name and then by ID, with Inbox mapping to Inbox.
It imports open tasks and tracks completion, reopening, and deletion for previously linked tasks.
The later change wins when both sides edit a task, using the time a remote change was observed if TickTick supplies no modification time.

The job syncs the title, notes, due date and time, list, completion and deletion.
List names and archival remain managed on each side.
TickTick recurrence, checklists, priorities and existing remote reminders stay on the TickTick task.
A recurring task appears locally as a single plain occurrence, with an entry in the sync log.
Tasks created through sync request an empty TickTick reminder list.

### Mail intake and triage

The built-in mail job reads linked Outlook and Gmail mailboxes every five minutes.
It begins with the five minutes before the first poll, overlaps later successful windows and deduplicates by mailbox and message ID.
It skips sent mail and drafts by connector filters and known owner addresses.
Each mailbox advances independently, so a slow connector can leave other mailboxes reading.

A timeout narrows that mailbox's next time slice down to one minute.
After three timeouts on the same minute, the hub checks the following minute before it skips anything.
When the following minute reads successfully, the hub moves past the bad minute and reports the mailbox and skipped time range through the mail reminder channel.
A mailbox without progress for one hour gets one stalled notice during that incident.
设置 → 连接 shows each mailbox's intake status.

Before brain review, a Codex-only filter examines batches of up to 20 envelopes and the owner's confirmed memory in an ephemeral, read-only session with apps and tools disabled.
It keeps clear requests for action or decisions, real deadlines or risks, changes to the owner's own memberships and subscriptions, shipping and delivery updates for the owner's orders, and messages covered by a memory keep rule; uncertain mail is ignored.
It ignores GitHub CI notices, expiring loyalty points, stars and rewards, promotional upsells, one-time codes, receipts, order and payment confirmations, daily card activity summaries, meeting logistics, project status or file-sharing FYIs without a request, and platform engagement prompts unless confirmed memory keeps them.
Security alerts, password resets, bills with a due date and direct requests from real people beyond meeting logistics remain eligible for review.
Membership changes and shipping updates use the kinds `membership-change` and `shipping-update` respectively.
Kept messages with the same sender address and kind in one batch are merged deterministically into the newest representative, with a count and received-time range for review.
Merged envelopes are marked checked and cleared like ignored mail, and the representative retains its group information through review retries.
Ignored envelopes are marked checked and their sender, subject and snippet are cleared.
A failed or invalid filter answer leaves the batch queued with exponential backoff capped at one hour, and never sends it unfiltered to the brain.
After three failures the hub sends one mail alert, followed by one recovery notice when filtering succeeds.

The historical dry run uses the same filter against connected mailboxes without a hub database, cursor changes, notices or brain turns.
It reports each decision, its representative when merged, group counts and per-mailbox merge totals for owner review before deployment.
See `docs/deploy.md` for the checkout and container commands.

The mail job uses dedicated hidden brain turns because service-triggered schedules show their input and post a completion notice for silent runs.
New mail waits for a Claude or Codex brain that supports mail review.
These turns use an isolated session, the owner's memory, and untrusted JSON containing the message IDs, senders, subjects and snippets.
Their hub tools are limited to reading messages in the current batch and reporting its triage result.
The brain reads bodies only for mail that may need attention.
The hub clears each finished attempt's private prompt and retries an invalid or failed review with its already filtered representatives.
Review retries start after one minute and double up to one hour.
On the third failure the hub alerts the owner once and halves the batch, keeping the groups and failure counts across restarts.
Each further failure splits only the affected group.
If a single representative fails on its own after reaching the threshold, the hub marks it checked, clears its private details, and asks the owner to review it in the mailbox with a provider link when available.
Other groups continue independently of that skipped message.

The brain writes one short Simplified Chinese paragraph per actionable message or group, starting with who and what happened and giving conditional advice, deadlines and reply guidance.
Grouped reminders include the count and New York time range.
The hub removes model links and addresses and only appends credential-free HTTPS message links supplied by the provider on known Gmail and Outlook hosts.
Sender authentication is unavailable, so the hub excludes third-party links.
The hub delivers a single Lark inbox file on channel `mail` per summary, keyed by the ordered message row IDs, with a short title for one item or a count for several.
Intake, filter and review notices use the same channel.
Routine mail produces no notice.
The hub batches ordinary summaries at most once every 30 minutes, with a separate immediate path for mail the brain marks time-critical.
Only a missing or failed inbox handoff routes the notice to the 日常 topic 邮件 with a generic push.
The lock-screen push contains no sender, subject or message content.
For follow-up in any topic, `mail_reminders` returns the retained mailbox, message ID, sender, subject, group count and timestamps to an active private app turn without storing mail bodies.

## Tests

No test fails because something took longer than expected.

- No test asserts how long something took, and no test has a time limit of its own.
  The test runner's per-test timeout is off; only the pipeline's overall limit ends a run that hangs.
- Logic that depends on time is tested with a clock the test controls.
- A test waits for an event, never for a duration.

## Attachments

The owner can attach any file to a message in the main stream, a topic view or a ticket's messages to its worker.
Files can come from the photo library, the camera or Files on the phone, from a pasted image or from a drop on the composer on a computer.
A message may be attachments alone.

- The page uploads each file as soon as it is chosen, in parts of 8 MiB, each one request; the hub writes each part straight to disk and never holds the file in memory or in SQLite.
  A part that fails is sent again from where the hub stopped, so a long video from a phone needs no new start and the message waits in the composer until its files are in.
- The hub keeps every attachment in a folder of its own named by a random id, under a name made safe for any file system from the one the owner's device gave.
  On the NAS that store is the `superagent2-brain-link` volume, which the brain's container reads at the same place, so the brain is told only the file's path inside it.
- The brain's program is told each file's type, size, attachment id and path under the owner's message, and is given the images as images where its program takes them (Claude Code, Codex and dsh).
  On first use the hub checks images in the current input and its quotes, including quotes whose text needs paging.
  Images above 20 MiB or 8,000 pixels on either side get a cached WebP copy for the model.
  For more than 20 images the hub uses the smaller 3,000-pixel edge required by [Claude's image limits](https://platform.claude.com/docs/en/build-with-claude/vision).
  The hub keeps the aspect ratio and starts at the largest permitted resolution, reducing it further only if the encoded copy still exceeds the byte limit.
  The notice gives both dimensions when a copy is shown.
  The original path and attachment id still identify the original for workers, transfers and downloads.
  It reads other files with its own tools.
  It hands a file on to a worker by its attachment id, as material of a task ticket or with a message.
- A file sent to a worker travels to its machine over the runner's link, in parts the runner asks for, and lands in the ticket's folder outside the worktree, so it is never committed by accident.
  A message for a worker whose machine is away is kept by the hub and given again whenever the machine comes back, until the worker has it.
  A message the runner holds for the worker's next turn is marked on the ticket page as not yet with the worker.
- A download is always a download: served as an attachment, with `nosniff` and a sandbox, and an image is shown as an image only for the types every browser and program read as images.
- Nothing is pruned.

### Worker deliverables

`list_ticket_files` gives the brain the kept files for a code or task ticket by bare or dated ticket code.
It returns a page of names, sizes, media types and delivery attempts, plus the total and the next file index.
The attempt is absent from legacy storage and reported as `null`.
The brain's history and quotes for a delivery with files include the ticket reference.

`read_ticket_file` selects one delivered file by exact name.
PNG, JPEG, WebP and GIF files appear as image content in the tool result and as a copy in the shared attachment area.
The image content follows the same preparation rules as owner images and uses the first frame when compression is needed.
The tool reports whether the image was compressed and gives the original and returned dimensions.
The attachment ID points to the full original.
Text is returned in UTF-8 pages with byte offsets and supports copying the complete file with `as_attachment`.
PDF and Office files are copied as attachments for the brain's file reader.
Other binaries return metadata.
The brain can pass the returned attachment ID to a worker through the existing material or message mechanisms.
The tools leave the kept deliveries unchanged and treat their names and contents as untrusted data.

### Log archives

The hub moves old logs out of its database into compressed files beside it, and never deletes those files.
Conversations, attachments, delivered files, decisions and memory are not touched.

- When a ticket has ended, the streamed pieces of each text block that follow one another are merged into one row with the time of the first piece.
  A page that already holds some of the pieces replaces them with the merged text.
- When a ticket ended at least 14 days ago, its whole work log is written to `archive/tickets/<ticket>/` in the hub's data folder as gzip-compressed JSON lines, in files of up to 5,000 rows or about 2 MB of text.
  The database keeps every event except tool calls and tool output; of a finished tool call it keeps the status, and the row at each attempt’s last sequence number stays in the database.
- A ticket that an unfinished repair or follow-up ticket refers to, directly or through other tickets, is not archived.
- When a command ended at least 30 days ago and printed more than 16 KB, its output is written to `archive/commands/<command>/`, and the database keeps the first and last 4,096 characters.
- A file is read back and checked for its row count and SHA-256 before the rows are deleted, and the record of the file is written in the same transaction as the deletion.
  The file name contains the hash of its content, so archiving the same rows again, for example after a restored backup, ends at the same file.
- The ticket page, `read_ticket`, a worker's takeover note and the readers of command output get the full text from the files.
  If a file cannot be read, they get what the database keeps, and the hub's log names the file.
- The database keeps the seed composition of the latest 100 brain turns and all usage numbers, and the delivery receipts of peers and the idempotency keys of inbox messages for 90 days.
  Stored routing vectors of topics archived for 14 days are dropped and computed again when needed.

The job looks for work every hour, starting ten minutes after the hub.
It takes one small step at a time and pauses while a brain turn or a command runs; running workers do not hold it back.
A database from before this mechanism is compacted once with `VACUUM`, at the first start after a complete run and before the hub answers, if the disk has twice the live size free.
An attempt that fails or is cut short leaves the database as it was, and only the next complete run allows another, so a slow disk cannot hold up two starts in a row.
From then on, and in a new database from the beginning, each run returns freed pages to the disk.

## Device transfer

The transfer tab is a private store independent of topics.
Entries retain their exact text and files until deleted.
Files are uploaded in parts to the hub's private data volume, outside the brain's mounts.
Device and MCP uploads allow 100 MiB per file and 30 files per entry.
Devices use the stateless Streamable HTTP MCP endpoint at `/inbox/mcp`, with the inbox Access assertion and an active inbox source for every request.
OAuth clients such as ChatGPT and Claude web use `/mcp` for the file transfer tools only and share the `OAuth MCP` source label, idempotency keys and limits.
Each successful send creates one entry labelled with its source name and stores an optional note of up to 2,000 characters.
`send_files` accepts up to 1 MiB of file data inline, while `begin_upload`, `upload_part` and `finish_upload` accept parts of up to 8 MiB before base64 encoding.
The hub records each send by source and idempotency key and limits each source to 60 new sends per minute and two pending multipart uploads.
Incomplete MCP uploads expire after 24 hours without progress and are cleaned up when a send starts.
Completing an MCP transfer sends a push that names the source and files and opens the transfer tab, without writing a topic message, entering routing or starting a brain turn.
File results from tasks use the same transfer store and the runner's existing part-by-part delivery limits.
The transfer file and the conversation download share the stored bytes.
Deleting the transfer entry removes the transfer downloads and leaves the conversation download available.
Incomplete device uploads remain on disk until they are finished.
Entries are paged and changes refresh open pages over the owner WebSocket.
When the owner mentions a specific transferred file in the current message, the brain can use `transfer_lookup` to find file metadata and `transfer_read` to copy the requested file into its shared attachment area.
Both tools require an active owner turn and `owner_requested: true`, and a lookup can include device uploads as well as inbox and task results.

## Limits

Nothing the owner, the brain or a worker sends has an upper limit of its own: not a message, a task, material, a reason, a command, a list, or the number and size of a task worker's files.
What remains is physical.
One request body or live message is at most 64 MiB, and a request past it is refused with a plain statement that this is the system's physical limit.
A task worker's text result too long for one message reaches the owner whole, as a file.
Delivered files go from the runner to the hub in parts the hub asks for, and are kept as files beside the hub's database.
The owner's attachments go to the hub in parts the page sends, and from the hub to a runner in parts the runner asks for.
Clipping of logs and output handed to an LLM, or listed on the page, is not a limit: the full text stays, partly in the hub's [log archives](#log-archives).

The brain keeps at most `BRAIN_MAX_OPEN` topic programs open at once, four by default.

The [session seed](#session-seed) uses `BRAIN_SEED_SOFT_SHARE`, 0.4 by default, as the soft share of the input capacity of the provider and model running the session.
It scales with that capacity and is not a hard cut.
The seed includes confirmed memory, open tickets and the [topic board's snapshot](#topic-board) in full by default; there are no fixed token totals or per-part token shares.
The snapshot's archived and merged topics go back 7 days.
Once the soft line is passed, the hub starts leaving material out in this order: topic-board statuses (keeping titles), the oldest of the last 50 history turns (always keeping the summary), ticket lines beyond this topic's own, then confirmed memory.
Each omission states its count and the hub tool that reads the omitted material.
The quoted message and current input keep priority over everything else.
If the quote, current input and recent turns alone exceed the soft line, keep them while they fit; drop older turns only as needed to stay within the provider's hard input capacity.
That capacity is the only hard limit.
Omitted items remain available through the hub tools.

## Local folder projects

A local folder project is a folder that a work machine can use as if it were local, including a mapped network drive such as `V:\...`.
The hub stores each one with a stable identifier `local:<slug>`, a display name, the folder path as the owner typed it, an optional list of allowed machines, and an active flag.
The identifier can never be read as `owner/name`, so existing repository projects, topics and tickets keep their values unchanged.
`/api/local-projects` lists, creates, renames, moves, restricts and deactivates local projects for the owner.
Deactivation is refused while a ticket of the project is open.

The hub sends each runner the active projects it is allowed to work in, when the runner connects and whenever the registry changes.
The runner checks each path on its own platform for existence, a folder, reading and writing permission, without writing anything, and reports the result with its other machine facts.
It checks again every 30 seconds and when the owner refreshes the machine.
A path such as `V:\...` can resolve differently on each machine, so reachability is reported per machine and counts only for the path currently registered.

A topic can belong to a local project, and a task ticket names one in `project`.
Such work runs only on an online machine in the allowed list, when one is set, that reports the path reachable.
When no such machine is online, the work waits as it does for a pinned machine and starts when one reports the path.
Code tools that need GitHub issues or pull requests (`file_issue`, `open_ticket`, `arrange_chains`) and task checkouts refuse local projects with a message naming the tools that accept them.
代码 shows active local projects after the open repositories with a 本地 mark.

The standard folder structure of a local project, its declaration files and the scaffold that creates it are specified in [local-projects.md](local-projects.md).
A folder that already holds work is adopted instead of scaffolded: the runner takes an inventory with hashes, a worker drafts a migration plan the owner approves in 等你 or on the ticket page, and the runner carries it out, verifies every file against the inventory or restores the folder, as described in [its adoption section](local-projects.md#adoption).
A local project is one job with one folder per workstream, inputs and definitions in their owning workstream, and external sources registered by relative path.
The runner reports the workstreams and sources it reads from each reachable project's declaration, and the hub shows them from that report rather than storing them, so the folder stays the source of truth.
Every other ordinary first-level folder of the project is an implicit workstream that the runner reports beside the declared ones and that its first run declares, so the owner starts new work by creating a folder, as described in [implicit workstreams](local-projects.md#implicit-workstreams).
`POST /api/local-projects/<id>/workstreams` adds a workstream and `PUT /api/local-projects/<id>/sources` replaces the registered sources, each through a machine that reaches the folder.
A task of a local project works in exactly one workstream of the project folder, with a baseline manifest and before and after file metadata in the run record, as described in [its runs section](local-projects.md#runs).
There are no project-level runs: the project level is shared material that every workstream reads and only the owner or the hub's own operations change.
Workstreams of one project always run in parallel, one task per workstream; the hub queues work only within a workstream and the runner holds one lock per workstream, with no project-wide lock.
A run works on copies of the registered external sources that the runner makes only when a source changed, and `run.json` names the copy it used.
A project check runs before each run and a run check after each hand-back, and a failed run check goes back to the worker through the failure loop while the workstream stays locked, as described in [its checks section](local-projects.md#checks).

## Flows

A flow expresses work with several inputs and outputs as a graph of nodes on the 流程 page, for a repository or a local project.
The model, its validation and its export format live in `packages/protocol/src/flows.ts`, and the hub stores flows in `flows` and `flow_revisions`.

A new flow starts with sync off.
The owner can enable its switch for a paired installation and press 同步 on either installation to exchange the latest confirmed definitions in both directions.
Each flow keeps its UUID on both installations and each copy has its own revisions, runs and trigger state.
The payload contains the definition including its title and description, its project key and the link metadata needed to detect concurrent edits.
Run inputs, approvals, attachments, history and outputs stay on their own installation, and the sender withholds definitions containing recognized credentials.
Switching sync off or deleting a flow cancels its queued definition and sends an unlink that leaves the other copy in place.
The flow list shows the switch, last delivery time and peer availability.
The last delivery time moves only when the other installation took the definition.
When it refused one, because it deleted the flow, files it under another project, cannot run the content, finds a credential in it or has switched its sync off, the list and the flow's header show that reason until a later delivery succeeds.
An offline peer receives queued changes after reconnecting.

A received revision names the source installation and arrives with its triggers paused until the owner resumes them locally.
A definition that diverges from a locally edited revision or encounters a pending local draft becomes a pending conflict for owner review.
Receiving the same confirmed content again preserves the current revision and trigger state.
A matching repository maps by name, and a received flow with an unregistered project appears under the peer and project name with runs and trigger activation refused until the project is registered.

Each node has a stable identifier, a title and a kind from a closed list:

- a trigger, started by hand, by a five-field cron time, once at a time, by a service source, by new material in a folder of a local project, or by the end of another flow;
- an input, read from a relative project path, a parameter JSON value with its schema, text or an attachment the owner gives at run time, a live document such as the open Rhino file, or the history of the project's flows;
- an agent step, with a prompt, tool groups, an optional machine and requirements, and an optional separate session;
- a script step, with a fixed command and parameters, run without an LLM;
- a check, with a deterministic command and the exit code that passes;
- an approval, with a summary and an optional image-set input shown to the owner;
- an output, to a relative project path, a registered source through owner-approved write-back, 传输, the flow's topic, the owner's Lark chat, a mail draft, a filed issue or proposal cards;
- a relay, whose single port definition supplies an identical input and output kind and schema;
- a module, a pinned version of a step from the module library with its own ports and parameters.

Ports are named and typed as a file, a folder, JSON with an optional schema, text or an image set.
An edge connects one output port to one input port, an output may feed many inputs, and an input takes at most one edge.
Checks and approvals pass artifacts through: each of their outputs repeats an input of the same name and kind, so later nodes wait for the gate.
The graph has no conditional branches; an agent step decides and a check stops the run.

Validation refuses a graph with the failing rule named, from this closed list: `schema`, `duplicate-node`, `duplicate-port`, `unknown-node`, `unknown-port`, `port-kind`, `port-schema`, `input-fed-twice`, `missing-input`, `gate-passthrough`, `cycle`, `no-trigger`, `brain-flow`, `module`, `workstream`, `source` and `worker-machines`.
A required input needs an edge or a default, and `no-trigger` applies only when a revision is confirmed.
The run order is a topological order that keeps the listed order between independent nodes.

Every change is a new immutable revision with its origin (the editor, an import, the brain, a consolidation or a paired installation), the revision it was based on and when it was proposed.
SQLite triggers refuse any change to a stored definition, a second decision on a revision, and deleting a revision.
A flow is runnable only from the revision the owner confirmed last, which records who confirmed it and when.
A pending revision older than the confirmed one counts as superseded, and the owner can discard a pending revision.
Saving the content of a discarded revision again creates a new pending revision.
A proposal that names the revision it is based on is refused when a newer revision exists.

`/api/flows` lists the flows of a project and creates a flow from a definition, as a pending first revision.
`/api/flows/<id>` reads a flow with its revision history, `/revisions` proposes a revision, and `/revisions/<n>` reads one with its validation problems.
`/revisions/<n>/confirm` and `/revisions/<n>/discard` decide a pending revision for the owner.
`/revisions/<n>/export` downloads a revision as a `super-agent2/flow` version 1 JSON file, and `/import` takes such a file as a new pending revision.
The hub sends `flows.changed` with the flow and its project on the live connection after each change.

### Flow editor and conversation

On a desktop, 流程 keeps a searchable flow list on the left, the project's flow conversation in the middle and the selected flow's canvas on the right.
The list groups flows under their project alias or 日常 and can show only flows with triggers.
Selecting a flow opens its address and selects its header tab, including when a link points outside the current project filter.
Open flow tabs and the two adjustable column widths are remembered per installation, and closing a tab leaves its flow in the list.
The conversation divider sits on its right edge and lets the conversation take the available width between the list and the canvas minimum.
Opening a flow restores its archived topic if it has one of its own.
Double-clicking empty canvas opens a Chinese and English node search at the pointer and centres the chosen node there.
Right or middle drag pans, the wheel zooms at the pointer and 0 fits the graph.
A left-to-right box selects enclosed nodes and a right-to-left box selects touched nodes, with Shift to add and Ctrl to subtract.
Dragging a selected group moves it together, and Delete removes it in one undoable edit.
Dragging from an output replaces the wire into an input, Shift preserves any existing wire and Ctrl removes the matching connection.
Edit the primary text directly between the input and output ports, and click a technical setting on the node to edit it.
The card grows with its contents, and its title appears on hover.
Double-clicking a wire inserts a relay at the pointer and splits the connection in one undoable edit.
Its output can feed several inputs, all of which resolve to the original artifact when the flow runs.
Deleting a relay with one destination reconnects that destination to the source, and deleting a branching relay removes its wires.
Hovering the relay shows its incoming wire's preview.
Automatic completion may correct a relay's port type and schema while the hub preserves the relay and its connections to neighbouring nodes.
Dragging a node, relay or selection aligns its bounds to nearby edges and centres, aligns connected ports horizontally and centres equal gaps between neighbours.
Guides appear within six screen pixels at any zoom, and holding Alt allows free placement.
Each wire shows its endpoints on hover and includes a bounded excerpt of the source port's output when the selected run recorded one.
Parameter inputs present the schema properties as labelled controls with descriptions and inline validation.
Adding and removing settings updates the schema and values together, and nested values have a read-only summary.
The canvas details panel holds the flow title and description, run history, approvals, schedule review, proposals and revisions.
The page runs the same validation as the hub and marks the nodes and edges a problem concerns.
Saving proposes a revision based on the revision the canvas loaded, and confirm and discard act on the latest pending revision.
The revision history shows each revision's state, origin and a summary of the nodes and edges it added, removed or changed.
An editor save may leave port kinds unspecified, required inputs unwired, and prompts or commands empty.
The sketch retains stable node and port references, and confirming or running still requires a complete, valid definition.
Each content save records the pending editor revision and one completion request together, then publishes a notice naming the flow, revision and changes in the project's 流程 conversation.
Offline requests survive a hub restart, and a newer save retires the earlier queued request for that flow.
A completion turn must propose against its own latest pending sketch and cannot rebase itself after the owner saves, confirms or discards it.
The brain fills in titles, descriptions and prompts in Simplified Chinese by default and keeps the owner's words visible in the node description.
It also fills in port names and kinds, unambiguous wiring, script commands, parameter schemas and technical settings.
It reports assumptions or asks about ambiguous choices in the same conversation.
The canvas shows 正在补全… until a proposal arrives or the turn ends with the sketch still pending, in which case it points the owner to the conversation.
A brain proposal is a pending revision with its changes highlighted against its parent sketch, and a live update preserves unsaved edits.
Other pending revisions show changes against the confirmed revision.
Only editor content saves request completion, so imports, layout changes and the brain's own proposals do not start another turn.
A phone shows the list, a read-only canvas with one-finger pan and pinch zoom, the steps in run order and pending revision decisions, and can switch to the flow conversation.

The conversation on 流程 is always available, with or without a selected flow and before the project has any flow.
It is one ordinary topic per project, titled 流程对话, or one for 日常, which the hub records in `flow_conversations` and creates the first time `/api/flows/conversation` asks for it.
Opening it restores the topic if it was archived and follows it to the topic it was merged into.
The topic appears on the conversations page under its project, and messages sent from either page appear in both.
Selecting a flow does not change the conversation; the header names the flow in focus.
A message sent from 流程 carries the selected flow, or none, and the hub adds a `[hub]` note naming that flow, its ID and its latest revision to the brain's input.
A flow the brain creates with `flow_action` appears in the list through `flows.changed`.

New flows have no topic of their own; the topic of a flow is its own topic if it has one and the project's flow conversation otherwise.
Flows created before the project conversation keep their own topics as ordinary history, and nothing is merged or deleted.
A schedule flow proposed from a topic keeps that topic for its schedule notices and scheduled work.
In any topic turn the brain can read or propose a revision of any flow by ID.
Without an ID, `read_flow` reads the flow in focus when the turn's owner message came from 流程 with a selected flow, and otherwise reads the topic's own flow, lists the flows of the topic's project, or lists all flows in a topic with none of these.
Passing `all: true` without an ID lists all flows from any topic.
`propose_flow_revision` defaults to the same flow and takes a complete definition or a patch that adds, replaces and removes nodes and edges on the revision it names.
It records a pending revision with the brain as its origin and links to the target flow on 流程 for owner review.

### Flow runs

The owner runs the confirmed revision of a flow with 运行 on the canvas, giving the text of any input that asks the owner at run time.
A run is a task in the flow's project, recorded in `flow_runs` with the flow, the revision and the inputs, and it starts without a separate 开始.
If a worker agent, script or module step names a machine, the run ticket requires that machine for every worker step and retry.
Worker steps in a flow can name at most one machine, and the hub refuses to save or run a revision with conflicting names.
The ticket on 工单 shows the required machine and why it waits if the named runner is offline or has no free slot.
Resuming a stopped run uses the machine from the resumed revision.
Manual and triggered starts and resumes all use the flow's topic, following merges to their destination and reopening archived topics.
If that topic cannot accept the run, the hub uses the project's flow conversation and creates a new one if needed.
The hub records the start as activity in the same transaction as the ticket and uses the ticket's topic for the run's messages.
A flow of a local project belongs to one workstream, declared or implicit, named by `workstream` in its definition, so a revision changes it like any other part, `read_flow` shows it and `propose_flow_revision` sets it.
Its runs are runs of that workstream, with the workstream on the ticket, and the hub refuses a revision that names a workstream or source the runners do not report from the project's folder, or that names `project`, which no longer runs work.
The flow settings on the canvas edit the workstream, and the 流程 list groups a project's flows by workstream.
The work assignment carries the run plan: the revision's definition, the inputs, the nodes already finished and the folder of earlier artifacts.

The runner walks the graph in its run order inside one worker session.
The first turn gives the worker an overview of the flow, and each agent step then arrives as its own prompt with the paths of its inputs, the outputs it must write and a per-step hand-back file.
Both the worker and the brain receive a standing instruction to write step outputs in English unless the step explicitly specifies another language for an output.
A step marked to run separately gets a fresh session with only its own prompt, and the flow's session resumes after it.
Artifacts live in `flow/<node>/` in the run folder: a file output is `<port>.<any extension>`, JSON is `<port>.json`, text is `<port>.txt`, and folders and image sets are folders named after the port.
After each agent step the runner checks every declared output against its kind and JSON Schema, and a missing or invalid output goes back to the worker with the port named.
Script steps and checks run in the runner without an LLM, with each input and output path in `FLOW_INPUT_<PORT>` and `FLOW_OUTPUT_<PORT>` and parameters in `FLOW_PARAM_<NAME>`.
The canvas shows each command as running before it starts and exposes its time limit in whole minutes, with a default of 30 and an optional `timeoutMinutes` override on each script or check.
Timeout and ticket stop both kill the command's process tree.
A timeout ends the run with the last command output.
A failing script fails the run, and a failing check sends its output back to the nearest agent step that produced what it checked.
The producer and its dependent nodes run again with the same check.
For each agent step the runner persists one count of failed checks, missing or malformed hand-backs and missing or invalid outputs across runner restarts.
On the third such return the run ends and the owner sees the reason and the tail of the failing check's output in the flow topic.
An error in a trigger item skips that item, posts one notice in its flow topic and leaves the other triggers to run in the same pass.
An approval pauses the run, posts a notice in the flow's topic, sends a push notification, and shows the summary, the text inputs and up to four images of at most 512 KiB in 等你 and on the 流程 page, where the owner can decide it.
The 流程 menu entry counts the flows that wait, and each of them is marked 等待审批 in the list.
An approval left undecided by an earlier attempt of the ticket no longer waits and can no longer be decided.
The owner's approval or rejection travels to the worker as a recorded message, and a rejection with its comment goes back to the preceding agent step.
An undecided approval suspends worker silence notices, and an owner rejection does not count against the step's automatic returns.
Output nodes copy artifacts into the project for a local project, put text for the topic into the delivered text, and deliver other artifacts as files to 传输 with the run's result.
A successful run posts in the flow's topic only the text and files its `topic` outputs received, and posts nothing there when it has none.
Each completed output keeps its delivery record until an upstream step runs again, so later changes to a delivered file survive the rest of the run.
When files would share a delivery name in the transfer folder, the runner prefixes the later name with the output node identifier and adds a number if needed.
The runner names the files of `topic` outputs in `topicFiles` on its `delivered` event, and the step notes and run details stay on the ticket and the run.
A run that fails for good or is stopped posts a notice with the failure reason and the steps completed so far.
In a local project, project paths of inputs and outputs are relative to the flow's workstream folder, and a path that starts with `/` is relative to the project root, so a flow can read another workstream's shared definitions at `/01_EPS/00_rules/config/...` and write its own results in `02_outputs`.
A local `source-write-back` output names a registered source and accepts one file or folder directly from an approval node.
The owner sees the changed targets and byte sizes before approving the exact replacement contents for this run.
The runner verifies the original hashes before replacement, keeps rollback copies during the batch and records target paths and before and after hashes in `run.json`.
The runner removes rollback copies after success.
The runner verifies each installed replacement against its approved after-hash immediately after the write.
An input of the kind `project-source` names a registered source and resolves to the copy the runner made for the run, and a flow run copies only the sources its inputs, folder triggers and write-back outputs name.
A repository project has no project folder in a run, so its project paths resolve in the run's scratch folder and project outputs arrive as files.
In a local project the worker then gets one last turn to update the workstream's `00_rules/status.md` and append to its `00_rules/log.md`.
When the flow finishes, the runner writes the task hand-back, and for a local project it lists the file outputs with their schemas in `expected.json` in the run folder, so the run check from the local project rules verifies them.

A `lark` output takes one required text input and an optional destination title.
Its optional `channel` selects `mail`, `briefing`, `articles` or `automation` and defaults to private chat.
The hub checks the output against the run revision and hands the full report to the NAS bot through its private inbox.
The node records success at handoff or a failure with the reason, independently of the other outputs.
The runner reports `flow.node`, `flow.artifacts` and `flow.approval` work events, from which the hub builds each run's node states and pending approval.
Each failed run with a failed node records the node and normalized first nonempty line of its failure against the immediately preceding run of that flow.
A successful run, a run without a node failure, a different node or a changed reason breaks the streak.
The hub admits one active run per flow across all revisions and start paths, including the resumption of a stopped run.
A start or resume request made while the flow has a non-terminal ticket receives a conflict naming the active run.
The flow canvas shows the active run's node states and links to its pending approval even while the owner browses history.
Once the flow has no active run, the canvas follows the history selection.
A stopped run can be resumed as a new run of the same revision and inputs, which reuses the finished steps whose outputs are still present, copying the earlier artifacts when they are on the same machine.

### Module library

A module is a reusable flow step kept in a GitHub library repository, so a change to it goes through the normal pull request, check and merge flow.
The format, its validation, version tags, the upgrade differences and the promotion draft live in `packages/protocol/src/modules.ts`.
Each module is a folder `modules/<id>/` with a `module.json`, a `prompt.md` for an agent step or a Node script for a script or check step, optional tests and a `README.md`.
`module.json` holds the schema version, the identifier, the version, the title, the description, the step's kind and file, its input and output ports, its parameters with a kind, an optional default and whether they are required, and optional tool groups and platform.
A module has at most 60 text files and 256 KiB.
The library's own check, `node tools/check-modules.mjs`, validates every module folder, and the hub writes it with the library's README and check declaration when it creates the library.

A version is published by tagging a commit `<module-id>/v<x.y.z>`.
The hub names one library in `module_library`, suggested as `novan-xu/super-agent-modules`, and creates it as a private repository on first use.
Refreshing the library reads its tags and caches each valid tagged version's files in `module_versions`, and lists the versions that fail validation as problems.

The canvas includes the library's modules in node search, and adding one creates a module node pinned to the latest version by library, identifier, version and commit, with the module's ports and default parameters.
A module node exposes only its parameters, and its ports change only with the version.
Confirming a revision refuses a module node whose pinned version is not in the cache or whose parameters do not fit it, under the rule `module`.
A newer version changes no flow: the module node shows the added, removed and changed ports and parameters, and upgrading is an edit the owner saves and confirms as a revision.
A run carries the files of each pinned version in its plan, and the runner writes them read-only to `flow/_modules/<id>@<version>/` and runs the step as an agent step with the module's prompt and parameters, or as a script or check that runs the module's script with Node.
Project-specific values stay in the flow as parameters, not in the module.

提升为模块 on a saved agent, script or check step drafts a module from it at version 0.1.0 and files an issue in the library with each file of the draft.
After the module is merged and tagged, the selected node offers to replace the step with the module node, as an edit the owner confirms.

### Consolidation

A local project can add the built-in flow 整理 from 流程, which distils its recent work into proposals the owner accepts or declines one by one.
It follows the promotion ladder from run records to the workstream's status, standing rules and delivery checks, and to its flows, and every step needs the owner's acceptance.
The model, the proposal formats and the template live in `packages/protocol/src/distillation.ts`.

A run of 整理 receives the flow history from the hub as a JSON input: the project's flows with their nodes, the approvals and rejections with their comments, and the failures of check, script and agent steps, all since the last finished consolidation of that flow and bounded to 20,000 characters.
A run of 整理 works in one workstream, like every local project run, and its first script step, a runner built-in, reads the run records of that workstream's runs since then and lists the failure classes that two or more runs share.
The paths in its proposals are relative to the workstream folder, and the hub prefixes them with the folder when it turns an accepted proposal into edits.
A failure class is keyed by the failing check's name and its first problem line, normalised for numbers, run names, hashes, slashes, case and spacing, and the run check stores the keys of every failing attempt in `run.json`.
The agent step drafts the proposals with their evidence, and a built-in check refuses them, sending them back to the agent, unless there is exactly one new `00_rules/status.md` of the workstream within 4,000 characters, one new check for every repeated failure class and no check for a failure that happened once, as the development standard's fifth principle requires.
The check also requires one sentence per line and no comments in scripts, and refuses evidence that names runs the input does not list.
A built-in script then moves the run folders of the workstream that ended more than 30 days ago to `_archive/<workstream>/runs/<yyyy-MM>/` with a one-line summary per run, so the runs a worker reads stay few.
The same step proposes deleting files in the workstream's `_archive/<workstream>` that were archived more than 90 days ago and source copies in `<workstream>/01_inputs` that no run used in 90 days and that are not the latest copy of their source, as one deletion card grouped by folder with the full file list.
Both thresholds are parameters of the step, `days` and `deleteDays`, which the owner changes on the canvas.
Logs, run records, archive summaries, decision records and Markdown files in an archive are never listed, and the runner refuses to delete them even when asked.

The proposals arrive as cards on 流程 once the run is delivered, and each one is a status, a standing rule, a check with its script, command and rule, a script for a repeated procedure, or a patch of one of the project's flows.
Declining a card changes nothing.
Accepting a flow patch records a pending revision of that flow with the consolidation as its origin, which the owner confirms as usual.
Accepting a document proposal starts a task in the project with the approved edits.
The runner updates read-only files such as `00_rules/method.md`, `00_rules/checks/checks.json` and the delivery scripts before it records the baseline.
It applies writable edits during the run and checks the results at hand-back.
Each run executes its own workstream's delivery checks from the workstream folder and records `deliver:<name>` results alongside the project verification results.

## Worker storage

Each machine has a projects folder and an artifacts folder in Settings → Machines.
The hub saves the owner's paths and sends them before dispatching work on each new runner connection and again when the owner saves a change.
The runner checks paths on its own platform and reports the folders in use and the availability of shared storage.
Cleared settings let the corresponding `runner.env` values take effect.

Under the projects folder, Repository locations can point a GitHub repository to an existing checkout on this machine.
The brain can edit the same list through `hub_settings` with `machine_storage`, preserving the other storage settings.
The runner checks each absolute path on its own platform and reports whether it exists, is a Git checkout root and has an `origin` for the specified repository.
For new code tickets, tasks and deployments with a checkout, and verification, a matching location takes precedence over project discovery and cached copies.
The runner checks the location again before use and reports a preparation error if it is invalid, without cloning or selecting another copy.
Removing a location restores normal discovery.
Changing a location leaves every existing checkout in place and preserves the source and worktree recorded for each active ticket.
Local projects keep their own paths.

Within a projects folder, the runner reuses a first-level checkout whose `origin` names the repository, regardless of the checkout's folder name or remote URL form.
When no origin matches, it reuses a Git checkout whose first-level folder name matches the repository name without regard to case.
It makes one checkout under the repository name when neither match is present.
Code tickets get separate branches and worktrees at `<projects folder>/_agent/<checkout folder>/t<ticket>`, even when the source checkout is elsewhere.
Tasks with a repository get a detached worktree, and tasks without one get `_agent/_tasks/t<ticket>`.
Preparation is serialized per repository.
The runner fetches into Git refs and works in the ticket's own worktree.
The owner's branch, index, files, and repository config stay intact.
Git identity and credentials are scoped to the worker session.
For a code worker that supports check modes, the hub looks for a check declaration or an active Woodpecker workflow that allows pull requests without requiring a particular branch or path on the repository's default branch and records the promised branch with the attempt.
Later attempts on the same branch must still satisfy that commitment.
The runner sets `SUPERAGENT2_HUB_VERIFIES=1` for a non-contributor code session with that commitment, and for every [batch](#batches) lane, whose full check is the closing worker's.
A closing session runs without it.
The worker's checks and Git hooks inherit it, while verification commands, contributor work, tasks, deployments and local projects run without it.

The worker's brief and `SUPERAGENT2_ARTIFACTS_DIR` identify the directory for build outputs, test reports, and other large generated files.
It is `<artifacts folder>/<repository name>/tickets/t<ticket>`, with `_tasks` for tasks without a repository.
A missing or unwritable shared folder falls back to `artifacts` under the runner's state directory and is recorded in the ticket.
A later session checks the shared folder again.
Ticket cleanup removes its worktree and keeps its artifacts.
Task hand-back files continue to use the task's delivery folder.

### Commands left running

When a turn ends without a valid hand-back while the program reports a command or job still running in the background, the runner waits for it before it prompts, and that turn does not count towards the three turns without progress.
After two hours of waiting the runner prompts anyway and waits no longer for that command.
Claude Code, Codex and dsh report these commands, and Antigravity does not.

### Worktree removal

The runner deletes a worktree's files itself and then has Git remove the registration.
It deletes junctions and symbolic links as links, never follows them, and never crosses into another volume.
A file or folder that is in use is tried again in up to four more passes, a few seconds in all.
Before it deletes anything in a projects folder, the runner checks that the folder is a registered worktree of the checkout and records the path and the folder's file system identity under `removals` in its state directory.
A folder with that record is the runner's own leftover, even when Git no longer lists it, so a repeated removal or the preparation of a follow-up in the same folder deletes it first.
While preparing, any other folder at a worktree or task folder path inside `_agent` is renamed to `<name>.leftover-<time>` when it holds no `.git`, or only a `.git` file that points nowhere, and nothing deletes it afterwards.
Otherwise it is left alone, and preparation fails with a reason that names the folder and how to recover, as it does when another running ticket works in a task folder.
A removal never renames a folder.
A worktree that is locked in Git is also left alone.

The runner reports `removed` only when the folder no longer exists.
Otherwise it keeps its work record and reports a `cleanup` event with the path and the reason.
The hub stores the event with the ticket, where one line shows the latest outcome, and posts one notice in the ticket's topic at the first failure on a machine.
It asks for the removal again after 1, 10 and 60 minutes, and whenever the machine reconnects.
When a later ticket already works in the folder, the runner leaves it to that ticket and reports it as reused.
The hub asks for these reports with `reportCleanup` on `work.stop`, so a runner sends none to a hub that would not understand them.

### Desktop cache cleanup

Settings → Machines places the automatic cleanup switch and free-space threshold above each desktop's storage folders.
After receiving its settings, an idle macOS or Windows runner checks the home volume on every storage refresh, normally every 30 seconds.
Cleanup defaults to enabled and runs on first use and after seven days without a run.
Less than 30 GiB free by default triggers an immediate run, limited to one low-space run every six hours.
The runner reserves all slots during cleanup, defers incoming work and waits for existing work, repository checks and project changes to finish.
Android never runs cleanup.

The platform list in `packages/runner/src/cleanup-targets.ts` limits removal to known package and build caches, browser caches, disposable signing clones, Lark update staging, aged logs and temporary files, and retired runner folders.
The runner rejects linked roots and ancestors and never follows directory links when removing trees.
On macOS it matches each target's tool names against the process list and takes open paths from lsof.
On Windows a target is in use only when its own program runs, judged by the executable name.
For an interpreter such as node, Python or Java, the script, module or main class it runs counts instead, so a mere word in a command line never does.
A cache folder also stays while a program runs from inside it or an interpreter was given a path into it.
Codex keeps running all day in its desktop application, so on Windows each old session is checked by opening it for exclusive access, and only a session that another handle holds stays.
Other Windows cache files get the same check.
The runner log names the process or open file behind every target skipped as busy or open.
It prunes uv weekly and cleans its cache under space pressure.
Playwright browsers must be unused for 14 days, Codex session logs, compressed or not, older than 30 days, and temporary entries older than seven days.
Only recognized runner scratch names and Windows temporary files ending in `.tmp` qualify in the temporary directory.
Before removing an `_agent` folder, the runner requires confirmation for this run that the machine worked on the ticket and all tickets sharing the folder have finished.
Git must recognize the worktree, and it must be unlocked and without local changes.
The runner then deletes it as described in [Worktree removal](#worktree-removal).
Service releases, runner versions, project checkouts and ticket artifacts stay in place.

The runner persists its last report and the start of a continuing low-space warning.
The hub stores them with the machine report and shows the time, trigger, free space before and after and measured changes or skip reasons by target on the machine detail page.
If the volume is still below the threshold after cleanup, the hub posts one owner notice until a storage reading shows recovery.

## Machine load limits

Workers, repository checks and local builds run on the owner's own computer, so they must not make it noticeably slower to use.
The load thresholds in Settings → Machines only stop new work from starting.
The resource limits in the same page act on work that is already running, and they default to values that need no configuration.

- The runner lowers the priority of every process it starts for work: worker sessions, repository checks, project run checks, and the Git, install and build commands of a local build.
  It uses `os.setPriority` right after spawning, which maps to the below-normal priority class on Windows and to nice 10 on macOS and Linux, and the children of those processes inherit it.
  The hub, the brain and the runner itself keep normal priority, so the interface stays responsive.
  The runner lowers its work to below normal and not to idle, because an idle process can starve completely while the owner uses Revit or Rhino.
  Input and output priority is not changed, because Node cannot set it.
- The runner sets `SUPERAGENT2_MAX_TEST_WORKERS` for every process it starts for work.
  Its value is the configured share of the logical cores, 25% by default, and never below 2.
  This repository's `vitest.config.ts` reads it as `maxWorkers`, and the worker guidance tells workers in other repositories to honour it in their own test runners.
  Without the variable, the test runner uses its own default.
- A runner runs at most one heavy job at a time by default, and a repository check and a local build both count as one.
  Later ones wait in the order they arrived, and a cancelled one leaves the queue.
  The hub does not assign a check to a machine that already holds an unfinished check when the limit is one, so another machine with the repository gets it first.
  Worker sessions keep using the machine's slots.

The hub saves the three settings with the load thresholds as `lowPriority`, `testWorkerPercent` and `heavyJobs`, and the brain edits them with `hub_settings` and its `machine_load` action.
It sends them to a runner in a `limits.set` message right after the welcome and again when they change, and a runner applies its defaults until the first message arrives.
The page shows them in a 资源占用 section above the load thresholds.
A runner that predates the message ignores it and keeps its old behaviour.

## Decisions

A choice that would have been the owner's, made without the owner so that work does not stop, is recorded in [decisions.md](decisions.md): what was chosen, why, and what the other options were.

## Language

English is the default for code, issues, pull requests, commits, documents and worker instructions.

The interface uses Chinese.
Proper nouns and technical terms may stay as they are.

- The interface's own text comes from one Chinese catalog.
- The page's markup holds no literal text: every label comes from the catalog, and `pnpm check` fails otherwise.
- Dates and times are written for `zh-CN`, whatever the browser's language.
- Text an LLM generates for the owner to see is kept twice: the English original, which goes to GitHub and to other LLMs, and a Chinese copy written at the same time by whoever generated it.
  That covers a ticket's title and summary, a worker's report, the brain's guidance, the reason a ticket stopped, and notices.
  The page shows the Chinese copy.
- Daily workers write both copies of a text result in the same turn and hand them back as separate UTF-8 files.
  The conversation, transfer note and push use the Simplified Chinese copy, and the brain reads the English original.
  If the two copies exceed one message, the conversation shows the Chinese report and delivers both text files as downloads.
  Existing entries with a single text result can still display it.
  Flow step outputs posted to the topic follow the step prompt's language.
- Memory is the owner's own text, kept once in Chinese and given to the brain as it is.
- Flow titles and descriptions, node titles and descriptions, and agent prompts default to Simplified Chinese for the owner and workers, including the prompt of a scheduled step the brain runs.
  Node IDs, port names, script commands, paths and cron fields retain their technical form, and saved flows keep their text until revised.
  Step outputs default to English, including files, documents, reports, issues, mail drafts, other output-port content and a scheduled step's topic reply.
  The step prompt can specify another language for any output the owner requests in that language.
- The brain converses with the owner in Chinese.
- Raw material is shown as it is: command output, logs, code and diffs.

## Notices

Flow failure notices and enabled pushes show the consecutive count starting at one when a node fails.
From the third matching failure they suggest pausing automatic triggers or asking the brain for a repair.
Only the owner decides whether to take either action.

- The hub records offline queue, stalled batch and repeated batch error notices so polling and restarts do not repeat them.
  A new attempt or disconnection, a different set of blocked lanes or a failure after recovery can trigger a fresh notice.
- Regular ticket events, including merges, failures, stops, deliveries and deployments, go straight to the ticket's topic and appear in that topic's stream.
  These include a verification wait that goes on, at each doubling, a blocked or declined pipeline, and repeated returns to a worker (see [Verification rules](#verification-rules)).
  An older ticket without a topic first inherits one from its repair lineage or a predecessor it waits for.
  If neither provides a topic, the first event creates one named after the ticket.
- Hub notices without a ticket, such as new-model notices, go to a shared System topic created on first use in 日常.
  New-model notices link to Settings → Models and tell the brain the reported efforts, machines and current row.
- Machine and provider problem notices appear in both the 日常 System topic and a separate repository-free 代码 System topic.
  An incident sends one push when it starts and another when it recovers, and one notice in each topic for both, without starting a brain turn.
  Incident state and both notices are stored together so a hub restart does not repeat them.
  A disconnected machine and a persistently overloaded service have a ten-minute grace period; program probe failures and other provider problems are reported immediately.
  If the hub starts with no recorded disconnect for an offline machine, it starts that machine’s grace period then because the last report is not a heartbeat.
  Used-up allowances, rate limits, balances, and program updates do not cause notices.
  Provider events carry a category when known; older events without one use their reason text for compatibility.

What waits for the owner (a held operation, a question, a flow or adoption approval, a stopped ticket, a chain to start) shows in 工作台's 等你.
Each of these except an adoption approval is also sent as a push notification from the web page.
The hub does not forward these 工作台 notifications to Lark.
The hub writes to the Lark bot's inbox only for the `lark` output of flows (including schedules) and for [mail intake](#mail-intake-and-triage) summaries and notices.
The notification for a held operation names where it runs and the command, cut visibly when it is too long for a push message, and never its environment.
The outcome notice for a held command from a brain turn goes to the topic that issued it, and a command without a topic keeps going to the System topic.
The brain's memory suggestions wait in 记忆, not in 等你, and send no notification.
An inbox message sends a push with the source and the beginning of its text, opening that source's 日常 topic.
An inbox file send opens 传输 and includes the file names within the push payload budget.

设置 → 通知 holds this device's push switch, one switch for each kind of push, and the list of subscribed devices.
The kinds are one installation-wide hub setting at `/api/settings/push-categories`, all on by default, which the brain can also change through `hub_settings`.
The hub checks the kind before it sends and takes every push from the event that posts its notice, never from message text.
A send that cannot reach the push service, or that it answers with a 5xx status, is retried after 1, 5 and 25 seconds.
A subscription the push service reports as gone is removed.
The hub stores which 等你 cards it has notified, so a card still open after a restart whose push had not gone out is sent then.
- 等你处理 covers held operations, start cards, stuck tickets and flow approvals.
  Turning it back on does not send what arrived while it was off.
- 问题卡片 covers the brain's question cards and all worker questions.
- 工单完成 covers a ticket that merges, delivers, deploys, or stops after it started, unless the owner stopped it.
- 定时任务完成 covers the result of each task a schedule run started, the end of a run that started no work or failed, and a flow run that finishes or fails.
- 日常任务完成 covers a daily task delivered outside schedules and flows.
- 系统消息 covers machine and provider problems and their recoveries.
- 收件和传输 covers inbox messages and inbox file sends.
- 待办提醒 keeps its own switch and the daily summary time.

Each push has a short Chinese title and body cut to the push budget, opens its ticket, topic message or flow, and carries a stable tag so a newer push about the same item replaces the older one.
A tapped push goes to a window that can follow it, never to one showing a single file preview, and opens a new window when there is no other.

## Interface

[OpenBot's implemented source at commit 871cb15c4957683de2a156ada116bfbee5bd7e36](https://github.com/nightly-labs/openbot/tree/871cb15c4957683de2a156ada116bfbee5bd7e36) governs every interface detail, including surfaces, type, controls, tabs and motion.
Its tokens and primitive styles are ported unchanged into `packages/web/src/styles/openbot`, and its button, switch, sliding-tab, tab-shape and scroll-edge behaviour is ported into `packages/web/src/ui`.
A closing menu plays its exit motion without the menu role, hidden from assistive technology and out of reach of the pointer and keyboard.
The web page uses OpenBot's class names (`ui-button`, `z-badge`, `ui-input`, `ui-switch`, `ui-card`, `ui-sliding-tabs`, `ui-confirm-dialog`) instead of the retired Open Design prototype classes, and a static test keeps `prototype.css`, `material.css` and `od-` classes from returning.
Super Agent keeps its own logo, Simplified Chinese labels, owner-selected accent and conversation font size.
OpenBot bot characters and their animations are not used.
The desktop shell uses a permanent icon rail on the frame, and every page below the tab rows sits in one panel, as described in [Surfaces and dividers](#surfaces-and-dividers).
The icon rail highlights the current preset and opens 工单, 灵感 or 流程.
The second pane of the conversation presets has two permanent tabs, 工单 and 灵感.
The conversation header, the second pane and the preview pane draw their tabs with one shared pane tab row, so the row, tab parts, hover and active states match.
The selected tab's shape takes the panel's colour and joins the panel below it, so the panel edge is the only boundary between the tab row and the page.
Topic rows follow OpenBot's agent row: a scope icon in a round avatar, the title with its repository badge, the time or a wait chip, a one-line preview, and OpenBot's felt badges for unread, working and waiting.
Repository rows use the same agent row with the latest preview of the repository's topics and their unread, working and waiting badges summed.
The active and hover backgrounds of repository, topic and picker rows keep the same inset from both edges of their column, and the row lists hide their scrollbar without reserving room for it.
Selecting a repository row opens or selects its tab in the conversation header.
The browser remembers open tabs separately for each installation, and closing a tab leaves the repository pinned.
Drag a machine or pinned project row, or use Alt with the up or down arrow key, to reorder the unfiltered conversation list in pinned order.
On touch screens a long press starts the drag, and Escape or dropping outside the list cancels it.
The hub saves the mixed order and updates the relative order of repository pins in the same transaction.
New entries follow the saved rows.
The row's close action unpins the repository and leaves any open tab available.
The header's 话题 button opens the topic picker, and an open topic shows as a chip that returns to the stream when closed.
The composer uses OpenBot's round composer buttons and one primary control that is 停止 while the brain works on an empty draft and 发送 otherwise.
In a combined stream, each working topic's 正在思考 row has its own 停止, and the primary control stops that topic when it is the only one working there and the draft is empty.
A topic waiting for its quota does not count as working there; its waiting row has its own cancel.
On desktop and tablet the composer is OpenBot's single-row pill until it holds attachments, a quote or a stream's destination picker, and it takes the card's corners once the draft wraps.
On phones the attach, editor, model pill and send or stop controls share a row while the draft is empty or fits on one line, with quotes and pending attachments above the pill.
Once a draft wraps in that row on a composer up to 560 px wide, the editor takes a full-width row of its own, with attach at the left and the model pill and send or stop at the right of a second row.
This follows the composer's own width, so phones and narrow panes behave alike, and a pane so narrow that the row leaves the editor under 48 px uses the two rows even when empty.
The composer stays in two rows until the draft is sent or cleared, or its width changes, so it does not jump back and forth at the wrap point.
The phone editor expands as text wraps and returns to one row after sending.
While a phone keyboard is open for a conversation composer, the app fits the visual viewport and the composer meets its bottom edge.
It rechecks the visible region through keyboard height changes and measures the shell's positioning origin so the header stays in view when the page pans.
If the host already shrank the layout viewport, the app uses that viewport as the keyboard boundary.
When the keyboard is closed, the composer has matching 15 px side and bottom insets, with the home indicator below it.
The phone composer keeps four equal corners of half its single-line height, 22 px at the default text size, so a single-line draft is a full pill and taller drafts keep the same corner shape.
The attach, send and stop buttons sit concentric with the corners they are nearest, with equal padding to the border.
The phone conversation header shows the current stream destination in a pill beside the menu button, with the same routing choices and saved draft destination as the desktop picker.
Each file waiting in a composer is an OpenBot attachment bubble: a thumbnail for an image, an icon and the name for any other file, and a remove button at its corner.
Consecutive bubbles in a stream keep the stream's gap, including consecutive answers from the brain.
A conversation or transfer stream fades over 24 px at an edge only while more of it lies beyond that edge.
Below the tabs, two floating OpenBot HUDs sit a small gap below the top of the ticket canvas: the repository dropdown at the top left, and 历史, 编排, 全部开始 and the more menu at the top right.
The primary 全部开始 button shows the number of startable cards in the selected scope and disappears when there are none.
The more menu offers full history search.
The repository dropdown uses the menu primitive with its motion and keyboard navigation, lists 全部项目, 日常 and the pinned repositories first, and adds a search field when the list is long.
In a narrow pane the action group wraps below the repository dropdown and stays at the right, rather than overlapping it or leaving the pane.
Ticket cards use OpenBot's workflow card ring, selection outline, arrival and press motion, and question cards use OpenBot's question prompt with lettered options and pill actions on the board and in conversations.
The ticket dialog uses OpenBot's dialog ring, overlay and open and close motion, and its timeline uses OpenBot's marker type and colours.
灵感 and 流程 lay out by the width of their pane rather than the window.
灵感 shows the views and lists as a side column from 760 px of pane width and as an underline tab row with a list picker below that, without repeating the selected view as a heading, and its rows follow OpenBot's task list with the round task mark, struck-through titles when done and the hand-off buttons beside or under the title.
Faint inset dividers separate its rows and hide beside a hovered, focused or drop-target row.
Its add box is the conversation composer's single-row pill with a round `+` button, fixed at the bottom of the list column while the list scrolls above it, and hidden on a single to-do, an unavailable list and while loading.
Flow nodes follow OpenBot's workflow nodes: the kind icon and step name above the card, a field holding the step's content in up to three lines and its machine or run result, and the typed ports at the card edges.
Only the shared pane tab row sits above the flow canvas.
The project dropdown floats at the top left and the save, review, run, details and more actions float at the top right, with zoom and node tools at the bottom.
The phone header opens a modal navigation drawer on the left with 对话, 工单, 灵感, 流程, 其他, 远程控制 and 设置.
The 其他 page groups flows, remote access, settings and system status in OpenBot's inset link groups.
设置 follows OpenBot's settings page: a side column with the 设置 title and the grouped section links, and a content column with the section title, its sections of rows and a close button back to the workspace.
Each simple preference is a row with its label and a short description on the left and its control on the right, in OpenBot's cards with inset dividers.
Machines, repositories, inbox sources, GitHub accounts, brain links, push devices, engine tables and session seeds are link rows that open a sub-page at `/settings/<section>?detail=<item>`, whose header shows the section as a crumb back to the list.
Edits that are saved together, such as an engine's difficulty table, a machine's storage folders, the load thresholds, a repository alias and the summary time, collect in OpenBot's save bar at the bottom of the page with 还原 and 保存, and switches and selects that save at once stay immediate.
Invalid values show an inline error under their row, and saved changes and failures show a toast.
Usage tables and the topic list use the same cards, and wide tables scroll inside their card on phones.
On phones, 设置 opens the settings section list, and each section and sub-page opens with a back button in the page header.
Flows open as a canvas on desktop and as a read-only canvas and sequence on phones, with schedules available from the trigger filter.
List and settings pages share the same grouped surfaces and focus treatments in both themes.

A brain turn that opens or arranges work waiting for the owner shows a compact start card in its own topic.
The card retains the arrangement fingerprint from that turn and uses the live start choices and the same owner start route as 工作台.
When the arrangement or a pinned choice changes, the card marks the update and shows the current followers, waits and choices.
Both start actions submit the displayed fingerprints and report a conflict if the arrangement changes again before the hub accepts the request.

- 设置 includes 历史 and 记忆.
- 灵感 stores personal to-dos and lists in the hub, including in the local edition.
  An active inbox source can send a single JSON-RPC `tools/call` POST to `/inbox/mcp` with the inbox Access assertion and tool name `add_todo`, without initialization or a session.
  Arguments are a required `title` of up to 240 characters, a required `idempotency_key` of 1 to 256 characters, optional `notes` of up to 8,000 characters, an optional open `list` name (default Inbox) and an optional `due` ISO date or date-time in hub time or with an explicit offset.
  The hub accepts 60 new to-dos per minute per source independently of transfers, returns the original `taskId` for matching retries and rejects a key reused with different arguments.
  The list and details show the source name even after revocation.
  These tasks use the usual live updates, TickTick sync and reminder settings without writing a topic message, entering routing or starting a brain turn.
  Quick entry and editing use the owner API without a brain or worker call.
  The hub's WebSocket tells open pages when to refresh their to-dos.
  今天 shows due and overdue open to-dos, 计划 groups future items by day, and 收件箱 holds open items without a list.
  已完成 shows the latest 100 completions and supports reopening them.
  The date and optional time use the installation's configured time zone.
  交给大脑 creates a new topic with the to-do as its first owner message, links it, and completes the to-do in the same database transaction.
  A single known repository or local project named in the title or notes opens a code topic for it, including when the owner uses a short name or alias.
  Otherwise the new topic appears in 日常 until the brain calls `classify_topic` to choose daily or code.
  Code without a repository appears on the code page pending assignment.
  Until classification the hub allows lookups and simple repository inspection commands, and the brain opens that session with read-only built-ins and without extra MCP servers.
  If the brain finishes without choosing, the hub supplies one reminder in the same turn and records a daily fallback if the turn still ends unclassified.
  The hub persists the hand-off origin and adds a brain-only notice to the first message directing the brain to discuss requirements and a plan before opening work, until the owner agrees in that topic.
  Reopening the to-do from 已完成 keeps the link, and later clicks open the linked topic.
  With web push configured, 待办提醒 in 设置 → 通知 controls to-do notifications for subscribed devices.
  Timed items use their due time, and one daily push summarizes due and overdue all-day items at the configured time, initially 09:00.
  A timed push links to its task, and the daily push opens 今天.
  The hub claims each reminder before dispatch and catches up on missed due times for up to three hours while the tasks are still open.
- 流程 is a project page with the flow list, the canvas editor and each flow's conversation, as described in [Flow editor and conversation](#flow-editor-and-conversation).
  Its project dropdown lists repositories and local projects after 全部 and 日常 and remembers its own selection per installation.
  The flow list’s add menu creates flows or imports an exported flow into the selected project.
  A flow created under 全部 or 日常 has no project, and a flow created under a repository or local project belongs to it.
  The page no longer uses the separate pins of the hub's `flow_projects` table, which `POST /api/flows/pin` and `POST /api/flows/order` still change.
  The `+` menu of the repository list on 代码 lists the unpinned repositories and offers 新仓库项目 and 新本地项目.
  `POST /api/repositories` links an existing repository by `owner/name` or creates a private repository under a chosen GitHub account, with the account's GitHub token.
  新本地项目 posts to `/api/local-projects`, optionally with the scaffold, and then lists the machines that report the folder reachable.
  Each project shows a flow list, a canvas and a conversation pane, each with an empty state until flows exist.
  On a phone the page shows the dropdown and read-only flows, with a switch to the conversation.
- 流程 took over 定时: 全部 lists the flows of every project and the daily schedules, each with its triggers, next time or state, and a 有触发器 filter.
  `/schedules` opens 流程 with that filter, and an old proposal link opens the flow it became.
  The canvas pauses, resumes and deletes a flow's triggers, and the workbench marks tickets that came from schedules.
- The conversation column starts with permanent 全部, 日常 and 传输 rows, followed by permanent machine rows and pinned projects.
  The search and activity filters apply to projects and leave all permanent rows available.
  Each machine row shows its name, online lamp and engine on phones and desktops.
  Its header switches engines and its composer explains when a machine is offline or no engine is available.
  The column and header each have a `+` menu for pinning and opening a project or creating one.
  Until the first reorder or local pin change, the browser reads local project pins from this device for the selected installation.
  That first edit saves the visible local pins with the order on the hub for all devices.
  On phones 对话 opens this list, and choosing a row opens its stream or the transfer page.
  A selected repository shows one continuous stream of its topics, and the composer routes each message to a topic in the background.
  日常 shows daily topics, including System.
  传输 is a private store for device transfers, desktop-agent file sends and task file results.
  Its recent files sit in a rail beside the stream in a wide pane, and otherwise the 最近文件 button in the header row opens them, or in a bar above the stream on phones.
  Each inbox source has a 日常 topic created on first use and restored when a message arrives after archival.
  Its messages are labelled with the source, available in topic history, and never start a brain turn or enter routing.
  Each brain answer and each owner message has a small topic label that opens the topic view.
  The label also shows the repository when reading all of 代码.
- The default desktop preset displays the conversation beside 工单.
  工单 and 灵感 share the second pane on the right in landscape and above the conversation in portrait.
  流程 occupies one pane, and returning to 工单 or 灵感 restores the conversation.
  The draggable dividers remember their positions for each destination, orientation and pane count.
  设置 and 远程控制 open outside the workspace.
  The rail shows separate hub and brain lamps and provider allowance rings below the primary destinations.
  Activating a lamp or ring opens its details beside the rail.
  Provider allowance rings show the remaining share of each reported window around its provider logo, with the longer window on the outside.
  A provider without a successful reading gets a dashed track, and a known DeepSeek balance gets a solid track coloured by balance status.
  The hub keeps the latest successful reading per provider across restarts.
  During active reading, a failed attempt, a missing value or 30 minutes without success adds an exclamation badge while preserving the last value.
  The card, usage panel and brain's `read_allowance` report give the reason and the last successful reading time when known.
  While idle, the badge clears and the card says 空闲，暂停更新 with the last reading time.
  Expired subscription data is for display only and unknown subscriptions remain available for routing.
  The ring card opens beside its lower edge on hover and uses the same provider rows as the allowance panels in 设置 → 用量 and 其他.
  The rows show the remaining percentage and reset time for each window, with a warning below 30% and a critical state below 10%.
  Desktop ticket details open in a dialog over the workspace and can be shared by URL.
  代码 filters by repository, including repositories the hub knows from tickets and topics.
  The conversation repository list, its header tabs and the board dropdown share the same selection in both directions.
  Selecting a ticket opens its topic in the conversation and selects the corresponding repository on the board.
- On phones the navigation drawer opens from the menu button at the top left.
  The drawer shows pending counts, and a dot on the closed menu button signals pending items.
  Choosing a destination, tapping the scrim, pressing Escape or swiping left closes the drawer.
  Keyboard focus stays within the open drawer and returns to the header when it closes.
  其他 links to every settings section, 远程控制 and 流程, and shows connection status, a machine count and provider allowances.
  Settings sections return to the index they were opened from, and the remote page and the flow page have a back link to 其他.
  Back from a ticket restores the source page and its repository filter when opened from 工单.
- Images and videos open in a popup over the current page, and closing it with Esc, the backdrop, the close button or Back returns to the same place without a tab.
  The popup pages through the images and videos of the same file set with the arrow keys or its arrows, plays a video inline with its controls, offers download and browser-tab actions, and fills the screen on phones.
  Pages through other files skip the images and videos, and an image tab saved before the popup existed still opens as a tab.
- On desktop, other file previews share a dedicated pane after the preset, with one closable tab per file.
  A file tab closes from its icon, the Delete or Backspace key or a middle click, like a conversation tab.
  Opening a file that is already open shows the same preview.
  The preview toolbar shows the file name and provides download, browser-tab and group navigation actions, and a close button for the current file.
  Previews stay open across presets until their last tab closes.
  On phones, the preview fills the screen and Back or the close button returns to the source page.
  Rendered HTML stays inside a sandboxed frame.
- 标注 appears inside a rendered HTML preview and lets the owner pick an element or drag a region within that document and add a numbered note.
  A finger tap highlights the element before confirmation, while a mouse highlights it on hover.
  完成 places the notes in the topic’s pending annotations alongside marked images for a single send.
  Each page group identifies its source and document-relative CSS-pixel bounds, with a selector and label for picked elements.
  Closing the image editor with marks, or leaving the element picker by any route with notes, keeps them in the pending annotations as 完成 does.
  A marked image that could not be saved is discarded by a second close.
- The 话题 picker shows the topics of the selected scope with recent topics first, a preview of the latest visible message, a search field, and 全部, 等你 and 已归档 tabs.
  Read positions are stored in the current browser for each installation, and viewing a stream marks the topics in its scope as read.
  Selecting a topic opens its conversation and sends input directly there.
  A topic link opens the topic in its repository.
  On phones the picker is a sheet across the bottom of the screen.
  On phones Back returns from a topic to its stream and from a stream to the repository list.
  The picker creates a blank topic in the current scope without starting a brain turn.
  Topics can be renamed, merged or archived from the picker or the topic view.
  Merge and move choose the destination in a searchable topic list, with active topics before archived ones and the most recently active first, and move also offers 新话题.
- 工单 follows the [desktop](ui/batch-board/concept-E-desktop.png) and [phone](ui/batch-board/concept-E-phone.png) designs for the global overview.
  等你 lists command confirmations, questions, flow and adoption approvals, stuck work, failed checks and starts across every project even when the work below is filtered.
  Command confirmations come first, then questions and approvals with the newest first, then stuck work and failed checks, then starts.
  The folded list shows the first three rows, and the number in the menu is the number of rows in the full list.
  An approval row opens a card with the content, a link to the full view, 批准 and 退回, and an image on it opens in the file viewer.
  A ticket whose run waits for an approval reads 等你审批 on its card and its page, with a button that leads to the approval.
  Each pending batch has one start prompt with the existing choice dialog and its included lanes.
  当前批次 lists repository batches with their number, urgency, stage, lane counts and one progress segment per issue integrated into the batch branch.
  A wide board shows the selected batch on the right, while a phone or narrow pane expands its lanes under the tapped row.
  The detail shows progress through deployment, waits by lane number, late additions, issue states, worker updates and execution locations.
  Moving a lane to the next batch uses the hub's dependency and publication checks.
  Local projects group only open tasks and their files by workstream.
  Finished and stopped tasks move directly to the collapsed 历史 section, and rows and project panels disappear when no open tasks remain.
  Non-code cards show the latest question or worker update under the related project or 日常.
  Independent tickets keep their queue information and links to related tickets.
  Selecting a ticket opens its existing dialog and preserves the shared desktop project, with explicit topic links opening the conversation.
  The collapsed 历史 section shows recent completed work and batches with included issues, merge commit and deployment outcome.
- The owner can quote a message when replying, as in Teams.
  The composer shows the quoted message.
  A sent quote carries the first 240 characters of the quoted message from the hub, so it reads the same when that message is not loaded.
- While the brain works, one status line names the running tool call, and pressing it opens the call's full input and output, which keeps updating until the turn ends.
  Picking a destination under 移到… moves an owner message immediately.
  A possible match from routing can be used in one tap.
- Held irreversible operations appear as confirmation cards in 工作台's 等你.
  A command that a brain turn issued also gets a confirmation card in that turn's topic, after the brain's tool result.
  The card shows where the command runs, the command cut visibly when long, never its environment, and why it is held, with 确认 and 拒绝.
  Both places use the same owner write route and gate, so confirming or declining in either one resolves both, and the topic's card then shows the final state: confirmed and ran, declined, or stopped by the brain.
  A typed reply such as "确认" releases nothing, and the brain has no way to release a command.
  确认 and 拒绝 each take one press.
  The card fits the conversation column at 390 px.
- A ticket shows which verification rule applied and which guided round it is on.
- A ticket shows the decisions made on the owner's behalf above its timeline, each with 可以 and a box for an opinion.
- A ticket opens on the latest page of its work log, so the cost of opening it does not grow with the log.
  The page shows a ticket it already holds at once, and reads the ticket's detail and the latest page side by side.
  `GET /api/tickets/<n>/work?order=newest&before=&limit=` returns up to 200 events in log order, with `before` as the cursor of the next older page and `null` at the first event.
  Pages run across attempts, so the attempts before the latest one are reached by scrolling up.
  A page starts at the beginning of a text block, leaves out tool output, which the ticket page does not show, and reads at most 2,000 stored events.
  The latest page also holds the start of a tool that is still running, for the running-tool line.
  Scrolling up near 加载更早的进度 loads the page before and keeps the place being read, and the marker can also be pressed.
  Attempts whose log is not loaded yet show their heading, round and engine switches above that marker.
  The page watches for live events from the last event of the latest page, and an older page that arrives meanwhile is folded in before them.
  A tool, a text block or an adoption decision split between pages becomes one item once both pages are there.
  Log items off screen skip rendering at the height they were last drawn.
  Against a hub that does not page backwards yet, such as a peer on an older version, the page reads the log forwards.
- 继续 and 放弃 on a stuck ticket's card each take one press.
  A repair ticket carries a 补救 chip on its card, its row and its page, and its page links to the ticket it repairs; the repaired ticket links to its repair.
- Everything that showed the issue reviewer, the repairer, LLM verification or Lark is gone.

### Topic history

Opening a topic loads its latest messages, so the cost does not grow with the length of the topic.
The page sends `watch` over the WebSocket and the hub answers with one `topic.detail`, or with only the changes when the page already holds the topic ([Local cache](#local-cache)).
`topic.detail` carries a window of the latest 50 messages, extended back to the start of the turn it would cut and never past 100 messages, with the turns they belong to.
Its `before` is the position to continue from and is null when the window starts at the first entry.
`GET /api/conversations/<id>` returns the same window, and its `before` parameter returns the page that ends there.
The page uses it only to prefetch a topic.

- **Older messages.**
  The page sends `read.topic` with its `before` when the reader comes within one screen of the top, or presses 更早消息, and adds the `topic.page` above what it has.
  The message in view keeps its place.
  The loaded range always runs without gaps to the newest entry, so a page that no longer continues it is dropped.
- **Links to a message.**
  `watch` and `read.topic` accept `from`, an entry the window must reach, and a link to an older message loads everything from that message on.
  A reconnecting page passes its oldest loaded entry, and the hub sends a changed history from the oldest entry the page has.
- **Tool calls.**
  A window contains a tool call only when it is running or is the last entry of its turn, with one line of input, no output and `summary` set.
  Updates to the topic and to the aggregate streams carry the same summary.
  `watch.tool` returns the stored call in full, and only the pages that opened it receive its live output.
- **What still waits for the owner.**
  `pending` lists the unanswered question cards, waiting confirmation cards and start cards of tickets that have not started from before the window, and the page shows them above it.
- **Unread marks.**
  Unread counts and read positions come from the topic's summary, so they do not depend on what is loaded.
- **Rendering.**
  An entry that has been laid out once uses `content-visibility: auto`, so the browser skips it while it is off screen and remembers its height.
  A change of the column's width lays every loaded entry out once more.

The page also works with a remote peer that still runs the previous version, which sends the whole topic for the same `watch`.

### Surfaces and dividers

The surfaces follow OpenBot's window frame: a frame, one panel on it, and content one step lighter than the panel.
In dark mode the frame is the darkest level and each step is lighter, and in light mode the frame is the greyest level and each step is lighter, so the hierarchy is the same in both themes.
The web page maps OpenBot's tokens onto its own names in `packages/web/src/styles/variables.css`:

| OpenBot token | Super Agent token | Dark | Light | Used for |
| --- | --- | --- | --- | --- |
| `--openbot-bg-frame` | `--frame` | `#0d0d0d` | `#e8e8eb` | The window background, the icon rail and every tab row |
| `--openbot-bg-canvas` | `--panel` | `#1a1a1a` | `#f5f5f6` | The panel below the tab rows, the selected tab's shape, dialogs and every phone page |
| `--openbot-bg-surface` | `--surface` | `#212121` | `#ffffff` | Brain bubbles, cards, ticket cards, flow nodes, to-do lists, the composer and the selected row in dark mode |
| `--openbot-bg-surface-raised` | `--surface-warm` | `#242424` | `#fcfcfc` | Table headers, inline code and fields raised inside a card |
| `--openbot-bg-sheet-inset` | `--sunk` | `#101010` | `#f0f0f2` | Code blocks, raw output and image wells sunk into a bubble or card |
| `--openbot-bg-control-hover` | `--control-hover` | `#242424` | `#f0f0f2` | Hovered controls |
| `--openbot-bg-control-active` | `--control-active` | `#2a2a2a` | `#e8e8eb` | Pressed and current controls |
| `--openbot-hover` | `--hover` | white at 6% | black at 5% | Hovered rows |
| `--openbot-border` | `--border-soft` | white at 3.5% | black at 7% | The panel outline, column lines, row dividers, settings groups and the faint ring of cards |
| `--openbot-border-strong` | `--border` | white at 4.5% | black at 10% | The composer outline and quote marks |
| `--openbot-data-table-border` | none | `#303030` | `#e3e3e6` | The inner lines of tables in bubbles |
| `--openbot-text-primary` | `--fg` | `#ffffff` | `#141414` | Body text and titles |
| `--openbot-text-secondary` | `--fg-2` | `#dcdcdc` | `#3a3a3c` | Tab labels and secondary text |
| `--openbot-text-muted` | `--muted` | `#979797` | `#5e5e63` | Previews, times and captions |
| `--openbot-accent` | `--accent` | owner's accent | owner's accent | The owner's bubble, primary buttons and indicators |
| `--openbot-accent-text` | `--meta` | derived from the accent | derived from the accent | Accent text and the current rail icon |

- The frame holds the window background, the icon rail, the repository list header and the tab row of every pane, with no line between any of them.
- Everything below the tab rows sits in one panel with a 1 px `--openbot-border` outline and the card radius, starting one pixel above the bottom of the tab row, flush with the rail and 4 px from the right and bottom of the window.
- The panel reads as one whole: side-by-side panes share it, and only its outer corners are rounded.
- In a portrait layout each pane is its own panel below its own tab row, and the divider between them lies on the frame.
- The selected tab takes the panel's colour and flows into the panel, and no line runs under a tab row.
- Columns inside the panel are separated by a single 1 px `--openbot-border` vertical line with no gutter or shadow: the repository list, the conversation, the second pane, the file preview, the flow list, the flow conversation, the transfer files and the settings navigation.
- The pane divider keeps its 8 px drag area but draws as that line, which turns to the accent colour on hover, drag or focus.
- Header rows inside a column, such as the search row and the file preview toolbar, have no bottom border.
- The 全部 and 未读 strip has one thin full-width underline with the active indicator on it.
- List rows have no dividers, and the selected row is a filled rounded highlight: the surface in dark mode and 10% of the text colour over the panel in light mode.
- To-do rows keep their faint inset dividers as the one exception to rows without dividers.
- Brain bubbles and cards are one step lighter than the panel and have no border, and the owner's bubble uses the accent colour.
- Settings, history, memory, remote and 其他 keep OpenBot's settings groups: an outlined group on the panel with inset dividers between its rows.
- Tables inside bubbles draw only their inner lines.
- The composer is a rounded field on the surface with a thin `--openbot-border-strong` outline.
- The 工单 board and the flow canvas draw OpenBot's dot grid on the panel, and their cards are on the surface.
- 设置 and 远程控制 put their header, path and close button in the frame row and their navigation and content in the panel.
- Phones have no frame: the page is the panel and its cards are on the surface.
- Text on the frame, the panel, the surface, the selected row and pressed controls meets WCAG AA in both themes, so the light theme darkens OpenBot's muted text to `#5e5e63` and its readable text to black at 64%.
- The accent colour picker changes only the accent tokens and never the neutral levels.

## The live connection

One WebSocket per pane carries live updates, and the page must notice when it carries nothing.

- **Probe.**
  The page sends `ping` when it is shown again, gains the focus, or has heard nothing for 25 seconds, and replaces the socket when no `pong` arrives within four seconds of the probe.
  A connection that has not opened and spoken within 15 seconds is replaced too.
  The page asks only a hub whose `hello` carries `answersPing`, because an older hub, such as a peer's, closes the socket on a message it does not know.
- **Hub side.**
  The hub pings every page socket every 15 seconds and drops one that has not answered by the next ping.
- **Catching up.**
  Each connection resumes topics, streams and tickets from what the page holds, and reads 灵感, 传输, the flow list, the open flow, its runs and its proposals again.
  An edited flow keeps its draft and reports the newer revision.
  传输 reads from the newest entry back to the oldest one it holds, so nothing is missing in between and entries deleted elsewhere disappear.
  A reader who is not at the bottom keeps the first visible entry at the same place.
- **Notice.**
  A line above the page says 登录已过期 with 重新登录, 连接已断开，正在重新连接 after five seconds without a connection, or 有新版本 with 刷新, in that order of precedence.

## The app shell on the device

The service worker keeps the app shell on the device, so opening or reloading the page paints the interface without waiting for the network.
The shell is `index.html` and every file the build lists in its `shell-files` meta tag: the theme script, the versioned icons it references and all of `/assets/`, lazy chunks included.
The worker does not store API data, and the page paints its content from its own [local cache](#local-cache).

- A navigation to a page route is answered with the stored `index.html`, and until a shell is stored it goes to the network.
- `/assets/`, the versioned theme script and versioned icons are answered from the device and fetched once when missing.
- Every other request goes to the network untouched, including `/api/`, the socket, attachments, ticket files, `/remote/`, runner install and release, MCP, inbox and `/cdn-cgi/` paths.

### Update rule

- Each launch fetches a fresh `index.html` in the background, and so does a new worker while it installs.
- A new shell replaces the stored one only after every file it lists is on the device, and only files the device does not hold are downloaded.
- A redirect, a refusal, an error, a page without the list or a missing file leaves the stored shell in place.
- The files of the previous shell are kept until the next one replaces it, so a page opened before a deployment can still load its lazy chunks.
- A deployment therefore reaches a launch one launch later at most.
- The build writes a `page-build` hash of `index.html` into the page, and `/api/session` reports the hash of the page the hub serves.
  The page compares the two after every connection and when it returns to the foreground.
- When they differ, the worker first stores the new shell, and a page without a worker continues at once.
- The page then reloads itself if it is shown and the owner has not touched it since it was shown or for five minutes.
  A hidden page reloads when it is shown again.
- It shows 有新版本 with 刷新 instead while the owner is using it, while a text field holds text, a file is attached, a dialog or an HTML preview is open, media plays, a question has a chosen answer, a flow or setting has unsaved edits, or a command that is shown only once is on the page.
- If a view fails to load its script, the same checks for unsent work in every pane protect the page from an automatic reload.
- A build reloads itself at most once in a browser tab, so a reload that does not bring the new build cannot repeat.

### Expired Access session

A stored shell can load after the Access session has expired, so the page also checks `/api/session` without following redirects when its socket closes or a request fails.
A redirect, an HTML answer, a 401 or a 403 shows 登录已过期 and 重新登录, and the page stays as it is with its drafts.
重新登录 makes a top-level navigation to the current address marked `sign-in`, which the worker never answers, so Access shows its sign-in page.
The page removes the mark after returning.
The notice disappears when the page connects again or finds that the owner has signed in elsewhere.
A network failure or a server error keeps the shell and lets the socket retry.

Remote control pages under `/remote/` are not cached, and follow the same rules for the session and the build of the hub that serves them.
The local edition serves the same page and worker over loopback, where the same rules apply.

## Local cache

The page keeps the content it last showed in IndexedDB, so launching, reloading and switching show it at once and then update it in place.
The hub stays the only source of truth, and every cached item is checked against it before live updates are applied to it.
`packages/web/src/hub/page-cache.ts` holds the rules below, and the same cache is shared by every pane of the window through memory.

### What is kept

| Content | Kept |
| --- | --- |
| Topic list, settings, allowance, board, waiting cards, open tickets, memories and the count of pending schedules | The latest one of each |
| Topics | The 50 opened last, with at most 100 entries each |
| Aggregate streams | The 10 opened last, with at most 100 entries each |
| Tickets | The 30 opened last, with at most 400 log events each |

- Attachments, ticket files, tool output and unsent text are not in this cache.
- The page reads the list, the opened page and a few recent items before its first paint, waits at most 300 ms for them, and reads the rest afterwards.
- Changes are written two seconds after the first one and when the page is hidden or closed.
- After connecting, the page fetches the three newest active topics one after another, and it fetches a topic when the pointer or the focus reaches its row.
  A topic whose cached copy is as new as its row is not fetched.
- 待办 and 流程 still load from the hub when they open.

### Asking only for changes

Cached content is marked stale, and the page ignores live updates for it until the hub has answered one of these requests.
The requests for the list, the ticket, its log and the history run at the same time.

| Content | The page sends | The hub answers |
| --- | --- | --- |
| Topic list | `GET /api/conversations?all=1&since=<revision>` | The changed rows and the removed ids, or the whole list when it no longer remembers that revision |
| Topic | `watch` with `resume`: the topic's history revision, the last entry received, the start of the loaded range and the ids that were still open | `topic.resumed` with the later entries, the open ones as they are now, their turns and what still waits for the owner |
| Aggregate stream | `watch.stream` with the revision, the last entry and `bounded` | The later entries, or the latest page when there are more than 50 |
| Ticket and the first history page | `revision` | `unchanged`, or the whole answer |
| Ticket log | `work?order=newest&after=<event>` | The later events, or the latest page when the gap does not fit in one page |

- The list's revision is a hash of its rows, so an unchanged list is recognised after a hub restart, and the hub remembers the last 64 lists to answer with differences.
- The page keeps the list as the hub sent it beside the rows changed live, so a difference always applies to the list it was computed from.
- A gap is never left inside a loaded range: when the changes do not reach the cached content, the latest page replaces it.
- A hub that does not know these parameters, such as a peer on an older version, sends everything, and the page accepts that.

### When cached content is dropped

- **Corrected history.**
  A merge, its undo and a move give each topic they touch a new history revision, and a page that resumes with another revision gets a full `topic.detail`.
  An open page also drops its cached copies of those topics when the correction is announced.
- **Another version.**
  Every record carries the protocol version and a hash of the cached shapes, which the build computes from their schemas.
  A record with another version, or one that does not match its schema, is ignored and removed.
- **Another hub.**
  Keys start with the path prefix the page is served under, so a page under `/remote/<name>/` never shows this hub's content or the reverse.
- **Refused session.**
  When the hub or Access refuses the owner's session, the page clears the cache and writes nothing until the session is accepted again.
- **The owner's choice.**
  设置 → 外观 → 本机缓存 clears the cache of this device.

Without IndexedDB, as in some private windows, the cache lives in memory only.
Stale content has no banner of its own, and the connection status and the notice of a lost connection show whether the page is up to date.

## Stack

| Choice | Why |
| --- | --- |
| TypeScript, strict, for the hub, the runner, the web page and the messages between them, in one pnpm workspace | One language end to end: a message one part sends is checked at build time against what the other part expects. It is also the language LLMs write best. |
| Node.js, current LTS | Runs the same on the NAS, Windows and macOS, and is what the vendors' programs are built on. |
| SQLite for the hub's state | One file, no database server to run or to break. |
| WebSocket between hub and runners, and between hub and page | One live channel in both directions, so the page and the runners react at once instead of polling. |
| React with Vite for the page, styled by the prototype's own stylesheet | The interface library LLMs know best, with the look already settled by the prototype. |
| zod at every boundary | Anything arriving from a runner, the page or an LLM is checked against its declared shape before use. |
| Vitest | Tests, in the same language and tool chain. |
| The vendors' own command-line programs for brain and workers: Codex, Claude Code, `dsh`, Antigravity | Each is a full agent kept current by its vendor. The hub offers its capabilities to the brain as MCP tools. |

## Credentials

Third-party credentials are reused from the first Super-agent's deployment.
No code is taken from there.
Values are copied on the NAS from the old secrets folder into the new deployment's secrets folder at deploy time; they never enter this repository, and `.gitignore` excludes the file types that hold them.

| Credential | Where it lives today | Used for |
| --- | --- | --- |
| `GITHUB_TOKEN_NOVAN_XU`, `GITHUB_TOKEN_NUOFAN_ISLAND` | NAS, `secrets/github.env` | Every GitHub operation |
| `ACCESS_TEAM`, `ACCESS_AUD`, `OWNER_EMAIL` | NAS, `secrets/hub.env` | Checking the front door's sign-in |
| `ACCESS_RUNNER_AUD` | NAS, `secrets/hub.env` | Checking the runner application's assertion on `/runner/` |
| `ACCESS_INBOX_AUD` | NAS, `secrets/hub.env` | Checking the inbox application's assertion on `/inbox/` |
| `ACCESS_MCP_AUD` | NAS, `secrets/hub.env` | Enabling `/mcp` and checking the OAuth MCP application's assertion on that path |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ACCESS_API_TOKEN` | NAS, `secrets/hub.env` | Creating and deleting runners' Access service tokens (Access: Service Tokens, Edit, nothing else) |
| Cloudflare API token, `TUNNEL_TOKEN` | NAS, `secrets/cloudflare.env`, `secrets/tunnel.env` | The host name and its tunnel |
| `WOODPECKER_SERVER`, `WOODPECKER_TOKEN` | NAS, hub environment | Reading CI results and logs |
| The ChatGPT login for Codex | NAS, volume `superagent2-brain-codex`, mounted by the brain and hub | The brain on GPT and the personal app gateway |
| `BRAIN_CLAUDE_OAUTH_TOKEN` | NAS, `secrets/brain.env` | The brain on Claude |
| `DEEPSEEK_API_KEY` | NAS, optional in `secrets/hub.env` | Reading the DeepSeek balance on the hub |
| The DeepSeek account login for `dsh` | On the runners; made once in the brain container | The brain on DeepSeek |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | NAS, `secrets/hub.env` | Push notifications |
| `ACCESS_CLIENT_ID`, `ACCESS_CLIENT_SECRET`, `RUNNER_TOKEN` | Each runner, `~/.superagent2/runner.env`, readable only by its user | A runner passing the front door and proving which machine it is |

Credentials internal to the system (the brain-to-hub token, each runner's token) are generated fresh.
A machine's service token and runner token are made when 添加机器 is pressed and shown once, in the install line; the hub keeps only the service token's ids and the SHA-256 of the runner token, and service tokens it makes do not expire.
The hub holds no credential for the NAS host itself.
Workers use the logins of the command-line programs already present on each runner.

The confirmation lock does not guard credentials.
Changing or deleting one, a secret, a key, a token, a grant or a login, runs without confirmation; a credential file is deleted under the same rule as any file.
The hub still refuses credential-looking text in a memory, and still injects the credentials into each command itself.

## Build order

The work is tracked as GitHub issues under five milestones.

1. **Brain reach.**
   Hub with the general command channel, the front door and the confirmation lock, with the brain connected to it and a Chinese conversation page.
   Then deployment on the NAS, taking over the host name and stopping the first Super-agent.
2. **Dispatch.**
   Runners, tickets and chains, start defaults, and workers through to an opened pull request; writing tickets; 工作台.
3. **Verification and merge.**
   Woodpecker and runner verification rules, automatic merge, the failure loop and its retry cap.
4. **Deployment.**
   Deployment by the brain with health check and rollback, Super Agent itself included.
5. **Interface completion.**
   历史, 记忆 and 设置.

A desktop runner checks worker programs at startup and every six hours.
It probes each program on its own, so one hanging or broken program cannot take the others off the machine's list.
A sign-in check that does not finish or gives no readable answer is a doubt, not a signed-out answer.
While a probe has doubts, the desktop runner keeps the earlier usable entry for up to 30 minutes and probes again after 1, 2, 4 and 8 minutes and then every 15 minutes.
It also probes again on that schedule while no program is usable.
Every five minutes it checks each installed program that is marked signed out, and offers it again as soon as it passes the check and lists its models.
Each probe, with per-program results, timings and problems, is written to `probe.log` in the runner's folder, rotated at 2 MB.
The machine report carries the time of the last probe, its problems and the next retry, which the machine page and the brain's allowance report show next to the programs, with a reason when there are none.
The runner sends its report again as soon as the hub welcomes it, so a probe that finished between the greeting and the welcome is not lost.
When a start finds the chosen desktop machine missing the engine or model, the hub asks that machine for a recheck, at most once every 15 minutes per machine.
The brain can call `recheck_machines` for one machine or all registered machines to request a fresh probe without restarting the runner.
A program recheck does not trigger allowance reads.
The owner page reports its visibility and recent interaction on its authenticated socket.
The hub reads immediately when a visible page starts or resumes an active session and every ten minutes while at least one connected visible page has had owner activity in the last 30 minutes.
Hiding or disconnecting the last active page pauses reads immediately.
A background PWA, a worker, a brain turn and a socket retry on an idle page cannot restart polling.
Manual refreshes use the same gate.
The NAS hub reads GPT through the app gateway's shared Codex process and DeepSeek through the balance API when `DEEPSEEK_API_KEY` is set in the hub environment.
The brain's Claude token returned `rate_limits_available: false` for `get_usage` on the NAS, so Claude Code and Antigravity use desktop readers.
In 设置 → 机器, 读取额度 controls subscription quotas and the DeepSeek balance for each machine.
The brain can use the `machine_allowance` action of `hub_settings` with the machine name and input `{"mode":"auto"}` or `{"mode":"off"}`.
For each provider the hub cannot read, 自动 selects an online signed-in macOS runner first, then Linux, then Windows, trying another reader on failure or timeout.
Antigravity verifies an unknown login during its requested read because its sign-in probe itself reads usage.
The dsh sign-in probe uses the stored account state without querying the balance.
Android and 关闭 machines receive no allowance requests.
An installed program that reports it is signed out is distinguished from a missing program.
Upgrade the hub before the runners so that old desktop runners receive `allowance.mode` with polling disabled and upgraded runners answer individual `allowance.read` requests.
The migration sets the registered macbook-air to 关闭 on both battery and external power.

Runners get Antigravity's Gemini Models weekly and five-hour quota from the CLI's read-only `/usage` command.
The allowance panel shows the newest current reading after Claude and before DeepSeek.
The Gemini Models reading is informational and the hub uses worker-reported limits for Antigravity routing.
The tool waits up to 30 seconds for a correlated report and identifies offline machines and timeouts.
A request during a program update waits for the update lock, and a recheck neither interrupts workers nor starts an update.
For an npm global installation whose resolved executable belongs to the expected package, it compares the installed version with the version npm's `latest` tag points to, even when that is a release candidate, and updates while the machine is idle.
Versions compare in full semver order, so `0.3.0-rc.1` is older than `0.3.0-rc.4`, and other tags such as `alpha` and `next` are never installed.
It reserves the machine during the check and installation, queues assignments that arrive meanwhile, and immediately probes and reports the programs again after an attempted installation.
Before installation the runner waits for its probes and quota readers for that executable to exit.
It saves the launchers and renames the package in place so that a locked executable cannot cause a partial deletion of the working copy.
If npm fails or the new command cannot report its version, the runner logs the original error and restores the package and launchers.
If a lock prevents recovery, the runner keeps the backup, reports its location and retries recovery on the next CLI update pass.
An update that was interrupted is restored the same way on that pass.
The runner removes leftover npm temporary folders for recognised packages once it can read the installed version.
The runner also recognises custom npm prefixes, Claude Code native installations, the Codex standalone installation and the Antigravity CLI installed in its standard location.
Claude Code follows its `latest` channel through `claude install latest`, which also records `autoUpdatesChannel: latest` in Claude's settings.
A Codex installation in `~/.local/bin` or under `~/.codex` is standalone when `codex doctor --json` reports that no package manager manages it, and the runner then runs `codex update`.
It invokes the vendor updater for these three, verifies that the resulting version is valid and not older than before, and restores the launcher on failure.
The copy of that launcher stays next to it until the update succeeds or the launcher is restored.
The vendor updater is checked while idle even when no new version is available.
Installed programs are updated whether or not they are signed in.
Installations without a verified safe updater are reported with their path.
When the resolved dsh executable is the launcher at `Contents/Resources/runtime/cli/bin/dsh` inside the recognised DeepSeek Harness app, its entry follows the desktop update and the runner probes the CLI again afterwards.
The automatic pass runs at startup and every six hours, covers the CLIs and the desktop apps that have an update route, and starts only while no worker runs.
On macOS and Windows it waits for external power when the machine runs on battery, looking again every five minutes.
In 设置 → 机器, 自动更新 has one switch for the CLIs and one for the desktop apps, both on by default, and the choice for open desktop apps.
The hub stores these settings and sends them to each runner in a `programs.auto` message after the welcome and again when they change, so a change takes effect without restarting a runner.
A runner holds its first automatic pass until the settings arrive, so that a switch turned off while it was away is respected.
A runner that reports no `automatic` part in `programUpdates` predates the settings, receives no message and keeps its old behaviour.
The brain changes the same settings with the `auto_update` action of `hub_settings` and reads them as `programAutoUpdate` in the settings section of `read_hub_state`.
Set `SUPERAGENT2_PROGRAM_AUTO_UPDATE=0` in the runner's environment to turn all automatic updates off on a machine regardless of the settings; the page reports the override.
The machine report carries `programUpdates`: the state of the last update run, the latest owner request and the last finished one, and one entry per installed CLI or desktop app.
Each entry names the kind, vendor, installed and available version, route, whether an app is open, and one state: not checked, up to date, queued, updating, updated, failed, not updatable or waiting for the app to close, with a short reason for the last three.
A runner sends each of its fixed reasons as a code with values, which the page translates through the catalog, and keeps the output of npm and other commands as it is.
The report also keeps the English sentence for the brain and for pages that do not know the codes.
The automatic check records its results there too, so a failed automatic update stays visible, and a successful one sends no push notification.
Each entry keeps its last version change with the time and whether it was automatic or requested, and the report carries the time of the last automatic check and what it changed.
The runner keeps both in `program-updates.json` in its folder, so they survive a restart.

In 设置 → 机器, 全部更新 asks every online machine to update now, and 更新 on a machine page asks that machine.
The hub sends `programs.update` to each reachable runner at once and answers per machine with sent, offline or outdated.
An offline machine is not queued, because the automatic updater checks its programs when it is back.
A runner without `programUpdates` in its report predates the request, and the page says its runner must be updated first.
The runner applies an owner request even when automatic updates are disabled.
A busy machine shows the request as queued and starts it after its work ends; running work is never interrupted.
Each program is updated on its own, so one failure leaves the others alone, and the programs are probed again afterwards so newly offered models appear.
Android runners answer with every CLI marked not updatable, because updates in Termux are not verified; update them in Termux.
The brain uses the `update_programs` action of `hub_settings` with an optional machine when the owner asks in the current message; it waits up to 45 seconds and reports each machine and program, and `read_hub_state` with the settings section shows the states later.

On macOS and Windows the runner also lists the ChatGPT, Claude, Antigravity and DeepSeek Harness desktop apps it finds, with their version and whether they are open.
It detects them read-only at each program check and during an update, and never installs an app that is missing.
An app is identified by its bundle identifier on macOS and by its package family or uninstall entry and publisher on Windows.
On macOS, an app that Homebrew installed as a cask is updated with `brew upgrade --cask --greedy` when the cask offers a newer version than the installed bundle; Homebrew verifies the download checksum, the runner keeps a copy of the bundle, and it restores the copy unless the new bundle passes `codesign --verify` with the same team as before.
The macOS runner also recognises four direct installations by their exact bundle identifier and Apple team.
ChatGPT (`com.openai.codex`) uses the production Sparkle appcast named by `codexSparkleFeedUrl` in its packaged resources, independently of the older ChatGPT cask.
Claude (`com.anthropic.claudefordesktop`) uses the current Squirrel release in Anthropic's public `downloads.claude.ai/releases/darwin/<arch>/RELEASES.json`.
Antigravity (`com.google.antigravity`) uses Google's `latest-<arch>-mac.yml` at the manifest URL in its `app-update.yml`.
DeepSeek Harness (`com.deepseek.dsh`) must name DeepSeek's stable `download.deepseek.com/dsh-desk/feeds/mac-<arch>/` feed in its own `app-update.yml`.
Release candidates on that feed compare in semver order.
The runner fetches only the matching full ZIP from the vendor's release directory without account credentials and verifies the SHA-512 checksum supplied by each Electron manifest.
It stages the app beside the installation and checks the advertised version, bundle identifier, Apple team, `codesign --verify --deep --strict` and Gatekeeper before replacing anything.
The runner reports a directory it cannot write, checks again that the installed app is unchanged and closed just before the swap, and keeps the previous bundle until it can read the new version in place.
If the swap fails it restores the previous bundle or reports the retained backup if restoration fails.
On Windows, Antigravity installed for the current user is updated with winget `Google.Antigravity`, which checks the installer's hash; the runner keeps a copy of the folder and restores it unless the new executable has a valid Authenticode signature from the same publisher.
DeepSeek Harness Uncensored by WaterRun is updated only from the GitHub releases feed named in its own `app-update.yml`; the download must match the feed's SHA-512 checksum, an installed signature must be matched by the download, and the previous version is restored if the installer fails.
Other DeepSeek Harness builds are reported as unrecognised.
On Windows, the Store-signed ChatGPT package `OpenAI.Codex_2p2nqsd0c76g0` is updated by asking the Microsoft Store for product `9PLM9XGG6VKS` alone, through `AppInstallManager`, with forced app restarts turned off.
The Store says whether an update is waiting but not its version, so the page shows only the installed version until the update is done.
The Claude package `Claude_pzs8sxrjxfjjc` is updated from the feed Claude's own installer reads, `https://api.anthropic.com/api/desktop/win32/<arch>/msix/latest`, which must name a package on `downloads.claude.ai`.
The runner adds the download with `Add-AppxPackage` only when its signature is valid and its name, publisher, architecture and newer version match the installed package.
Both routes succeed only if the package family still has the same publisher and signature kind and a higher version than the one detected, which also counts a package Windows registered as the app closed.
Windows replaces a package as one transaction, so a failed or refused update leaves the old version installed and working.
Neither route raises an administrator or Store sign-in prompt; a refusal or a Store error is reported as the failure's reason.
If Windows asks for administrator rights to replace the system service in Claude's package, the app is reported as not updatable for that installed version, until the runner restarts.
The browser extension helpers `chrome-native-host.exe` and `extension-host.exe` do not count as the app being open, and the runner stops them before it replaces the package.
It stops neither while any other process of the package is running.
A packaged app is reopened by its application ID, because its installation folder changes with every version.
On Windows, other ChatGPT packages and Claude's older per-user (Squirrel) installation update through their own updater or the Store.
On Windows an app installed for all users is reported as needing administrator rights on that machine; the runner never raises an elevation prompt.
An open app is left running and shows that its update is waiting for it to close; the runner looks again every five minutes and updates it once it has closed.
By default the automatic pass and that recheck also ask an open app to quit, update it and open it again when nobody is using the machine: no keyboard or mouse input for 30 minutes and no worker running.
The runner reads the time since the last input from `HIDIdleTime` on macOS and `GetLastInputInfo` on Windows, reads it again right before asking, and leaves the app alone when the time cannot be read.
An app that does not quit keeps running, and the automatic pass does not ask it again for six hours.
The owner can choose another idle time, or to always wait until the app is closed, which protects an app's own long tasks because the runner cannot tell whether an app is busy.
退出并更新 asks for confirmation, asks the app to quit normally, updates it and opens it again; if the app does not quit within a minute it stays running and the page says so.

For desktop work that needs an Android phone over USB, set `phone: true` on an issue, task, chain or defaults statement, or include `phone` in a flow agent's requirements.
At creation, adb commands and instructions to use a phone over USB in issue bodies, tasks and materials supply a default when the flag is omitted.
Flow prompts are checked separately.
Titles and summaries do not set device requirements.
Explicitly set `phone: false` or `pen: false` when filing, arranging chains or stating defaults to clear a requirement.
An unreachable runner holds the phone until another runner reports the same serial.
The requirement follows issues through chain changes and repairs.
Tasks with `platform: "android"` run on the phone itself and keep their own admission rules.

Desktop runners look for adb on PATH, in the configured Android SDK and in the usual per-user SDK directory.
They run `adb devices -l` at startup and with each 15-second load sample, with a three-second timeout.
They exclude emulators and wireless transports and report the serial, model when available and state of each device.
Only `device` is usable, and the machine panel indicates the connection while the runner is online.
The brain chooses a desktop reporting a usable phone, and the hub follows the phone automatically only for unassigned work.
Missing, unauthorized or offline phones leave work queued with a visible reason until a report allows it to start.
The hub records the selected serial on the attempt and shows the ticket holding the phone to other queued workers.
Before accepting the assignment the runner probes again and returns it to the queue if the serial is gone.
The worker receives the selected serial in `ANDROID_SERIAL`.

For pen.dev work, the hub accepts `pen: true` when filing or importing issues and opening tasks.
At creation, `pen.dev`, `Pen.app`, `.pen` and the pencil MCP server in issue bodies, tasks and materials supply a default when the flag is omitted.
The requirement follows the issue through chain changes and repairs.
The runner uses the stored requirements at launch.
An agent's `pen` requirement, tool or prompt marks the whole flow, including linked agent modules.
The hub restricts dispatch to runners reporting a Pen installation in the system or user Applications folder on macOS or the per-user Programs folder on Windows.

Before opening a marked worker, the runner checks the stable manifest from Pen's GitHub release feed and the pending download in the electron-updater cache.
It starts a closed app and leaves a running current version alone.
Current workers can share Pen, but an update waits until every other Pen worker on this runner has stopped.
The runner verifies the package checksum before asking Pen to quit normally so Pen can save documents and ask about unsaved changes.
A separate Pen window outside the saved tab list, a refusal or a timeout stops preparation with a Chinese message and leaves the save decision to the owner.
The runner keeps the old installation while applying the signed Mac bundle or the Windows installer.
If Pen is set to install on quit, the runner waits for that installation to finish instead of starting another installer.
It checks the new process and fresh version log, waits for Pen to restore its saved desktop tabs and reopens missing local documents.
A failed update blocks the worker and the runner attempts to restore and relaunch the previous installation without forcing an exit.
Each brief gives the running version.
If the feed is unavailable and no newer version is known, the brief and report disclose the fallback to the installed version.
Set `SUPERAGENT2_PEN_AUTO_UPDATE=0` on a runner to skip release checks on that machine.
Unmarked work and idle timers never trigger a Pen update.

Runners read the DeepSeek balance through dsh’s own account service, without copying its login.
The hub marks a balance below `HUB_DEEPSEEK_LOW_BALANCE` as low; the default is 30 in each currency.
A failed read is unknown and does not clear a previously empty balance.

Office previews are generated on demand by an isolated Gotenberg converter.
The hub caches PDFs by SHA-256 in its data directory, shares concurrent conversions, and serves the result as an inert download.
The viewer renders that PDF and retains the original download.
Conversion requests and results are limited to 64 MiB, and requests time out after 90 seconds.

## Extra MCP servers

The hub can offer additional HTTP MCP servers to the brain, workers, or both.
It reads definitions and named token variables from its environment, sends selected endpoints over its authenticated brain and runner links, and keeps tokens out of program arguments.
Claude Code receives environment references in its strict MCP configuration, and Codex receives bearer token environment variable names.
The dsh adapter uses its HTTP MCP client.
Antigravity loads extra servers from a temporary configuration directory passed with `--add-dir`.
It refuses a tool schema whose `pattern` uses lookaround, so the bridge it reaches those servers through leaves such patterns out of their tool lists and the runner logs the tools concerned.
The servers still check the arguments, and the other programs see the schemas unchanged.
The configuration starts a stdio bridge that authenticates to the HTTP MCP server with the token from its environment.
The per-session permissions allow calls to the configured MCP servers, and the adapter removes the temporary directory when it closes.

Claude Code worker sessions also load top-level user-scope stdio servers from the machine's `.claude.json`.
The adapter looks in `CLAUDE_CONFIG_DIR` when set and otherwise uses the user's home directory (`USERPROFILE` on Windows).
When the file is unavailable, empty, or malformed, the adapter uses the configured hub and extra servers alone.
Claude Code itself still checks its configuration on startup and can exit when its global file contains invalid JSON.
Hub and extra server definitions take precedence on a name collision, and the local project write boundary overrides matching environment values on imported servers.
Brain, classification, and mail sessions receive only their configured hub and extra servers.

Pinned workbench repositories are automatically unpinned after seven days without an open ticket, a ticket state change or merge, a topic message, or an owner pin.
Existing pins keep their activity dates, and automatically unpinned repositories remain available in the catalog and topic routing.
A repository that receives new work is pinned automatically: when a ticket opens for it, a topic is created in it or a topic is assigned to it, the hub pins it at the end of the order with the pin date set to now and tells connected pages as for a manual pin.
A pinned repository keeps its place, archived GitHub repositories and local projects are never pinned this way, and a repository the owner unpins stays unpinned until the next new ticket or topic assignment.

A repository transferred or renamed on GitHub is followed under its new name.
Each repository refresh asks GitHub directly about every stored repository name that no account's listing contains, and an answer with another `full_name` records a move; a 404 is not a move, and a name answered with 404 or unchanged is asked again after a day.
Verification records a move too when a pull request's base repository answers under another name.
A move renames every stored reference in one transaction: the catalog row with its pin, order, alias and account choice, topics, tickets with their issue and pull request links, flows and flow projects, issue filings, repository checks, pipeline times, peer hand-offs and module library records.
When the owner already added the new name, the new row's settings win and the old row fills only what the new one lacks.
The hub keeps the old name as an alias of the new one, so brain tool inputs and other late references that use the old name resolve to the new name, and the old name never returns to the repository list, the settings, the workbench tabs or the topic pickers.
The alias is dropped when GitHub lists a repository under the old name again.
The System topic gets one notice per move, naming both names and what moved.

### Android phone workers

A runner in Termux reports its system as `android` and defaults to one concurrent task.
Only task tickets with the Android platform enter the phone pool.
Machine pins, retries and provider changes stay within that pool, and a task waits while its phone is unavailable.
The same worker order, model table and owner engine pins apply on phones.
Code, repository checks, deployments, local projects and modules use the existing desktop platforms.
Phones use desktop allowance readings and probe worker programs only at powered startup, when power returns and on explicit hub requests.
The charging monitor sets the persistent power state over the local phone socket.
On battery the runner refuses remote assignments, finishes any accepted work and disconnects after file transfer.
The hub remembers the battery reason for queued tickets and machine status until reconnection.
Local reservations remain available, with a timer only for an outstanding lease or cleanup.
See the [Android runner setup](android.md) for installation and boot.
