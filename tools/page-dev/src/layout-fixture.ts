import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { storeTopic, type Hub, type HubOptions } from "@super-agent2/hub";
import { AttachmentUpload, defaultModuleLibrary, type ModuleManifest, moduleNode, deletionGroups, distilFlowDefinition, type DistilProposal, scheduleDefinition, type FlowDefinition, type FlowGraph, type MachineReport, nextTodoDay, protocolVersion, type ScheduleFields, startingEngineTable, todoDay } from "@super-agent2/protocol";
import type { WorkEvent } from "@super-agent2/protocol";
import { demoTargetName } from "./harness.js";

export interface LayoutFixture {
  readonly ticket: number;
  readonly replyTicket: number;
  readonly adoption: number;
  readonly approval: number;
  readonly blocked: number;
  readonly codeTopic: string;
  readonly longTopic: { readonly id: string; readonly messages: number; readonly early: string };
  readonly legacyScheduleProposals: readonly string[];
  readonly startCard: number;
  readonly previewName: string;
  readonly deliveredPreview: { readonly html: string; readonly image: string; readonly notes: string };
  readonly todoDetail: string;
  readonly graphs: readonly (readonly number[])[];
}

export function tickTickLayoutFixture(): NonNullable<HubOptions["tickTickGateway"]> {
  const readOnly = async () => { throw new Error("TickTick fixture is read-only"); };
  return {
    connected: () => true,
    account: () => "page-dev-ticktick",
    session: () => ({
      projects: async () => [{ id: "inbox", name: "Inbox" }],
      open: async () => [],
      task: async () => null,
      createProject: readOnly,
      create: readOnly,
      update: readOnly,
      remove: readOnly,
    }),
  };
}

const repositories = [
  "demo/garden-notes",
  "demo/plant-log",
  "demo/seed-exchange",
  "demo/weather-station",
  "demo/community-notices",
  "demo/a-repository-with-a-long-name-for-layout-testing",
] as const;
const catalog = [...Array.from({ length: 31 }, (_, index) => `demo/catalog-repository-${String(index + 1).padStart(2, "0")}`), "demo/a-catalog-repository-with-a-long-name-for-menu-layout-testing"];
const paragraph = "这份笔记记录了花园的工作安排、每周的维护计划以及需要在下一次会议上讨论的事项。";
const ownerMessage = `${paragraph} https://example.com/${"long-unbroken-path-".repeat(12)}`;
const previewName = `garden-notes-${"weekly-maintenance-and-work-schedule-".repeat(3)}preview.html`;
const deliveredPreview = { html: "greenhouse-schedule.html", image: "greenhouse-cover.png", notes: "greenhouse-notes.txt" };
const recordId = "GreenhouseMaintenanceRecord".repeat(4);
const recordUrl = `https://example.com/records/${recordId}`;
export const interimReply = "巡检记录已核对，正在安排复查。";
export const finalReply = "灌溉系统的检查安排在明天上午。温室北区已完成浇水，复查时会核对水压和各区域的灌溉记录。";
const markdown = [
  "## 本周维护计划",
  paragraph.repeat(3),
  ['```mermaid', 'flowchart LR', 'A[Collect] --> B[Review] --> C[Publish] --> D[Archive]', 'click A "javascript:document.body.dataset.unsafe=1"', '```'].join("\n"),
  ['```svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 40" onload="document.body.dataset.unsafe=1"><script>document.body.dataset.unsafe=1</script><circle cx="150" cy="20" r="18" fill="green"/></svg>', '```'].join("\n"),
  ["```mermaid", "invalid diagram", "```"].join("\n"),
  `- **Record:** \`${recordId}\`\n- **Link:** ${recordUrl}`,
  ["```text", `garden schedule --section ${"greenhouse-north-".repeat(9)}`, "```"].join("\n"),
  [
    "| 工作 | 负责区域 | 当周进度 | 下周计划 | 参考文档 |",
    "| --- | --- | --- | --- | --- |",
    `| 浇水 | 温室北区 | 已完成 | 检查灌溉系统 ${paragraph} | ${recordId} |`,
  ].join("\n"),
].join("\n\n");

function previewHtml(icon: Buffer): string {
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>花园工作计划</title>
<style>
body { font-family: system-ui; margin: 2rem; }
img:not([hidden]) { display: block; max-width: 100%; height: auto; }
#schedule-status { display: none; }
body:has(#afternoon[open]) #schedule-status { display: block; }
#maintenance:target { background: lightgreen; }
</style>
<h1>花园工作计划</h1>
<details name="schedule" id="morning" open><summary>上午</summary><p>检查水压</p></details>
<details name="schedule" id="afternoon"><summary>下午</summary><p>记录灌溉情况</p></details>
<p id="schedule-status">下午计划</p>
<input type="radio" name="area" id="north"><label for="north">温室北区</label>
<input type="radio" name="area" id="south"><label for="south">温室南区</label>
<p><a href="#maintenance">查看维护记录</a></p>
<p id="maintenance">${paragraph.repeat(4)}</p>
<img src="data:image/png;base64,${icon.toString("base64")}" width="1600" height="1600" alt="Super Agent">
<img id="network-image" src="/icons/icon-192.png?preview-resource" alt="" hidden>
<script>document.body.dataset.previewScript = 'ran';</script>
</html>`;
}

function seedPreviewDelivery(hub: Hub, ticket: number, topics: readonly string[], icon: Buffer, at: number): void {
  const insert = hub.database.connection.prepare("INSERT INTO ticket_files (ticket_id, name, size, media_type, data) VALUES (?, ?, ?, ?, ?)");
  const fixtures = [
    [deliveredPreview.html, "text/html", Buffer.from(previewHtml(icon))],
    [deliveredPreview.image, "image/png", icon],
    [deliveredPreview.notes, "text/plain", Buffer.from(`本周温室维护记录\n\n${paragraph}\n`)],
  ] as const;
  const files = fixtures.map(([name, mediaType, data]) => {
    insert.run(ticket, name, data.length, mediaType, data);
    return { name, size: data.length, mediaType };
  });
  const title = { en: "Greenhouse maintenance notes", zh: "温室维护记录" };
  const notes = "已整理本周温室维护记录。";
  for (const topic of topics) hub.conversations.writeDelivery(topic, { ticket, title, text: notes, prompt: "", files });
  const progress = ["北区苗床", "南区苗床", "温室灌溉", "工具房"].map((area, index) =>
    ({ kind: "text", block: `progress-${index}`, delta: `已核对${area}的维护记录。${paragraph}` }) satisfies WorkEvent);
  const events = [...progress, { kind: "delivered", text: notes, files, report: title } satisfies WorkEvent];
  const record = hub.database.connection.prepare("INSERT INTO ticket_work_events (ticket_id, attempt, seq, at, event) VALUES (?, 1, ?, ?, ?)");
  events.forEach((event, index) => record.run(ticket, index + 1, at, JSON.stringify(event)));
}

function seedAdoption(hub: Hub, topic: string, now: number): number {
  const title = { en: "Adopt Peony garden as a local project", zh: "接管文件夹为本地项目：牡丹园" };
  const ticket = hub.tickets.open({
    form: "task", directDelivery: "transfer", kind: "operation", repository: null, project: "local:peony-garden", issues: [], title,
    summary: { en: "Inventory, migration plan, owner approval and verified move of V:\Garden\Peony", zh: "清点、迁移计划、主人批准并校验移动：V:\Garden\Peony" },
    conversation: topic, task: { task: title.en, materials: [] },
  });
  hub.tickets.change((writes) => writes.move(ticket.id, "working"));
  const claude = startingEngineTable.claude.standard;
  const moves = [
    ["2026-10 苗床照片/北区.jpg", "01_苗床/01_inputs/2026-10-01_photos/北区.jpg"],
    ["2026-10 苗床照片/南区.jpg", "01_苗床/01_inputs/2026-10-01_photos/南区.jpg"],
    ["灌溉参数.json", "02_灌溉/00_rules/config/irrigation.json"],
    ["脚本/watering.py", "02_灌溉/00_rules/tools/watering.py"],
    ["输出/2026-10-15 浇水表.xlsx", "_archive/02_灌溉/outputs/2026-10-15/watering.xlsx"],
    ["种植图.dwg", "01_苗床/01_inputs/2026-09-20_layout/planting.dwg"],
  ];
  const events: WorkEvent[] = [
    { kind: "phase", phase: "prepared", detail: "Took the inventory of V:\Garden\Peony: 9 file(s), 186 MB, changing nothing" },
    { kind: "text", block: "plan", delta: "已读完文件夹里的计划、工作记录和参数文件，按两条工作线起草了迁移计划。" },
    {
      kind: "adoption.plan", id: randomUUID(), project: "local:peony-garden",
      counts: { files: 9, bytes: 195_035_136, moved: 6, unchanged: 0, replaced: 2, deleted: 1, deletedBytes: 48_234_496, documents: 3 },
      plan: {
        summary: { en: "Two workstreams, nursery beds and irrigation; the plan file becomes the status and method, and a stray backup is deleted.", zh: "分成苗床和灌溉两条工作线；原计划文件拆成状态和方法文档，删除一个多余的备份。" },
        workstreams: [{ id: "beds", name: "苗床", path: "01_苗床" }, { id: "irrigation", name: "灌溉", path: "02_灌溉" }],
        moves: moves.map(([from, to]) => ({ from: from!, to: to! })),
        replaced: [
          { from: "计划.md", into: ["01_苗床/00_rules/status.md", "01_苗床/00_rules/method.md"], reason: "计划里写着进度和做法" },
          { from: "工作记录.txt", into: ["02_灌溉/00_rules/log.md"], reason: "旧工作记录改写成工作线日志" },
        ],
        deletions: [{ path: "种植图.dwg.bak", reason: "AutoCAD 自动生成的旧备份，与种植图.dwg 重复" }],
        documents: [
          { path: "AGENTS.md", from: ["计划.md"], content: "项目背景和工作线说明" },
          { path: "02_灌溉/00_rules/config/irrigation.schema.json", from: ["灌溉参数.json"], content: "灌溉参数的结构" },
          { path: "02_灌溉/00_rules/method.md", from: ["工作记录.txt"], content: "浇水表的生成方法" },
        ],
        sources: [{ name: "site-model", path: "../园区模型.3dm", kind: "file" }],
        absolutePaths: [{ file: "计划.md", found: "C:\Users\owner\Garden", replacement: "../" }],
      },
    },
  ];
  hub.database.connection.prepare("INSERT INTO ticket_attempts (ticket_id, attempt, machine, engine, model, effort, state, created_at, started_at, last_seq) VALUES (?, 1, 'mac-mini', 'claude', ?, ?, 'running', ?, ?, ?)")
    .run(ticket.id, claude.model, claude.effort, now, now, events.length);
  const insert = hub.database.connection.prepare("INSERT INTO ticket_work_events (ticket_id, attempt, seq, at, event) VALUES (?, 1, ?, ?, ?)");
  events.forEach((event, index) => insert.run(ticket.id, index + 1, now, JSON.stringify(event)));
  return ticket.id;
}

async function seedTransfer(url: string, icon: Buffer): Promise<void> {
  const request = async (path: string, method: string, body: string, type = "application/json") => {
    const response = await fetch(url + path, { method, headers: { origin: url, "content-type": type }, body });
    if (!response.ok) throw new Error(`Seeding ${path} failed with HTTP ${response.status}: ${await response.text()}`);
    return response;
  };
  const html = previewHtml(icon);
  const created = await request("/api/transfer/files", "POST", JSON.stringify({ name: previewName, size: Buffer.byteLength(html), mediaType: "text/html" }));
  const { attachment } = AttachmentUpload.parse(await created.json());
  const uploaded = await request(`/api/transfer/files/${attachment.id}/upload?offset=0`, "PUT", html, "application/octet-stream");
  await uploaded.body?.cancel();
  const sent = await request("/api/transfer", "POST", JSON.stringify({ text: paragraph.repeat(3), device: "desktop", files: [attachment.id] }));
  await sent.body?.cancel();
}

function seedFlows(hub: Hub, project: string, destination: string, icon: Buffer): number {
  const confirmed: FlowGraph = {
    nodes: [
      { id: "start", kind: "trigger", title: "每周一早上", trigger: { type: "cron", cron: "0 8 * * 1" } },
      { id: "logs", kind: "input", title: "传感器记录", source: { type: "project-path", path: "01_inputs/2026-11-01_sensor-logs" }, outputs: [{ name: "logs", kind: "folder" }] },
      { id: "limits", kind: "input", title: "报警阈值", source: { type: "parameters", schema: { type: "object", properties: { humidity: { type: "number", title: "湿度上限", description: "超过此百分比时报警。", minimum: 0, maximum: 100 } } }, value: { humidity: 85 } }, outputs: [{ name: "limits", kind: "json", schema: { type: "object" } }] },
      {
        id: "analyze", kind: "agent", title: "分析一周数据", prompt: "Summarize the week's sensor logs against the limits and draw the charts.",
        inputs: [{ name: "logs", kind: "folder" }, { name: "limits", kind: "json" }],
        outputs: [{ name: "report", kind: "file" }, { name: "charts", kind: "images" }, { name: "summary", kind: "text" }],
      },
      { id: "render", kind: "script", title: "生成 PDF", command: "python reports/00_rules/tools/render_pdf.py", inputs: [{ name: "report", kind: "file" }], outputs: [{ name: "pdf", kind: "file" }] },
      { id: "verify", kind: "check", title: "检查 PDF", command: "python reports/00_rules/checks/check_pdf.py", pass: { exitCode: 0 }, inputs: [{ name: "pdf", kind: "file" }], outputs: [{ name: "pdf", kind: "file" }] },
      { id: "review", kind: "approval", title: "确认图表", summary: "Check the charts before the report goes out.", images: "charts", inputs: [{ name: "charts", kind: "images" }, { name: "summary", kind: "text" }], outputs: [{ name: "summary", kind: "text" }] },
      { id: "deliver", kind: "output", title: "交付周报", destination: { type: "project-path", path: "02_outputs/weekly-report.pdf" }, inputs: [{ name: "pdf", kind: "file" }] },
    ],
    edges: [
      { from: { node: "logs", port: "logs" }, to: { node: "analyze", port: "logs" } },
      { from: { node: "limits", port: "limits" }, to: { node: "analyze", port: "limits" } },
      { from: { node: "analyze", port: "report" }, to: { node: "render", port: "report" } },
      { from: { node: "render", port: "pdf" }, to: { node: "verify", port: "pdf" } },
      { from: { node: "verify", port: "pdf" }, to: { node: "deliver", port: "pdf" } },
      { from: { node: "analyze", port: "charts" }, to: { node: "review", port: "charts" } },
      { from: { node: "analyze", port: "summary" }, to: { node: "review", port: "summary" } },
    ],
  };
  const first: FlowDefinition = { title: "温室巡检周报", description: "每周汇总传感器记录，生成并交付巡检周报。", graph: confirmed };
  const weekly = hub.flows.create(project, first);
  hub.flows.confirm(weekly.id, 1);
  const conversation = hub.flows.conversation(project);
  hub.conversations.send(conversation, ownerMessage, []);
  hub.conversations.writeConfirmation(conversation, randomUUID(), markdown);
  const target = hub.conversations.get(destination)!;
  hub.conversations.writeMoveNotice(conversation, { id: target.id, repository: repositories[0], title: target.title });
  const proposed: FlowDefinition = {
    ...first,
    graph: {
      nodes: [...confirmed.nodes, { id: "notify", kind: "output", title: "发到流程对话", destination: { type: "topic" }, inputs: [{ name: "summary", kind: "text" }] }],
      edges: [...confirmed.edges, { from: { node: "review", port: "summary" }, to: { node: "notify", port: "summary" } }],
    },
  };
  hub.flows.propose(weekly.id, proposed, "brain", 1);
  const run = hub.flowRuns.start(weekly.id, {});
  hub.tickets.change((writes) => writes.move(run.id, "working"));
  const events = [
    ...["start", "logs", "limits", "analyze", "render", "verify"].map((node) => ({
      kind: "flow.node", node, state: "done", ...(node === "analyze" ? { note: "已汇总温湿度记录并生成图表。" } : {}),
    })),
    { kind: "flow.node", node: "review", state: "waiting" },
    { kind: "flow.approval", id: randomUUID(), node: "review", title: "确认图表", summary: "Check the charts before the report goes out.\n\nsummary:\n本周北区湿度两次超过 85%，其余指标正常。", writeBacks: [{ target: "V:\\Greenhouse\\Reports\\Weekly inspection.pdf", size: 147520 }], images: ["humidity.png", "temperature.png"].map((name) => ({ name, data: `data:image/png;base64,${icon.toString("base64")}` })) },
  ];
  const insert = hub.database.connection.prepare("INSERT INTO ticket_work_events (ticket_id, attempt, seq, at, event) VALUES (?, 1, ?, ?, ?)");
  events.forEach((event, index) => insert.run(run.id, index + 1, Date.now(), JSON.stringify(event)));
  hub.flows.create(project, {
    title: "苗床浇水提醒",
    graph: {
      nodes: [
        { id: "start", kind: "trigger", title: "手动开始", trigger: { type: "manual" } },
        { id: "plan", kind: "agent", title: "排浇水计划", prompt: "Plan this week's watering.", inputs: [], outputs: [{ name: "plan", kind: "text" }] },
        { id: "tell", kind: "output", title: "发到流程对话", destination: { type: "topic" }, inputs: [{ name: "plan", kind: "text" }] },
      ],
      edges: [{ from: { node: "plan", port: "plan" }, to: { node: "tell", port: "plan" } }],
    },
  });
  seedProposals(hub, project, weekly.id, insert);
  seedModules(hub, project);
  seedFolderTriggers(hub, project, weekly.id);
  return run.id;
}

function seedFolderTriggers(hub: Hub, project: string, weekly: string): void {
  const definition: FlowDefinition = {
    title: "图纸到达",
    workstream: "drawings",
    graph: {
      nodes: [
        { id: "arrived", kind: "trigger", title: "新图纸文件夹", trigger: { type: "folder", path: ".", source: "shop-dwgs", pattern: "????-??-??_*", items: "folders" }, outputs: [{ name: "item", kind: "folder" }] },
        { id: "junction", kind: "relay", title: "中继", port: { name: "item", kind: "folder" }, position: { x: 274, y: 57 } },
        { id: "read", kind: "agent", title: "核对图纸", prompt: "Compare the received drawings with the model.", inputs: [{ name: "drawings", kind: "folder" }], outputs: [{ name: "notes", kind: "text" }] },
        { id: "tell", kind: "output", title: "发到流程对话", destination: { type: "topic" }, inputs: [{ name: "notes", kind: "text" }] },
      ],
      edges: [
        { from: { node: "arrived", port: "item" }, to: { node: "junction", port: "item" } },
        { from: { node: "junction", port: "item" }, to: { node: "read", port: "drawings" } },
        { from: { node: "read", port: "notes" }, to: { node: "tell", port: "notes" } },
      ],
    },
  };
  const drawings = hub.flows.create(project, definition);
  hub.flows.confirm(drawings.id, 1);
  hub.flows.propose(drawings.id, { ...definition, graph: { ...definition.graph, nodes: definition.graph.nodes.map((node) =>
    node.kind === "agent" ? { ...node, prompt: "核对图纸，再列出改动的楼层", outputs: [...node.outputs, { name: "floors", kind: "untyped" }] } : node) } }, "editor", 1);
  const archive = hub.flows.create(project, {
    title: "周报后归档",
    graph: {
      nodes: [
        { id: "after", kind: "trigger", title: "周报完成后", trigger: { type: "flow", flow: weekly, on: "success" }, outputs: [{ name: "run", kind: "json" }] },
        { id: "file", kind: "agent", title: "归档周报", prompt: "File the weekly report.", inputs: [{ name: "run", kind: "json" }], outputs: [] },
      ],
      edges: [{ from: { node: "after", port: "run" }, to: { node: "file", port: "run" } }],
    },
  });
  hub.flows.confirm(archive.id, 1);
}

function seedModules(hub: Hub, project: string): void {
  const library = defaultModuleLibrary;
  const { connection } = hub.database;
  connection.prepare("INSERT INTO module_library (id, library, refreshed_at, problems) VALUES (1, ?, ?, '[]')").run(library, Date.now());
  const manifest = (version: string, extra: Partial<ModuleManifest> = {}): ModuleManifest => ({
    schema: 1, id: "facts-sheet", version, title: "事实表生成表格", description: "Builds a spreadsheet from a facts JSON.",
    node: { kind: "script", script: "scripts/run.mjs" }, inputs: [{ name: "facts", kind: "json" }], outputs: [{ name: "sheet", kind: "file" }],
    parameters: [{ name: "sheet", kind: "string", default: "Facts" }], ...extra,
  });
  const versions = [
    manifest("1.0.0"),
    manifest("1.1.0", { outputs: [{ name: "sheet", kind: "file" }, { name: "log", kind: "text" }], parameters: [{ name: "sheet", kind: "string", default: "Facts" }, { name: "units", kind: "string", default: "mm" }] }),
  ];
  const insert = connection.prepare("INSERT INTO module_versions (library, id, version, commit_sha, manifest, files, current, fetched_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)");
  versions.forEach((item, index) => insert.run(library, item.id, item.version, String(index + 1).repeat(40), JSON.stringify(item), JSON.stringify({ "module.json": JSON.stringify(item), "scripts/run.mjs": "process.exitCode = 0;\n", "README.md": "# Facts\n" }), Date.now()));
  const flow = hub.flows.create(project, {
    title: "房间清单",
    graph: {
      nodes: [
        { id: "start", kind: "trigger", title: "手动开始", trigger: { type: "manual" } },
        { id: "facts", kind: "input", title: "房间事实", source: { type: "project-path", path: "01_inputs/2026-11-01_rooms/rooms.json" }, outputs: [{ name: "facts", kind: "json" }] },
        { ...moduleNode({ library, id: "facts-sheet", version: "1.0.0", commit: "1".repeat(40) }, versions[0]!, "table"), parameters: { sheet: "Rooms" } },
        { id: "deliver", kind: "output", title: "交付表格", destination: { type: "project-path", path: "02_outputs/rooms.xlsx" }, inputs: [{ name: "sheet", kind: "file" }] },
      ],
      edges: [
        { from: { node: "facts", port: "facts" }, to: { node: "table", port: "facts" } },
        { from: { node: "table", port: "sheet" }, to: { node: "deliver", port: "sheet" } },
      ],
    },
  });
  hub.flows.confirm(flow.id, 1);
}

function seedProposals(hub: Hub, project: string, weekly: string, insert: ReturnType<Hub["database"]["connection"]["prepare"]>): void {
  const distil = hub.flows.create(project, distilFlowDefinition("reports"));
  hub.flows.confirm(distil.id, 1);
  const run = hub.flowRuns.start(distil.id, {});
  hub.tickets.change((writes) => writes.move(run.id, "working"));
  hub.tickets.change((writes) => writes.move(run.id, "delivered"));
  const evidence = { runs: ["20261104-0830_weekly-report", "20261111-0830_weekly-report"], excerpts: ["00_rules/status.md:5: more than one sentence on a line"] };
  const proposals: DistilProposal[] = [
    {
      kind: "status", title: "Shorter status after four weekly reports", evidence,
      content: "# Status\n\nThe weekly greenhouse reports for November are delivered.\nThe north zone humidity sensor needs a new calibration.\n\n## Where to resume\n\nRun the weekly report flow on Monday.\n",
    },
    {
      kind: "check", title: "Check the status sentences before the run ends", failure: "sentences | 00_rules/status.md:#: more than one sentence on a line", evidence,
      name: "status-sentences", command: "node 00_rules/checks/status-sentences.mjs", script: { path: "00_rules/checks/status-sentences.mjs", content: "process.exitCode = 0;\n" },
      rule: "The status document is checked for one sentence per line before a run ends.",
    },
    {
      kind: "flow-edit", title: "Send the summary to the flow's topic", flow: weekly, evidence: { runs: ["AA-2026-11-18"], excerpts: ["The owner added the topic output by hand twice."] },
      patch: { addNodes: [{ id: "notify", kind: "output", title: "发到流程对话", destination: { type: "topic" }, inputs: [{ name: "summary", kind: "text" }] }], addEdges: [{ from: { node: "review", port: "summary" }, to: { node: "notify", port: "summary" } }] },
    },
  ];
  const removable = [
    { path: "_archive/reports/runs/2026-07/20260707-0830_weekly-report/output/greenhouse.3dm", size: 48_234_496, reason: "archived 2026-08-12" },
    { path: "_archive/reports/runs/2026-07/20260714-0830_weekly-report/output/greenhouse.3dm", size: 48_512_000, reason: "archived 2026-08-19" },
    { path: "reports/01_inputs/2026-06-02_wireframe/Greenhouse - Wireframe.3dm", size: 104_857_600, reason: "source copy unused for 90 days and not the latest" },
  ];
  proposals.push({ kind: "deletion", title: "Delete 3 old archived files and unused source copies", olderThanDays: 90, groups: deletionGroups(removable), files: removable });
  insert.run(run.id, 1, Date.now(), JSON.stringify({ kind: "flow.proposals", proposals, workstream: "reports" }));
  hub.flowProposals.decide(run.id, 2, false);
}

function seedSchedules(hub: Hub, topic: string, now: number): string[] {
  const plan = {
    title: "整理温室巡检记录",
    instruction: "Review the greenhouse logs, summarize unresolved maintenance items and post the report in this topic.",
    recurrence: { cron: "0 9 * * 1" }, repository: repositories[0], machine: "mac-mini",
  } satisfies ScheduleFields;
  const schedule = (fields: ScheduleFields, project: string | null, place?: string): string => {
    const flow = hub.flows.create(project, scheduleDefinition(fields), "editor", place);
    hub.flows.confirm(flow.id, 1);
    return flow.id;
  };
  const paused = schedule({ title: "归档传感器报告", instruction: "Archive the sensor report.", recurrence: { trigger: "garden-sensors" } }, null);
  hub.flowAction(paused, "pause");
  const completed = schedule({ title: "核对灌溉清单", instruction: "Check the irrigation checklist.", recurrence: { at: now + 86_400_000 } }, null);
  const { connection } = hub.database;
  connection.prepare("UPDATE schedules SET state = 'completed', next_at = NULL, fields = json_set(fields, '$.recurrence.at', ?) WHERE id = ?")
    .run(now - 86_400_000, completed);
  const active = schedule(plan, plan.repository, topic);
  const entry = randomUUID();
  hub.conversations.writePromptNotice(entry, topic, "巡检记录已整理。");
  connection.prepare("INSERT INTO schedule_runs (id, schedule, revision, due_at, entry, state) VALUES (?, ?, 1, ?, ?, 'completed')")
    .run(randomUUID(), active, now, entry);
  hub.flows.propose(active, scheduleDefinition({ ...plan, recurrence: { cron: "30 8 * * 1" }, machine: "mac-studio" }), "brain");
  return ["Desktop", "Phone"].map((device) => {
    const proposed = hub.flows.create(plan.repository, scheduleDefinition({ ...plan, title: `Legacy proposal for ${device}` }), "brain", topic);
    const legacyId = randomUUID();
    connection.prepare("INSERT INTO schedule_proposal_flows (proposal, flow) VALUES (?, ?)").run(legacyId, proposed.id);
    return legacyId;
  });
}

function seedStreamDetails(hub: Hub, topic: string, ticket: number, now: number, showWithdrawal: boolean): void {
  const insertTurn = hub.database.connection.prepare(`INSERT INTO turns
    (id, conversation_id, provider, model, state, started_at, ended_at, reason) VALUES (?, ?, 'gpt', 'layout', ?, ?, ?, ?)`);
  const failed = randomUUID();
  insertTurn.run(failed, topic, "failed", now - 2000, now - 1000, `Report generation stopped at ${recordUrl}`);
  hub.database.connection.prepare(`INSERT INTO brain_usage
    (turn, attempt, topic, provider, model, at, input, cache_read, output) VALUES (?, 1, ?, 'gpt', 'layout', ?, 4120, 960, 340)`).run(failed, topic, now);
  const reply = hub.conversations.writeConfirmation(topic, failed, markdown);
  hub.conversations.send(topic, "请核对这份记录。", [], reply);
  const completed = randomUUID();
  insertTurn.run(completed, topic, "completed", now, now, null);
  hub.conversations.writeConfirmation(topic, completed, interimReply);
  hub.database.connection.prepare(`INSERT INTO conversation_entries (id, conversation_id, seq, kind, turn_id, body, created_at, stream_seq)
    VALUES (?, ?, (SELECT MAX(seq) + 1 FROM conversation_entries WHERE conversation_id = ?), 'tool', ?, ?, ?, (SELECT MAX(stream_seq) + 1 FROM conversation_entries))`)
    .run(randomUUID(), topic, topic, completed, JSON.stringify({ name: "schedule", input: "{}", output: "Scheduled", state: "done" }), now);
  hub.conversations.writeConfirmation(topic, completed, finalReply);
  hub.conversations.writeConfirmation(topic, completed, `[inspection]: ${recordUrl}`);
  hub.conversations.writePromptNotice(randomUUID(), topic, `Archive: ${recordUrl}`);
  hub.conversations.writePromptNotice(randomUUID(), topic, "巡检资料已到达。", undefined, "资料收件箱");
  hub.conversations.writePromptNotice(randomUUID(), topic, "正在核对巡检记录。");
  const delivery = {
    ticket, title: { en: "Inspection results", zh: "巡检结果" }, text: "本周记录已整理。", prompt: "",
    files: [{ name: `inspection_${recordId}.pdf`, size: 82130 }],
  };
  hub.conversations.writeDelivery(topic, delivery);
  hub.conversations.writeDelivery(topic, {
    ...delivery, light: true,
    text: "Inspection records for the greenhouse are complete. The north zone has been watered, and the next round will check water pressure and runoff in each zone.",
    textZh: "温室巡检记录已整理完毕，北区已完成浇水。下一轮巡检将逐区检查灌溉水压和排水情况，并把需要跟进的项目记入本周摘要。",
    files: [{ name: "摘要.txt", size: 246 }],
  });
  const running = randomUUID();
  insertTurn.run(running, topic, "running", now, null, null);
  hub.conversations.askOwner(topic, running, [{
    id: "report", prompt: "下一步核对哪份记录？", required: true, multiple: false,
    options: [{ id: "latest", label: "本周记录", detail: recordId }, { id: "archive", label: "归档记录" }],
  }]);
  if (showWithdrawal) {
    const stale = hub.conversations.askOwner(topic, running, [{
      id: "checklist", prompt: "还需要为温室巡检拟一份清单吗？", required: true, multiple: false,
      options: [{ id: "yes", label: "拟一份" }, { id: "no", label: "不需要" }],
    }]);
    if (stale === undefined || hub.conversations.withdrawQuestion(stale, "本周的巡检清单已经整理完成。") !== "withdrawn") {
      throw new Error("Could not seed a withdrawn question");
    }
  }
}

function seedOwnerActions(hub: Hub, ticket: number, stuck: number, topic: string): void {
  const held = hub.commands.start({ target: demoTargetName, command: "git push --force origin main # layout preview", cwd: "/srv/demo/garden-notes" });
  hub.conversations.recordCommand(held.id, topic);
  hub.tickets.change((writes) => {
    const failure = { kind: "workflow" as const, detail: "Inspection fixture missing" };
    writes.startRound(stuck, { failure, guidance: { en: "Use the latest greenhouse records to fill the gap.", zh: "用最新的温室记录补充缺少的样本。" }, attempt: 1 });
    writes.stick(stuck, failure);
    writes.describeStuck(stuck, { en: "The inspection run has no comparison sample.", zh: "巡检流程缺少可用于比较的样本。" });
    writes.recordDecisions(ticket, "brain", [{
      chosen: { en: "Keep one combined weekly checklist.", zh: "每周沿用一份合并的巡检表。" },
      why: { en: "Irrigation and temperature checks use the same inspection records.", zh: "灌溉和温度检查使用同一份巡检记录。" },
      otherOptions: { en: "Create separate checklists by inspection area.", zh: "按巡检区域分成多张表。" },
    }]);
  });
}

function seedResolvedHold(hub: Hub, topic: string, now: number): void {
  const unbroken = `docker volume rm ${"garden-records-".repeat(30)}`;
  const body = {
    command: randomUUID(), fingerprint: "a".repeat(64), target: demoTargetName, account: "novan-xu", cwd: "/srv/demo/garden-notes/with/a/very/long/folder/name/that/cannot/break/the/layout",
    text: `${unbroken.slice(0, 400)}…`, cut: true, description: "删除数据库或数据卷", state: "released",
  };
  hub.database.connection.prepare(`INSERT INTO conversation_entries (id, conversation_id, seq, kind, turn_id, body, created_at, stream_seq)
    VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM conversation_entries WHERE conversation_id = ?), 'hold', NULL, ?, ?, (SELECT COALESCE(MAX(stream_seq), 0) + 1 FROM conversation_entries))`)
    .run(randomUUID(), topic, topic, JSON.stringify(body), now);
}

export async function seedLayout(hub: Hub, url: string, pageDir: string, deviceTransfer: boolean): Promise<LayoutFixture> {
  const now = Date.now();
  const linkBrain = hub.conversations.attach({ send: () => undefined, close: () => undefined });
  linkBrain.receive({ type: "hello", protocol: protocolVersion, running: [] });
  const levels = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
  const claudeLevels = ["low", "medium", "high", "xhigh", "max"];
  linkBrain.receive({
    type: "providers", order: ["claude", "gpt", "deepseek"], model: "claude-opus-5-5",
    providers: [
      { provider: "claude", model: "claude-opus-5-5", effort: "high", available: true, until: null, models: [
        { id: "claude-sonnet-5-6", efforts: claudeLevels },
        { id: "claude-haiku-5-5", efforts: claudeLevels },
        { id: "claude-opus-5-6", efforts: claudeLevels },
        { id: "claude-fable-5-2", efforts: claudeLevels },
      ] },
      { provider: "gpt", model: "gpt-6.3-astra", effort: "high", available: true, until: null, models: [
        { id: "gpt-6.3-astra", efforts: levels }, { id: "gpt-6.2-astra", efforts: levels }, { id: "gpt-6-luna", efforts: levels.slice(0, 5) },
      ] },
      { provider: "deepseek", model: "deepseek-flash", effort: "high", available: true, until: null, models: [
        { id: "deepseek-flash", efforts: ["off", "low", "high", "max"] },
      ] },
    ],
  });
  const longTopic = storeTopic(hub.database, now, "气象站传感器校准记录", { repository: repositories[3], titleOrigin: "automatic" });
  const readings = Array.from({ length: 90 }, (_, round) => {
    const turn = { conversation: longTopic, turn: `reading-${round}` };
    const { id } = hub.conversations.send(longTopic, `第 ${round + 1} 次读数`)!;
    linkBrain.receive({ type: "turn.started", ...turn, provider: "claude", model: "claude-opus-5-5", inputs: [id] });
    linkBrain.receive({ type: "tool.started", ...turn, call: "read", name: "run_command", input: "read-sensor" });
    linkBrain.receive({ type: "tool.finished", ...turn, call: "read", output: paragraph.repeat(20), ok: true });
    linkBrain.receive({ type: "text", ...turn, block: "reply", delta: `第 ${round + 1} 次读数已记录。${`\n\n${paragraph}`.repeat(round * 7 % 11)}` });
    linkBrain.receive({ type: "turn.finished", ...turn, outcome: "completed", reason: null });
    return id;
  });
  const code = storeTopic(hub.database, now, "温室维护工具和每周工作安排及长期计划，包括灌溉检查、设备清点、温湿度记录和下个月的巡检日程", { repository: repositories[0], titleOrigin: "automatic" });
  const daily = storeTopic(hub.database, now, "花园日常安排和每周工作计划与维护记录");
  const icon = await readFile(join(pageDir, "icons", "icon-512.png"));
  const { attachment } = hub.attachments.create({ name: "garden-notes.png", size: icon.length, mediaType: "image/png" });
  const saved = await hub.attachments.write(attachment.id, 0, Readable.from([icon]));
  if (!saved.ok) throw new Error("Could not seed the layout image");

  for (const topic of [code, daily]) {
    hub.conversations.send(topic, ownerMessage, [attachment]);
  }
  hub.memories.add(paragraph.repeat(4));
  hub.memories.remember({ text: "温室巡检结束后，把照片和湿度记录一并归档。", conversation: daily });
  const garden = hub.todos.addList("花园维护");
  hub.todos.addList("周末采购");
  const archived = hub.todos.addList("秋季种植");
  hub.todos.editList(archived.id, { archived: true });
  const timeZone = hub.database.ticketTimeZone;
  const today = todoDay(now, timeZone);
  const tomorrow = nextTodoDay(today);
  hub.todos.add({ title: "核对温室水表", notes: "记录早上的读数，并与上周的数据对照。", list: garden.id, date: todoDay(now - 86_400_000, timeZone), time: null });
  hub.database.connection.exec("INSERT INTO inbox_sources (id, name, client_id, token_id) VALUES ('phone', 'Essential-Key', 'phone', 'phone')");
  const todoDetail = hub.todos.add({ title: "把种子清单发给园艺小组", notes: "附上下一轮播种的品种和数量。", list: garden.id, date: today, time: "16:30" }, { source: "phone", key: "note", hash: "sample" }).id;
  hub.todos.add({ title: "准备周末维护材料", notes: "确认园艺剪和备用标签够用。", list: garden.id, date: today, time: null }, daily);
  hub.todos.add({ title: "预约土壤检测", notes: "", list: garden.id, date: nextTodoDay(tomorrow), time: null });
  hub.todos.add({ title: "补充育苗土", notes: "", list: null, date: tomorrow, time: "10:00" });

  let detail = 0;
  let stopped = 0;
  let number = 0;
  const open = (repository: string, title: { en: string; zh: string }, waitsFor: readonly number[] = [], shortSummary = false) => {
    number++;
    const summary = { en: "Prepare the maintenance schedule and review the records at the next meeting.", zh: shortSummary ? paragraph : paragraph.repeat(3) };
    return hub.tickets.open({
      kind: "feature",
      repository,
      issues: [{ repository, number, title, summary, url: `https://github.com/${repository}/issues/${number}` }],
      title,
      summary,
      waitsFor,
      ...(number === 1 ? { conversation: code } : {}),
    }).id;
  };
  hub.machines.add({ name: "mac-mini", accessClientId: "layout.access", system: "macos" });
  const repositoryLocations = [{ repository: repositories[0], path: "/Users/demo/dev/garden-notes" }];
  hub.runners.setStorage("mac-mini", { projectsDir: "/Users/demo/Projects", artifactsDir: "/Volumes/Workspace/Artifacts", repositoryLocations });
  const machine = hub.machines.get("mac-mini");
  if (machine === undefined) throw new Error("Could not seed the layout machine");
  let replyTicket = 0;
  let replySequence = 1;
  const link = hub.runners.attach(machine, {
    send: (message) => {
      if (message.type === "work.message" && message.ticket === replyTicket) {
        replySequence += 1;
        link.receive({ type: "work.event", ticket: message.ticket, attempt: message.attempt, seq: replySequence, at: now,
          event: { kind: "message", id: message.id, from: message.from, text: message.text, delivery: "steered" } });
      }
      if (message.type !== "machine.input") return;
      const { conversation, turn } = message;
      link.receive({ type: "machine.event", event: { type: "text", conversation, turn, block: "1", delta: "上次清理释放了 **14 GiB**，可用空间从 24 GiB 增加到 38 GiB。\n\n- npm 缓存释放了 5 GiB\n- 代码签名副本释放了 9 GiB\n- Playwright 最近用过，缓存已保留" } });
      link.receive({ type: "machine.event", event: { type: "turn.finished", conversation, turn, outcome: "completed", reason: null } });
    },
    close: () => undefined,
  });
  const claude = startingEngineTable.claude.standard;
  const report: MachineReport = {
    machineChat: true,
    storage: {
      projectsDir: { path: "/Users/demo/Projects" }, artifactsDir: { path: "/Volumes/Workspace/Artifacts" },
      repositoryLocations,
      cleanup: { last: {
        at: now - 3600000, trigger: "low", thresholdGiB: 30, before: 24 * 2 ** 30, after: 38 * 2 ** 30,
        targets: [
          { name: "npm", freed: 5 * 2 ** 30, skipped: [] },
          { name: "Playwright", freed: 0, skipped: ["recent"] },
          { name: "Chrome", freed: 0, skipped: ["busy"] },
          { name: "code_sign_clone", freed: 9 * 2 ** 30, skipped: ["open"] },
        ],
      } },
    },
    phones: [{ serial: "demo", model: "Nothing", state: "device" }],
    hostname: "mac-mini", platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 4, free: 4 }, allowances: [],
    programs: [{ id: "claude", installed: true, path: null, version: null, source: "configuration", problem: null, models: [{ id: claude.model, efforts: [claude.effort] }] }],
    programsProbe: { at: now - 5 * 60_000, problems: [], retryAt: null },
    programUpdates: {
      state: "queued", requested: "00000000-0000-4000-8000-000000000002", finished: "00000000-0000-4000-8000-000000000001", at: now - 20 * 60_000,
      automatic: { disabled: false, battery: false, at: now - 3 * 3600_000, changes: [
        { kind: "app", program: "antigravity", name: "Antigravity", from: "2.41.1", to: "2.43.0", at: now - 3 * 3600_000 },
      ] },
      entries: [
        { kind: "cli", program: "claude", name: "Claude Code", version: "2.4.1", available: "2.4.1", state: "updated", reason: null, route: "Claude Code native", at: now - 20 * 60_000, updated: { from: "2.4.0", to: "2.4.1", at: now - 20 * 60_000, automatic: false } },
        { kind: "cli", program: "codex", name: "Codex", version: "0.98.0", available: "0.99.1", state: "failed", reason: "npm ERR! network request to registry.npmjs.org failed; the previous version was kept", reasonParts: [{ code: "previousKept" }, { raw: "npm ERR! network request to registry.npmjs.org failed" }], route: "npm", at: now - 21 * 60_000 },
        { kind: "cli", program: "dsh", name: "dsh", version: "1.6.0", available: null, state: "unsupported", reason: "Unrecognised installation channel at /opt/homebrew/bin/dsh; if bundled with DeepSeek Harness Desktop, update through the desktop application", reasonParts: [{ code: "unrecognisedHarness", values: { path: "/opt/homebrew/bin/dsh" } }], route: null, at: now - 21 * 60_000 },
        { kind: "app", program: "claude", name: "Claude", version: "1.3.2", available: "1.3.4", state: "queued", reason: null, route: "Homebrew cask claude", open: true, at: null },
        { kind: "app", program: "codex", name: "ChatGPT", version: "1.2026.346", available: "1.2026.352", state: "waiting", reason: null, route: "Homebrew cask chatgpt", open: true, at: now - 20 * 60_000 },
        { kind: "app", program: "antigravity", name: "Antigravity", version: "2.43.0", available: "2.43.0", state: "current", reason: null, route: "Homebrew cask antigravity", open: false, at: now - 20 * 60_000, updated: { from: "2.41.1", to: "2.43.0", at: now - 3 * 3600_000, automatic: true } },
        { kind: "app", program: "dsh", name: "DeepSeek Harness Uncensored", version: "2026.12.16.2", available: null, state: "unsupported", reason: "Unrecognised DeepSeek Harness build; update it from its own source", reasonParts: [{ code: "unknownHarness" }], route: null, open: false, at: now - 20 * 60_000 },
      ],
    },
  };
  link.receive({ type: "hello", protocol: protocolVersion, machine: report, works: [] });
  for (let seconds = 120; seconds >= 0; seconds -= 15) {
    link.receive({ type: "report", machine: { ...report, load: { cpuPercent: 85, ownCpuPercent: 3, gpuPercent: 97, sampledAt: now - seconds * 1_000 } } });
  }
  const resident = hub.conversations.list().find((topic) => topic.machine?.name === "mac-mini");
  if (!resident) throw new Error("Could not seed the machine conversation");
  hub.conversations.send(resident.id, "上次清理磁盘腾出了多少空间？");
  const phone = hub.machines.add({ name: "android-phone", accessClientId: "phone.access", system: "android" }).machine;
  const phoneLink = hub.runners.attach(phone, { send: () => undefined, close: () => undefined });
  phoneLink.receive({ type: "hello", protocol: protocolVersion, works: [], machine: {
    ...report, phones: undefined, hostname: phone.name, platform: "android", phoneAdmission: "battery", slots: { total: 1, free: 0 },
    programs: (["codex", "claude", "dsh"] as const).map((id) => ({
      id, installed: true, signedIn: true, path: null, version: null, source: "configuration", problem: null, models: [],
    })),
    programUpdates: { state: "idle", requested: null, finished: null, at: null, entries: (["codex", "claude", "dsh"] as const).map((program) => ({
      kind: "cli" as const, program, name: program, version: null, available: null, state: "unsupported" as const,
      reason: "Android runners do not update programs; update them in Termux", reasonParts: [{ code: "android" as const }], route: null, at: null,
    })) },
    storage: { projectsDir: { path: "/data/data/com.termux/files/home/.superagent2/repos" }, artifactsDir: { path: "/data/data/com.termux/files/home/.superagent2/artifacts" } },
  } });
  phoneLink.closed();
  const pin = (ticket: number, issue: number) => {
    const pinned = hub.chains.arranger.state([{
      ticket, kind: "feature", issues: [{ number: issue, difficulty: "standard" }], platform: "macos",
      reason: { en: "A bounded review of the greenhouse checklist.", zh: "复核温室巡检表中的一项改动。" },
      machine: "mac-mini", ownerEngine: "claude",
      machineReason: { en: "The inspection records are on this Mac.", zh: "巡检记录保存在这台 Mac 上。" },
      machineConstraint: "hard",
    }]);
    if (!pinned.ok) throw new Error(pinned.reason);
  };
  for (const [index, repository] of [...repositories, ...repositories, ...repositories, ...repositories].entries()) {
    const title = { en: `Improve the garden's weekly maintenance schedule (${index + 1})`, zh: `完善花园的每周维护计划与工作记录（${index + 1}）` };
    const id = open(repository, title);
    if (index === 0) {
      detail = id;
      pin(id, number);
      hub.tickets.move(id, "waiting");
    }
    if (index === 22 && repository === repositories[4]) {
      hub.tickets.move(id, "working");
      hub.tickets.change((writes) => writes.setPullRequest(id, 41, { en: "The change waits for review", zh: "改动等待审核" }));
      hub.tickets.move(id, "verifying");
      hub.tickets.move(id, "delivered");
    } else if (index >= 12) {
      stopped = id;
      hub.tickets.stop(id, { en: "Done for this season", zh: "本季的工作已经完成" });
    }
  }
  open(repositories[5], { en: "Plan next season's maintenance", zh: "规划下一季维护工作" }, [stopped]);

  const graph = (repository: string, nodes: readonly (readonly [string, string, ...number[]])[]) => {
    const ids: number[] = [];
    for (const [en, zh, ...after] of nodes) {
      const id = open(repository, { en, zh }, after.map((index) => ids[index]!));
      ids.push(id);
      if (after.length === 0) hub.tickets.move(id, "working");
    }
    return ids;
  };
  const merge = graph(repositories[1], [
    ["Fix the greenhouse sensors", "修复温室传感器"],
    ["Update the irrigation logs", "更新灌溉记录"],
    ["Check the monitoring dashboard", "校验监控面板", 0, 1],
  ]);
  const fork = graph(repositories[2], [
    ["Organize the seed catalog", "整理种子目录"],
    ["Make seed labels", "制作种子标签", 0],
    ["Improve seed search", "调整种子检索", 0],
  ]);
  const forkThenMerge = graph(repositories[3], [
    ["Update the garden maintenance process", "更新花园维护流程"],
    ["Prepare the greenhouse checklist", "整理温室巡检表", 0],
    ["Complete the irrigation records", "补充灌溉记录", 0],
    ["Publish the maintenance plan", "发布维护计划", 1, 2],
  ]);
  hub.tickets.move(forkThenMerge[0]!, "verifying");
  hub.tickets.move(forkThenMerge[1]!, "waiting");
  const reviewTitle = { en: "Review the daily garden notes", zh: "整理每日花园记录" };
  const review = hub.tickets.open({ form: "task", kind: "writing", repository: null, project: repositories[0], issues: [], title: reviewTitle, summary: reviewTitle, conversation: code, task: { task: reviewTitle.en, materials: [] } });
  hub.tickets.move(review.id, "working");
  replyTicket = review.id;
  hub.database.connection.prepare("INSERT INTO ticket_attempts (ticket_id, attempt, machine, engine, model, effort, state, created_at, started_at, last_seq) VALUES (?, 1, 'mac-mini', 'claude', ?, ?, 'running', ?, ?, 0)")
    .run(review.id, claude.model, claude.effort, now, now);
  const startCard = open(repositories[0], { en: "Review the greenhouse checklist", zh: "复核温室巡检表" }, [], true);
  pin(startCard, number);
  const publish = open(repositories[0], { en: "Publish the verified records", zh: "发布复核后的巡检记录" }, [startCard], true);
  pin(publish, number);
  const inspection = open(repositories[3], { en: "Compare the inspection records", zh: "比对温室巡检记录" }, [], true);
  hub.tickets.move(inspection, "working");
  seedOwnerActions(hub, detail, inspection, code);
  seedResolvedHold(hub, daily, now);
  const card = hub.chains.cards().find((entry) => entry.ticket.id === startCard);
  if (card === undefined) throw new Error("Could not seed the conversation chain");
  for (const topic of [code, daily]) {
    seedStreamDetails(hub, topic, detail, now, topic === code);
    hub.database.connection.prepare(`INSERT INTO conversation_entries (id, conversation_id, seq, kind, turn_id, body, created_at, stream_seq)
      VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM conversation_entries WHERE conversation_id = ?), 'chains', ?, ?, ?, (SELECT COALESCE(MAX(stream_seq), 0) + 1 FROM conversation_entries))`)
      .run(randomUUID(), topic, topic, randomUUID(), JSON.stringify({ chains: [{ ticket: startCard, fingerprint: card.fingerprint }] }), now);
  }
  link.receive({ type: "work.event", ticket: review.id, attempt: 1, seq: 1, at: now,
    event: { kind: "question", id: randomUUID(), text: "花园周报发给谁？" } });
  for (const repository of repositories) hub.repositories.setPinned(repository, true);
  hub.repositories.setAlias(repositories[0], "花园笔记");
  if (hub.repositories.setContributor(repositories[4], true) !== "changed") throw new Error("Could not seed a contributor repository");
  seedPreviewDelivery(hub, detail, [code, daily], icon, now);
  hub.repositories.link("demo/empty-project-for-pane-links", "novan-xu");
  const legacyScheduleProposals = seedSchedules(hub, code, now);
  hub.repositories.replaceDiscovered(["novan-xu"], catalog.map((repository) => ({ repository, account: "novan-xu" as const, archived: false })));
  const greenhouse = hub.localProjects.create({ name: "温室控制", path: "V:\\Greenhouse\\Control" });
  hub.localProjects.create({ name: "苗圃规划", path: "V:\\Nursery\\Planning" });
  for (const project of [repositories[0], repositories[1], repositories[2], repositories[5]]) hub.flowProjects.setPinned(project, true);
  if (!greenhouse.ok) throw new Error(greenhouse.reason);
  hub.flowProjects.setPinned(greenhouse.project.id, true);
  const approval = seedFlows(hub, greenhouse.project.id, hub.tickets.topic(inspection)!, icon);

  const db = hub.database.connection;
  const seedBatch = (code: string, repository: string, zh: string, lanes: number[], urgent = false) => {
    db.prepare("INSERT INTO batches(code, repository, title, urgent, state, created_at, started_at, ready) VALUES (?, ?, ?, ?, 'open', ?, ?, 1)")
      .run(code, repository, JSON.stringify({ en: "Greenhouse maintenance", zh }), Number(urgent), now, now);
    for (const id of lanes) {
      db.prepare("INSERT OR REPLACE INTO batch_lanes(ticket_id, batch, late) VALUES (?, ?, ?)").run(id, code, Number(id === inspection));
    }
  };
  const [integrated, running, waiting] = forkThenMerge as [number, number, number, number];
  db.prepare("DELETE FROM batch_lanes WHERE ticket_id = ?").run(detail);
  db.prepare("UPDATE tickets SET state = 'merged', ended_at = ? WHERE id = ?").run(now, integrated);
  db.prepare("UPDATE tickets SET state = 'working' WHERE id = ?").run(running);
  db.prepare("UPDATE tickets SET state = 'waiting' WHERE id = ?").run(waiting);
  db.prepare("UPDATE ticket_waits SET waits_for = ? WHERE ticket_id = ?").run(running, waiting);
  for (const [id, title, report] of [[integrated, "同步维护计划", "已更新维护计划。"], [running, "核对设备清单", "正在检查温室设备记录。"], [waiting, "汇总用水量", "等待巡检表合回。"]] as const) {
    db.prepare(`INSERT INTO ticket_issues(ticket_id,position,repository,number,url,title_en,title_zh,summary_en,summary_zh)
      SELECT ticket_id,position+1,repository,?,url,title_en,?,summary_en,summary_zh FROM ticket_issues WHERE ticket_id=?`).run(++number, title, id);
    db.prepare("UPDATE tickets SET machine='mac-mini', engine='claude', report_en='Maintenance update', report_zh=? WHERE id=?").run(report, id);
  }
  seedBatch("a001", repositories[1], "灌溉记录", merge);
  seedBatch("a002", repositories[2], "种子检索", fork);
  seedBatch("a003", repositories[3], "温室巡检与维护", [integrated, running, waiting, inspection], true);
  db.prepare("UPDATE batch_lanes SET merged_sha = ? WHERE ticket_id = ?").run("a".repeat(40), integrated);
  if (greenhouse.ok) {
    for (const [workstream, zh, status] of [["sensors", "核对读数", "working"], ["sensors", "汇总读数", "waiting"], ["maps", "标注尺寸", "delivered"]] as const) {
      const title = { en: "Review greenhouse data", zh };
      const task = hub.tickets.open({ form: "task", repository: null, project: greenhouse.project.id, workstream, title, summary: title,
        kind: "operation", issues: [], task: { task: title.en, materials: [] } });
      db.prepare("UPDATE tickets SET state = ?, ended_at = ? WHERE id = ?").run(status, status === "delivered" ? now : null, task.id);
      if (status === "delivered") db.prepare("INSERT INTO ticket_files (ticket_id, name, size, media_type, data) VALUES (?, ?, ?, ?, ?)").run(task.id, "尺寸图.png", icon.length, "image/png", icon);
    }
  }
  const archive = { en: "Archive irrigation records", zh: "归档灌溉记录" };
  const lane = open(repositories[1], archive);
  const closer = open(repositories[1], { en: "Merge the archive", zh: "合并归档批次" });
  db.prepare("UPDATE tickets SET state='merged', ended_at=?, deployed_at=? WHERE id IN (?, ?)").run(now, now, lane, closer);
  db.prepare(`INSERT INTO batches(code, repository, title, urgent, state, created_at, started_at, ready, last_lane, closing_ticket)
    VALUES ('a000', ?, ?, 0, 'deployed', ?, ?, 1, ?, ?)`).run(repositories[1], JSON.stringify(archive), now - 60000, now - 60000, lane, closer);
  db.prepare("INSERT INTO batch_lanes(ticket_id, batch, late, merged_sha) VALUES (?, 'a000', 0, ?)").run(lane, "b".repeat(40));
  db.prepare(`INSERT INTO ticket_pull_requests(ticket_id, seq, number, url, branch, state, closes, merge_commit, deployment, handed_at, merged_at)
    VALUES (?, 1, 42, ?, 'batch/a000', 'merged', ?, ?, 1, ?, ?)`).run(closer, `https://github.com/${repositories[1]}/pull/42`, JSON.stringify([number - 1]), "ba12cde9".repeat(5), now, now);
  hub.waiting.refresh();
  const adoption = seedAdoption(hub, daily, now);
  const blocked = open(repositories[5], { en: "Record the greenhouse humidity", zh: "记录温室湿度" });
  const chosen = hub.chains.arranger.state([{
    ticket: blocked, kind: "feature", issues: [{ number, difficulty: "standard" }], platform: "macos",
    reason: { en: "A bounded change to the greenhouse records.", zh: "温室记录中的一项小改动。" },
    machine: "mac-mini", ownerEngine: "codex", machineReason: { en: "The sensor records are on this Mac.", zh: "传感器记录保存在这台 Mac 上。" }, machineConstraint: "hard",
  }]);
  if (!chosen.ok) throw new Error(chosen.reason);
  db.prepare("DELETE FROM batch_lanes WHERE ticket_id = ?").run(blocked);
  hub.tickets.move(blocked, "waiting");
  if (deviceTransfer) await seedTransfer(url, icon);
  return { ticket: detail, replyTicket, adoption, approval, blocked, codeTopic: code, longTopic: { id: longTopic, messages: readings.length * 2, early: readings[20]! }, legacyScheduleProposals, startCard, previewName, deliveredPreview, todoDetail, graphs: [forkThenMerge, fork, merge] };
}
