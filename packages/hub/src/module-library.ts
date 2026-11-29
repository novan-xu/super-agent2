import {
  defaultModuleLibrary,
  draftModule,
  type FlowDefinition,
  type FlowNode,
  type FlowProblem,
  isPromotable,
  ModuleBundle,
  moduleFolder,
  moduleFolderProblems,
  moduleLibraryTemplate,
  ModuleManifest,
  moduleNodeProblems,
  type ModulePin,
  type ModulePromotion,
  type ModuleLibraryState,
  type ModuleSummary,
  moduleBundleBytes,
  moduleFileLimit,
  parseModuleTag,
  compareModuleVersions,
  promotionIssue,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import type { GitHubApi } from "./github-api.js";
import { FlowRefused, type Flows } from "./flows.js";

export type ModuleForge = Pick<GitHubApi, "repository" | "createRepository" | "putFile" | "tags" | "tree" | "fileText" | "createIssue">;

export class ModuleRefused extends Error {
  constructor(message: string, readonly code: "not_found" | "conflict" | "invalid" | "unavailable") {
    super(message);
  }
}

interface ModuleLibraryOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly flows: Flows;
  readonly forge: (library: string) => ModuleForge | string;
  readonly created?: ((library: string) => void) | undefined;
}

export interface ModuleLibrary {
  state(): ModuleLibraryState;
  enable(library: string): Promise<ModuleLibraryState>;
  refresh(): Promise<ModuleLibraryState>;
  bundle(pin: ModulePin): ModuleBundle | undefined;
  bundles(definition: FlowDefinition): ModuleBundle[];
  problems(definition: FlowDefinition): FlowProblem[];
  promote(flow: string, node: string, id?: string): Promise<ModulePromotion>;
  promotions(flow: string): ModulePromotion[];
}

const LibraryRow = z.object({ library: z.string(), refreshed_at: z.number().int().nullable(), problems: z.string() });
const VersionRow = z.object({ library: z.string(), id: z.string(), version: z.string(), commit_sha: z.string(), manifest: z.string(), files: z.string() });
const PromotionRow = z.object({ flow: z.string(), node: z.string(), library: z.string(), id: z.string(), version: z.string(), issue: z.number().int(), url: z.string(), created_at: z.number().int() });

const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export function createModuleLibrary({ database, clock, flows, forge, created }: ModuleLibraryOptions): ModuleLibrary {
  const { connection } = database;
  const selectLibrary = connection.prepare("SELECT library, refreshed_at, problems FROM module_library WHERE id = 1");
  const upsertLibrary = connection.prepare("INSERT INTO module_library (id, library, refreshed_at, problems) VALUES (1, ?, NULL, '[]') ON CONFLICT (id) DO UPDATE SET library = excluded.library, refreshed_at = NULL, problems = '[]'");
  const markRefreshed = connection.prepare("UPDATE module_library SET refreshed_at = ?, problems = ? WHERE id = 1");
  const selectCurrent = connection.prepare("SELECT * FROM module_versions WHERE library = ? AND current = 1");
  const selectVersion = connection.prepare("SELECT * FROM module_versions WHERE library = ? AND id = ? AND version = ? AND commit_sha = ?");
  const hasVersion = connection.prepare("SELECT 1 AS found FROM module_versions WHERE library = ? AND id = ? AND version = ? AND commit_sha = ?");
  const insertVersion = connection.prepare("INSERT INTO module_versions (library, id, version, commit_sha, manifest, files, current, fetched_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)");
  const clearCurrent = connection.prepare("UPDATE module_versions SET current = 0 WHERE library = ?");
  const setCurrent = connection.prepare("UPDATE module_versions SET current = 1 WHERE library = ? AND id = ? AND version = ? AND commit_sha = ?");
  const insertPromotion = connection.prepare("INSERT INTO module_promotions (flow, node, library, id, version, issue, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const selectPromotions = connection.prepare("SELECT * FROM module_promotions WHERE flow = ? ORDER BY created_at, rowid");

  const libraryRow = () => LibraryRow.optional().parse(selectLibrary.get());
  const rowOf = (raw: unknown) => {
    const row = VersionRow.parse(raw);
    return ModuleBundle.parse({ library: row.library, id: row.id, version: row.version, commit: row.commit_sha, manifest: JSON.parse(row.manifest), files: JSON.parse(row.files) });
  };
  const state = (): ModuleLibraryState => {
    const row = libraryRow();
    const modules = new Map<string, ModuleSummary>();
    if (row !== undefined) {
      for (const raw of selectCurrent.all(row.library)) {
        const bundle = rowOf(raw);
        const found = modules.get(bundle.id) ?? { library: bundle.library, id: bundle.id, versions: [] };
        found.versions.push({ version: bundle.version, commit: bundle.commit, manifest: bundle.manifest });
        modules.set(bundle.id, found);
      }
    }
    for (const summary of modules.values()) summary.versions.sort((a, b) => compareModuleVersions(b.version, a.version));
    return {
      library: row?.library ?? null,
      suggested: defaultModuleLibrary,
      modules: [...modules.values()].sort((a, b) => a.id.localeCompare(b.id)),
      problems: row === undefined ? [] : z.array(z.string()).parse(JSON.parse(row.problems)),
      refreshedAt: row?.refreshed_at ?? null,
    };
  };
  const api = (library: string): ModuleForge => {
    const found = forge(library);
    if (typeof found === "string") throw new ModuleRefused(found, "unavailable");
    return found;
  };
  const bundle = (pin: ModulePin) => {
    const raw = selectVersion.get(pin.library, pin.id, pin.version, pin.commit);
    return raw === undefined ? undefined : rowOf(raw);
  };

  const refresh = async (): Promise<ModuleLibraryState> => {
    const row = libraryRow();
    if (row === undefined) throw new ModuleRefused("Enable the module library first.", "conflict");
    const library = row.library;
    const github = api(library);
    const problems: string[] = [];
    let tags;
    try {
      tags = await github.tags(library);
    } catch (error) {
      throw new ModuleRefused(`The module library ${library} could not be read: ${reasonOf(error)}`, "unavailable");
    }
    const current: { id: string; version: string; commit: string }[] = [];
    for (const tag of tags) {
      const parsed = parseModuleTag(tag.name);
      if (parsed === undefined) continue;
      current.push({ ...parsed, commit: tag.commit });
      if (hasVersion.get(library, parsed.id, parsed.version, tag.commit) !== undefined) continue;
      try {
        const prefix = `${moduleFolder}/${parsed.id}/`;
        const entries = (await github.tree(library, tag.commit)).filter((entry) => entry.path.startsWith(prefix));
        if (entries.length > moduleFileLimit || entries.reduce((total, entry) => total + entry.size, 0) > moduleBundleBytes) {
          problems.push(`${tag.name}: the module is larger than ${moduleFileLimit} files or ${moduleBundleBytes / 1024} KiB`);
          continue;
        }
        const files: Record<string, string> = {};
        for (const entry of entries) files[entry.path.slice(prefix.length)] = (await github.fileText(library, entry.path, tag.commit)) ?? "";
        const found = moduleFolderProblems(parsed.id, files);
        const manifest = found.length > 0 ? ModuleManifest.safeParse(null) : ModuleManifest.safeParse(JSON.parse(files["module.json"]!));
        if (found.length === 0 && manifest.success && manifest.data.version !== parsed.version) found.push(`${parsed.id}/module.json: the version ${manifest.data.version} differs from the tag`);
        if (found.length > 0 || !manifest.success) {
          problems.push(...found.map((problem) => `${tag.name}: ${problem}`));
          continue;
        }
        insertVersion.run(library, parsed.id, parsed.version, tag.commit, JSON.stringify(manifest.data), JSON.stringify(files), clock.now());
      } catch (error) {
        problems.push(`${tag.name}: ${reasonOf(error)}`);
      }
    }
    connection.exec("BEGIN IMMEDIATE");
    try {
      clearCurrent.run(library);
      for (const item of current) setCurrent.run(library, item.id, item.version, item.commit);
      markRefreshed.run(clock.now(), JSON.stringify(problems.slice(0, 50)));
      connection.exec("COMMIT");
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
    return state();
  };

  const moduleNodes = (definition: FlowDefinition) => definition.graph.nodes.filter((node): node is Extract<FlowNode, { kind: "module" }> => node.kind === "module");

  return {
    state,
    bundle,
    refresh,
    enable: async (library) => {
      const github = api(library);
      try {
        if (await github.repository(library) === null) {
          await github.createRepository(library.split("/")[1]!);
          for (const file of moduleLibraryTemplate()) await github.putFile(library, file.path, file.content, `Add ${file.path}`);
          created?.(library);
        }
      } catch (error) {
        throw new ModuleRefused(`The module library ${library} could not be prepared: ${reasonOf(error)}`, "unavailable");
      }
      upsertLibrary.run(library);
      return refresh();
    },
    bundles: (definition) => moduleNodes(definition).flatMap((node) => {
      const found = bundle(node.module);
      return found === undefined ? [] : [found];
    }),
    problems: (definition) => moduleNodes(definition).flatMap((node) => {
      const found = bundle(node.module);
      if (found === undefined) {
        return [{ rule: "module" as const, node: node.id, message: `The module ${node.module.id} ${node.module.version} at ${node.module.commit.slice(0, 12)} is not in the library ${node.module.library}; refresh the library or choose another version.` }];
      }
      return moduleNodeProblems(node, found.manifest).map((message) => ({ rule: "module" as const, node: node.id, message }));
    }),
    promote: async (flow, node, given) => {
      const row = libraryRow();
      if (row === undefined) throw new ModuleRefused("Enable the module library first.", "conflict");
      const detail = flows.get(flow);
      if (detail === undefined) throw new FlowRefused("This flow does not exist.", "not_found");
      const definition = flows.revision(flow, detail.latestRevision)?.definition;
      const found = definition?.graph.nodes.find((item) => item.id === node);
      if (found === undefined || !isPromotable(found)) throw new ModuleRefused("Only a saved agent, script or check step can become a module.", "invalid");
      const draft = draftModule(found, given);
      const problems = moduleFolderProblems(draft.id, draft.files);
      if (problems.length > 0) throw new ModuleRefused(`The draft module is not valid: ${problems.join("; ")}`, "invalid");
      const issue = promotionIssue(draft, { flow: detail.title, node, project: detail.project });
      let filed;
      try {
        filed = await api(row.library).createIssue(row.library, issue.title, issue.body);
      } catch (error) {
        throw new ModuleRefused(`The issue could not be filed in ${row.library}: ${reasonOf(error)}`, "unavailable");
      }
      const now = clock.now();
      insertPromotion.run(flow, node, row.library, draft.id, draft.manifest.version, filed.number, filed.url, now);
      flows.announce(flow);
      return { flow, node, library: row.library, id: draft.id, version: draft.manifest.version, issue: filed.number, url: filed.url, createdAt: now };
    },
    promotions: (flow) => selectPromotions.all(flow).map((raw) => {
      const row = PromotionRow.parse(raw);
      return { flow: row.flow, node: row.node, library: row.library, id: row.id, version: row.version, issue: row.issue, url: row.url, createdAt: row.created_at };
    }),
  };
}
