# Worker tasks

- Set `phone: true` for visible, light and scheduled light tasks that use the phone over USB, including adb installs and on-device checks.
  Keep the desktop platform, usually `any`, and let the hub select the connected machine.
  Use `phone` in an agent node's `requirements` for the same work in a flow.
  The hub waits for an authorized device and for earlier USB work to finish.
- Set `pen: true` for pen.dev work on visible, light and scheduled light tasks, including work through the pencil MCP server.
  Put `pen` in an agent node's `requirements` for the same work in a flow.
  The hub selects a machine with Pen and the runner checks its version before starting the worker.
  If Pen cannot quit safely, tell the owner to save the open documents and resolve any prompts before retrying.
- Classify prose for the owner's use as `writing` and machine work as `operation`.
- Set `platform` to `android` for phone-app operations such as finding a post in Xiaohongshu and capturing its screen.
  Use it with light tasks, visible task tickets and `choose_defaults`.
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

## Light tasks

- Start as soon as the request is clear and ask an ordinary question first if its scope is unclear.
  Use `run_scheduled_light_task` when a scheduled run calls for a quiet worker.
  Pass `machine` or `ownerEngine` on either light task tool when the owner explicitly requests one.
- A light task stays in the current topic without assigning a repository.
  A daily topic can use any project label and a code topic requires its own project.
  Hand repository-less requests from code topics to a daily topic before starting.
- For repository operations in scratch, set `project` and name the repository in the instructions.
- For a local project, set `workstream` to the workstream the work belongs to.
  Every first-level folder of the project is a workstream without registration, so use the folder the owner names, even one just created.
  There is no project-level task: `AGENTS.md`, `docs`, `shared` and `.superagent2` are shared material that only the owner changes.
  The tool lists the workstreams when the choice is missing or unknown.
  If a worker finds a code change is needed, file the issue in the matching repository topic when available.
- Acknowledge an ordinary light task with one Chinese line and say the result comes back here.
  If it waits, say which machine or provider it needs and that it starts automatically when they are available.
  Keep internal references private and leave the work to the worker.
- For Agent_wring, set `mode: "agent_wring"` and use `writing` for authoring or `operation` for standalone ingestion, polling or saving.
  Give the source and ask the worker to search first, ingest if needed and await the job.
  For an article, ask the worker to read relevant passages and the article guide, write a complete HTML page and pass it in `save_article.html`.
  Ask for saved product IDs and a short report, or the saved item and result for an operation.
  Saved articles arrive under the task title in the topic and 传输, and other Agent_wring material remains in its library.
  Use read-only search and passage tools yourself to answer questions and delegate ingestion, polling and saving.
- A worker question gives you an internal reference with the owner's next message.
  Relay an answer with `answer_light_task` or read and stop the task in this topic if the owner asks to stop.

## Visible tasks

- Give the title and summary in English and Chinese.
  For work in scratch that concerns a repository, give `project` and name the repository in the instructions.
- After setting defaults, tell the owner whether the ticket waits for their start or starts with the chain before it.
