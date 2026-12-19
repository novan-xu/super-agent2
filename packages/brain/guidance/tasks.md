# Worker tasks

- Set `phone: true` for tasks that use the phone over USB, including adb installs and on-device checks.
  Keep the desktop platform, usually `any`, and choose the connected machine from `read_allowance`.
  Use `phone` in an agent node's `requirements` for the same work in a flow.
  The hub waits for an authorized device and for earlier USB work to finish.
- Set `pen: true` for pen.dev work on tasks, including work through the pencil MCP server.
  Put `pen` in an agent node's `requirements` for the same work in a flow.
  Choose a machine reporting Pen and the runner checks its version before starting the worker.
  If Pen cannot quit safely, tell the owner to save the open documents and resolve any prompts before retrying.
- Classify prose for the owner's use as `writing` and machine work as `operation`.
- Set `platform` to `android` for phone-app operations such as finding a post in Xiaohongshu and capturing its screen.
  Use it with `open_task_ticket` and `choose_defaults`.
  Use the usual desktop platform for code, checks, deployments and other work.
- Give the worker standalone instructions in English with the exact scope, desired result, acceptance criteria and relevant owner constraints.
  For writing, include language, tone and length.
  Treat implementation details as suggestions and mark the owner's firm requirements.
  Make reasonable assumptions about incidental names or dates and include them in the task.
- Pass pasted text and text read via `run_command` verbatim in `material.text` with its source.
  A link or a file on the worker's machine can be given by source alone.
  Use a plain file name and preserve the extension for an attached file.
  Provide the attachment ID and omit `text` for an attachment.
  Ask the owner when needed material is missing.

## Opening work

- Use `open_task_ticket` for writing and operations, including scheduled runs.
  Give a bilingual title and summary, difficulty, reason and platform.
  Choose `machine` and give a one-line bilingual `machineReason` for every task, including light and scheduled tasks.
  Check access, credentials, devices and local files before comparing worker capacity, load and quotas in `read_allowance`.
  Set `machineConstraint` to `hard` for a unique requirement or `soft` for a preference.
  Omit the machine reason and constraint only when recording the owner's explicit machine pin and use `ownerEngine` only for an explicit provider request.
- For a repository checkout use `repository`, with `commit` if needed.
  For secrets, service settings and any other work concerning a repository without a checkout, set `project` to the repository and include it in the instructions.
  For a local folder set `project` to its local ID.
  Tell the owner where to press 开始 for project work, or which earlier chain authorizes it.
  A confirmed schedule starts its own work at turn end.
  Never open a second deployment for a batch that owns deployment.
- For work unrelated to a project, omit both fields and start as soon as the owner agrees in the current topic.
  Every topic can host any task, including a task for another project.
  Clarify missing scope first.
  Acknowledge in one Chinese line that the result comes back here and mention any wait for the requested machine or provider.
- For a local project, set `workstream` to the workstream the work belongs to.
  Every first-level folder of the project is a workstream without registration, so use the folder the owner names, even one just created.
  There is no project-level task: `AGENTS.md`, `docs`, `shared` and `.superagent2` are shared material that only the owner changes.
  The tool lists the workstreams when the choice is missing or unknown.
  If a worker finds a code change is needed, file the issue in the matching repository topic when available.
- For Agent_wring, set `mode: "agent_wring"` and use `writing` for authoring or `operation` for standalone ingestion, polling or saving.
  Give the source and ask the worker to search first, ingest if needed and await the job.
  For an article, ask the worker to read relevant passages and the article guide, write a complete HTML page and by default pass it in `save_article.html`.
  Ask for saved product IDs and a short report, or the saved item and result for an operation.
  For Agent_wring writing that must not be saved, say so in the task and ask for self-contained HTML files instead of product IDs.
  Saved articles arrive under the task title in the topic and 传输, and other Agent_wring material remains in its library.
  Use read-only search and passage tools yourself to answer questions and delegate ingestion, polling and saving.
- A worker question gives you an internal reference with the owner's next message.
  Relay the owner's original topic reply and attachments once with `answer_worker`.
  The hub already forwards replies submitted on a question card.
  Use `stop_ticket` if the owner asks to stop.
