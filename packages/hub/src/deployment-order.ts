import { mergedCommit, ticketReference, type GeneratedText, type Ticket } from "@super-agent2/protocol";
import type { HubDatabase } from "./database.js";
import type { Comparison, GitHubApi } from "./github-api.js";
import { mergedCommitFor, short } from "./task-tickets.js";

type Decision =
  | { kind: "run"; commit: string }
  | { kind: "skip"; commit: string; report: GeneratedText }
  | { kind: "wait"; reason: GeneratedText; notify?: boolean; checking?: boolean };

interface Candidate {
  ticket: Ticket;
  commit: string;
}

export function isDeployment(ticket: Ticket): boolean {
  return ticket.deploys && !ticket.localBuild;
}

const checking: Decision = {
  kind: "wait", checking: true,
  reason: { en: "Checking deployment order on GitHub.", zh: "正在通过 GitHub 核对部署顺序。" },
};

function blocked(en: string, zh: string): Decision {
  return { kind: "wait", reason: { en, zh }, notify: true };
}

function behind(ticket: Ticket, included: boolean): Decision {
  const reference = ticketReference(ticket);
  return {
    kind: "wait",
    reason: included
      ? { en: `Waiting for ticket ${reference}, which includes this commit, to deploy successfully.`, zh: `工单 ${reference} 包含本次提交，等它部署成功后即可跳过本次部署。` }
      : { en: `Waiting for ticket ${reference} to finish deploying this repository.`, zh: `正在等待同一仓库的部署工单 ${reference} 结束。` },
  };
}

export function createDeploymentOrder(database: HubDatabase, forge: (repository: string) => GitHubApi) {
  const latest = database.connection.prepare(`
    SELECT k.commit_sha FROM ticket_tasks k JOIN tickets t ON t.id = k.ticket_id
    JOIN ticket_moves m ON m.ticket_id = t.id AND m.from_state = 'working' AND m.to_state = 'delivered'
    WHERE t.repository = ? COLLATE NOCASE AND k.deploys = 1 AND k.local_build = 0
    ORDER BY m.rowid DESC LIMIT 1`);
  const reads = new Map<string, { value?: string | null }>();

  function order(index: ReadonlyMap<number, Ticket>, ready: readonly Ticket[], schedule: (task: Promise<void>) => void) {
    const decisions = new Map<number, Decision>();
    const used = new Set<string>();
    function read<T extends string>(key: string, load: () => Promise<T | null>): T | null | undefined {
      used.add(key);
      const existing = reads.get(key);
      if (existing) return existing.value as T | null | undefined;
      const entry: { value?: T | null } = {};
      reads.set(key, entry);
      schedule(Promise.resolve().then(load).then((result) => { entry.value = result; }, () => { entry.value = null; }));
      return undefined;
    }

    const waiting = ready.filter(isDeployment);
    if (!waiting.length) {
      reads.clear();
      return decisions;
    }
    const active = new Map<string, Ticket>();
    for (const ticket of index.values()) {
      if (isDeployment(ticket) && ticket.repository && (ticket.state === "working" || ticket.state === "stuck")) {
        active.set(ticket.repository.toLowerCase(), ticket);
      }
    }
    for (const [name, queue] of Map.groupBy(waiting, (ticket) => ticket.repository!.toLowerCase())) {
      const running = active.get(name);
      if (running) {
        for (const ticket of queue) decisions.set(ticket.id, behind(running, false));
        continue;
      }
      const repository = queue[0]!.repository!;
      const deployed = latest.get(repository)?.["commit_sha"] as string | null | undefined;
      const compare = (base: string, head: string): Comparison | null | undefined =>
        base === head ? "identical" : read(JSON.stringify([name, base, head]), () => forge(repository).compare(repository, base, head));
      const candidates: Candidate[] = [];
      let pending = false;
      for (const ticket of queue) {
        const ref = ticket.commitRef ?? "HEAD";
        const commit = ticket.commit ?? (ref === mergedCommit ? mergedCommitFor(ticket, (id) => index.get(id))
          : /^[a-f0-9]{40}$/i.test(ref) ? ref : read(JSON.stringify([name, ticket.id, ref]), () => forge(repository).commit(repository, ref)));
        if (commit === undefined) {
          pending = true;
          continue;
        }
        if (commit === null || deployed === null) {
          decisions.set(ticket.id, blocked("The deployment target or last deployed commit is unknown.", "无法确认目标提交或上次部署的提交，已暂停部署。"));
          continue;
        }
        const relation = deployed === undefined ? "ahead" : compare(deployed, commit);
        if (relation === undefined) {
          pending = true;
        } else if (relation === "ahead") {
          candidates.push({ ticket, commit });
        } else if (relation === "behind" || relation === "identical") {
          const current = short(deployed!);
          decisions.set(ticket.id, { kind: "skip", commit, report: {
            en: `Skipped deployment because the deployed commit ${current} already includes ${short(commit)}.`,
            zh: `已部署的提交 ${current} 已包含目标提交 ${short(commit)}，跳过本次部署。`,
          } });
        } else {
          const pair = `${short(deployed!)} / ${short(commit)}`;
          decisions.set(ticket.id, relation === "diverged"
            ? blocked(`The deployed and requested commits have diverged (${pair}).`, `已部署的提交与目标提交历史分叉（${pair}），已暂停部署。`)
            : blocked(`GitHub could not confirm the deployment order (${pair}).`, `GitHub 暂时无法确认提交先后顺序（${pair}），稍后重试。`));
        }
      }

      const covered = new Set<number>();
      let next: Candidate | undefined;
      for (const candidate of candidates.sort((a, b) => a.ticket.id - b.ticket.id)) {
        if (!next) {
          next = candidate;
          continue;
        }
        const relation = compare(next.commit, candidate.commit);
        if (relation === undefined) {
          pending = true;
          break;
        }
        if (relation === "ahead") {
          covered.add(next.ticket.id);
          next = candidate;
        } else if (relation === "behind" || relation === "identical") {
          covered.add(candidate.ticket.id);
        }
      }
      if (next && !pending) {
        decisions.set(next.ticket.id, { kind: "run", commit: next.commit });
        for (const other of candidates) {
          if (other === next) continue;
          decisions.set(other.ticket.id, behind(next.ticket, covered.has(other.ticket.id)));
        }
      }
      for (const ticket of queue) {
        if (!decisions.has(ticket.id)) decisions.set(ticket.id, checking);
      }
    }
    for (const key of reads.keys()) if (!used.has(key)) reads.delete(key);
    return decisions;
  }

  function retry() {
    for (const [key, entry] of reads) {
      if (entry.value === null || entry.value === "unknown") reads.delete(key);
    }
  }

  return { order, retry };
}
