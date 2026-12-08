import { describe, expect, it } from "vitest";
import {
  ConversationList,
  HubToRunner,
  isLocalProjectId,
  LocalCheckFile,
  localCheckFile,
  localProjectFile,
  LocalProjectFile,
  localProjectFileFor,
  localProjectTemplate,
  expandPatterns,
  implicitWorkstreams,
  knownWorkstreams,
  resolveWorkstreams,
  StoredWorkstream,
  TicketWorkstream,
  workstreamSlug,
  readLocalProjectFile,
  LocalProjectCreate,
  LocalProjectId,
  localProjectMachines,
  localProjectRefusal,
  localProjectSlug,
  localProjectTargets,
  MachineReport,
  ProjectName,
  projectOf,
  RepositoryName,
  Ticket,
} from "./index.js";

const project = { id: "local:rhino", name: "Rhino", path: "V:\\Rhino", machines: null, active: true, createdAt: 1, updatedAt: 1 };

describe("local project identifiers", () => {
  it("accepts local:<slug> and keeps it apart from owner/name", () => {
    for (const id of ["local:rhino", "local:a", "local:rhino-flows-2", `local:${"a".repeat(63)}`]) expect(LocalProjectId.safeParse(id).success, id).toBe(true);
    for (const id of ["local:", "local:-rhino", "local:Rhino", "local:rhino_flows", "local:rhino/flows", `local:${"a".repeat(64)}`, "rhino", "Local:rhino"]) {
      expect(LocalProjectId.safeParse(id).success, id).toBe(false);
    }
    expect(RepositoryName.safeParse("local:rhino").success).toBe(false);
    expect(LocalProjectId.safeParse("novan-xu/super-agent2").success).toBe(false);
    expect(ProjectName.safeParse("local:rhino").success).toBe(true);
    expect(ProjectName.safeParse("novan-xu/super-agent2").success).toBe(true);
    expect(ProjectName.safeParse("rhino").success).toBe(false);
    expect(projectOf("local:rhino")).toEqual({ kind: "local", id: "local:rhino" });
    expect(projectOf("novan-xu/super-agent2")).toEqual({ kind: "github", repository: "novan-xu/super-agent2" });
    expect(projectOf("rhino")).toBeUndefined();
    expect(isLocalProjectId("local:rhino")).toBe(true);
    expect(isLocalProjectId(null)).toBe(false);
  });

  it("lets topics and tickets reference either project kind", () => {
    const conversation = { id: "topic", title: "Rhino", state: "idle", provider: null, createdAt: 1, updatedAt: 1 };
    const list = ConversationList.parse({ brain: { linked: true }, conversations: [{ ...conversation, repository: "local:rhino" }], repositories: ["local:rhino", "owner/name"] });
    expect(list.conversations[0]?.repository).toBe("local:rhino");
    expect(Ticket.shape.project.safeParse("local:rhino").success).toBe(true);
    expect(Ticket.shape.project.safeParse("owner/name").success).toBe(true);
    expect(Ticket.shape.repository.safeParse("local:rhino").success).toBe(false);
  });

  it("derives slugs from names and refuses local projects for code tools", () => {
    expect(localProjectSlug("Rhino Flows (V2)")).toBe("rhino-flows-v2");
    expect(localProjectSlug("工程流程")).toBe("project");
    expect(localProjectSlug("Café")).toBe("cafe");
    expect(LocalProjectCreate.safeParse({ name: "Rhino", path: "V:\\Rhino" }).success).toBe(true);
    expect(LocalProjectCreate.safeParse({ name: "Rhino", path: "" }).success).toBe(false);
    expect(LocalProjectCreate.safeParse({ name: "Rhino", path: "V:\\Rhino", slug: "local:rhino" }).success).toBe(false);
    expect(localProjectRefusal("local:rhino", "file_issue")).toContain("no GitHub issues or pull requests");
    expect(localProjectRefusal("owner/name", "file_issue")).toBeUndefined();
  });
});

describe("local project reach", () => {
  const reach = (reachable: boolean, path = project.path) => ({ localProjects: [{ id: project.id, path, reachable }] });

  it("lists the online, allowed machines that report the current path reachable", () => {
    const machines = [
      { name: "pc", online: true, report: reach(true) },
      { name: "mac", online: true, report: reach(false) },
      { name: "laptop", online: false, report: reach(true) },
      { name: "old", online: true, report: {} },
      { name: "moved", online: true, report: reach(true, "W:\\Rhino") },
      { name: "none", online: true, report: null },
    ];
    expect(localProjectMachines(project, machines)).toEqual(["pc"]);
    expect(localProjectMachines({ ...project, machines: ["mac"] }, machines)).toEqual([]);
    expect(localProjectMachines({ ...project, active: false }, machines)).toEqual([]);
  });

  it("sends each machine only the active projects it is allowed to work in", () => {
    const others = [{ ...project, id: "local:other", machines: ["mac"] }, { ...project, id: "local:gone", active: false }];
    expect(localProjectTargets([project, ...others], "pc")).toEqual([{ id: "local:rhino", path: "V:\\Rhino" }]);
    expect(localProjectTargets([project, ...others], "mac").map(({ id }) => id)).toEqual(["local:rhino", "local:other"]);
  });

  it("carries reach in machine reports and the registry in hub messages", () => {
    const report = MachineReport.parse({
      hostname: "pc", platform: "win32", release: "1", arch: "x64", user: "owner", slots: { total: 1, free: 1 }, programs: [],
      localProjects: [{ id: "local:rhino", path: "V:\\Rhino", reachable: false, problem: "not-found" }],
    });
    expect(report.localProjects).toEqual([{ id: "local:rhino", path: "V:\\Rhino", reachable: false, problem: "not-found" }]);
    const message = { type: "projects.set", projects: [{ id: "local:rhino", path: "V:\\Rhino" }] };
    expect(HubToRunner.parse(message)).toEqual(message);
    expect(HubToRunner.safeParse({ type: "projects.set", projects: [{ id: "rhino", path: "V:\\Rhino" }] }).success).toBe(false);
  });
});

describe("local project files", () => {
  const workstreams = [{ id: "eps", name: "EPS drawings", path: "01_EPS drawings" }];

  it("validates the template's project and check declarations", () => {
    const files = new Map(localProjectTemplate({ id: "local:met", name: "MET", workstreams }).map((file) => [file.path, file.content]));
    const declared = readLocalProjectFile(files.get(localProjectFile)!);
    expect(declared).toMatchObject({ schema: 2, id: "local:met", name: "MET", workstreams, sources: [], protected: [], largeFileBytes: 5 * 1024 * 1024 });
    expect(declared?.binaryPatterns).toEqual(expect.arrayContaining(["*.3dm", "*.dwg", "*.pdf", "*.zip"]));
    expect(declared?.readOnly).toEqual(expect.arrayContaining(["AGENTS.md", "docs/**", "shared/**", ".superagent2/**"]));
    expect(declared?.appendOnly).toEqual(["inputs/**", "{workstream}/inputs/**"]);
    expect(LocalCheckFile.parse(JSON.parse(files.get(localCheckFile)!))).toEqual({ command: "node .superagent2/check.mjs" });
    expect([...files.values()].every((content) => !content.includes("\r"))).toBe(true);
    expect([...files.keys()]).toEqual(expect.arrayContaining([
      "AGENTS.md", "docs/status.md", "docs/decisions.md", ".gitattributes", ".gitignore", ".superagent2/check.mjs", "inputs/.gitkeep", "shared/.gitkeep",
      "01_EPS drawings/docs/status.md", "01_EPS drawings/docs/decisions.md", "01_EPS drawings/docs/method.md", "01_EPS drawings/docs/log.md",
      "01_EPS drawings/inputs/.gitkeep", "01_EPS drawings/config/.gitkeep", "01_EPS drawings/tools/.gitkeep", "01_EPS drawings/runs/.gitkeep", "01_EPS drawings/deliverables/.gitkeep", "01_EPS drawings/archive/.gitkeep",
    ]));
  });

  it("expands the workstream placeholder only for a run of that workstream", () => {
    const file = localProjectFileFor({ id: "local:met", name: "MET", workstreams });
    expect(expandPatterns(file.appendOnly, "01_EPS drawings")).toEqual(["inputs/**", "01_EPS drawings/inputs/**"]);
    expect(expandPatterns(file.appendOnly, null)).toEqual(["inputs/**"]);
  });

  it("accepts sources outside the folder and refuses any other pattern that leaves it", () => {
    const valid = localProjectFileFor({ id: "local:met", name: "MET", workstreams });
    expect(LocalProjectFile.safeParse({ ...valid, sources: [{ name: "wireframe", path: "../MET - Wireframe.3dm", kind: "file" }, { name: "shop-dwgs", path: "../../../04-Shop-DWGs", kind: "folder" }] }).success).toBe(true);
    expect(LocalProjectFile.safeParse({ ...valid, sources: [{ name: "abs", path: "V:/MET/model.3dm", kind: "file" }] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, sources: [{ name: "a", path: "x", kind: "file" }, { name: "a", path: "y", kind: "file" }] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, writable: ["../other/**"] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, appendOnly: ["{workstream}/../x/**"] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, writable: ["/etc/**"] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, writable: ["{other}/**"] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, readOnly: ["C:/inputs/**"] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, readOnly: ["inputs\\**"] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, binaryPatterns: ["!keep.pdf"] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, protected: ["V:\\Shared\\standards.xlsx", "../standards/layers.json"] }).success).toBe(true);
    expect(LocalProjectFile.safeParse({ ...valid, extra: true }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, schema: 1 }).success).toBe(false);
    expect(readLocalProjectFile("not json")).toBeUndefined();
    expect(LocalCheckFile.safeParse({ command: "node .superagent2/check.mjs", platform: "windows" }).success).toBe(true);
    expect(LocalCheckFile.safeParse({ command: "", platform: "windows" }).success).toBe(false);
    expect(LocalCheckFile.safeParse({ command: "node .superagent2/check.mjs", platform: "linux" }).success).toBe(false);
  });

  it("validates workstreams and derives their identifiers from names", () => {
    const valid = localProjectFileFor({ id: "local:met", name: "MET", workstreams });
    expect(LocalProjectFile.safeParse({ ...valid, workstreams: [...workstreams, { id: "eps", name: "Again", path: "Other" }] }).success).toBe(false);
    expect(LocalProjectFile.safeParse({ ...valid, workstreams: [...workstreams, { id: "two", name: "Again", path: "01_eps DRAWINGS" }] }).success).toBe(false);
    for (const path of ["docs", "Inputs", "shared", ".superagent2", "a/b", "trailing ", "x."]) {
      expect(LocalProjectFile.safeParse({ ...valid, workstreams: [{ id: "bad", name: "Bad", path }] }).success, path).toBe(false);
    }
    expect(workstreamSlug("02_STN surfaces")).toBe("stn-surfaces");
    expect(workstreamSlug("嵌件")).toBe("workstream");
    const resolved = resolveWorkstreams([{ name: "02_STN surfaces" }, { name: "STN surfaces", path: "03 STN" }, { id: "embed", name: "Embed take-off" }]);
    expect(resolved).toEqual({ ok: true, workstreams: [
      { id: "stn-surfaces", name: "02_STN surfaces", path: "02_STN surfaces" },
      { id: "stn-surfaces-2", name: "STN surfaces", path: "03 STN" },
      { id: "embed", name: "Embed take-off", path: "Embed take-off" },
    ] });
    expect(resolveWorkstreams([{ name: "A" }, { name: "a" }])).toMatchObject({ ok: false });
    expect(resolveWorkstreams([{ id: "x", name: "A" }, { id: "x", name: "B" }])).toMatchObject({ ok: false });
  });

  it("treats first-level folders as workstreams without registration, leaving out reserved names", () => {
    const declared = [{ id: "door-location", name: "Doors", path: "01_Doors" }];
    const folders = ["04_door location", "01_Doors", "docs", "Inputs", ".git", ".vscode", "node_modules", "05 door location", "嵌件", "project", "trailing.", "02_stn"];
    expect(implicitWorkstreams(declared, folders)).toEqual([
      { id: "stn", name: "02_stn", path: "02_stn" },
      { id: "door-location-2", name: "04_door location", path: "04_door location" },
      { id: "door-location-3", name: "05 door location", path: "05 door location" },
      { id: "project-work", name: "project", path: "project" },
      { id: "workstream", name: "嵌件", path: "嵌件" },
    ]);
    expect(implicitWorkstreams([], Array.from({ length: 60 }, (_, index) => `folder ${String(index).padStart(2, "0")}`))).toHaveLength(50);
    expect(knownWorkstreams({ workstreams: declared, implicit: [{ id: "stn", name: "02_stn", path: "02_stn" }] })).toEqual([
      { id: "door-location", name: "Doors", path: "01_Doors" },
      { id: "stn", name: "02_stn", path: "02_stn", implicit: true },
    ]);
    expect(TicketWorkstream.safeParse("project").success).toBe(false);
    expect(StoredWorkstream.safeParse("project").success).toBe(true);
    expect(Ticket.shape.workstream.safeParse("project").success).toBe(true);
  });
});
