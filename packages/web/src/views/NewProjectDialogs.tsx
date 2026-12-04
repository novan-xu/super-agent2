import { text } from "@super-agent2/catalog";
import {
  type GitHubAccount,
  gitHubAccounts,
  type LocalProject,
  type LocalProjectCreate,
  type LocalProjectCreated,
  type LocalProjectCreateReply,
  localProjectMachines,
  type MachineStatus,
  RepositoryName,
  type RepositoryProject,
  type RepositoryProjectAdded,
} from "@super-agent2/protocol";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { Answer } from "../hub/api.js";
import { Icon } from "../parts/icons.js";
import { followLink } from "../parts/Shell.js";
import { SlidingTabs } from "../ui/SlidingTabs.js";

export interface NewProjectActions {
  readonly addRepository: (request: RepositoryProject) => Promise<Answer<RepositoryProjectAdded>>;
  readonly createLocal: (request: LocalProjectCreate) => Promise<Answer<LocalProjectCreateReply>>;
}

type Failed = Extract<Answer<never>, { ok: false }>;

function failureLine(failure: Failed): string {
  const reason = failure.reason === undefined ? "" : `：${failure.reason}`;
  if (failure.error === "conflict") return text("flows.form.failedConflict") + reason;
  if (failure.error === "not_found") return text("flows.form.failedNotFound") + reason;
  if (failure.error === "refused") return text("flows.form.failedRefused", { reason: failure.reason ?? "" });
  if (failure.error === "network") return text("failure.network");
  return text("flows.form.failedUnavailable") + reason;
}

function Modal({ open, close, title, children }: { readonly open: boolean; readonly close: () => void; readonly title: string; readonly children: ReactNode }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  return <dialog ref={dialog} className="ui-dialog-content ui-confirm-dialog flows-dialog" aria-labelledby={id} onClose={close} onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <header className="flows-dialog-head">
      <h2 id={id}>{title}</h2>
      <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" type="button" aria-label={text("flows.form.close")} onClick={() => dialog.current?.close()}><Icon name="x" /></button>
    </header>
    {open ? children : null}
  </dialog>;
}

const shortName = /^[A-Za-z0-9._-]{1,100}$/;

export function NewRepositoryDialog({ open, close, actions, done }: {
  readonly open: boolean;
  readonly close: () => void;
  readonly actions: NewProjectActions;
  readonly done: (repository: string) => void;
}) {
  const [mode, setMode] = useState<"link" | "create">("link");
  const [repository, setRepository] = useState("");
  const [account, setAccount] = useState<GitHubAccount>(gitHubAccounts[0]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const valid = mode === "link" ? RepositoryName.safeParse(repository.trim()).success : shortName.test(trimmed) && trimmed !== "." && trimmed !== "..";
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await actions.addRepository(mode === "link" ? { repository: repository.trim() } : { account, name: trimmed });
      if (!answer.ok) {
        setError(failureLine(answer));
        return;
      }
      setRepository("");
      setName("");
      done(answer.value.repository);
      close();
    } finally {
      setBusy(false);
    }
  };
  const dismiss = () => { setError(null); close(); };
  return <Modal open={open} close={dismiss} title={text("flows.form.repoTitle")}>
    <form className="flows-form" onSubmit={(event) => void submit(event)}>
      <SlidingTabs.Root value={mode} onChange={(next) => setMode(next === "create" ? "create" : "link")}>
        <SlidingTabs.List aria-label={text("flows.form.repoTitle")}>
          <SlidingTabs.Trigger value="link">{text("flows.form.repoLink")}</SlidingTabs.Trigger>
          <SlidingTabs.Trigger value="create">{text("flows.form.repoCreate")}</SlidingTabs.Trigger>
        </SlidingTabs.List>
      </SlidingTabs.Root>
      {mode === "link" ? <label className="flows-field">
        <span>{text("flows.form.repoName")}</span>
        <input className="ui-input" data-size="md" name="repository" value={repository} placeholder={text("flows.form.repoPlaceholder", { example: "owner/name" })} autoComplete="off" spellCheck={false} onChange={(event) => setRepository(event.target.value)} />
      </label> : <>
        <label className="flows-field">
          <span>{text("flows.form.account")}</span>
          <select className="ui-native-select" data-size="md" name="account" value={account} onChange={(event) => setAccount(event.target.value as GitHubAccount)}>
            {gitHubAccounts.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="flows-field">
          <span>{text("flows.form.repoNew")}</span>
          <input className="ui-input" data-size="md" name="name" value={name} autoComplete="off" spellCheck={false} onChange={(event) => setName(event.target.value)} />
        </label>
        <p className="muted">{text("flows.form.repoPrivate")}</p>
      </>}
      {error === null ? null : <p className="field-err" role="alert">{error}</p>}
      <div className="card-actions">
        <button className="ui-button ui-button-variant-outline ui-button-size-default" type="button" onClick={dismiss}>{text("flows.form.cancel")}</button>
        <button className="ui-button ui-button-variant-default ui-button-size-default" type="submit" disabled={busy || !valid}>{busy ? text("flows.form.creating") : text(mode === "link" ? "flows.form.repoLinkSubmit" : "flows.form.repoCreateSubmit")}</button>
      </div>
    </form>
  </Modal>;
}

type Reaching = Pick<LocalProject, "id" | "path" | "machines" | "active">;

export function reachRows(project: Reaching, machines: readonly MachineStatus[]): { readonly machine: string; readonly reachable: boolean; readonly problem: string | null }[] {
  const reaching = new Set(localProjectMachines(project, machines));
  return machines.filter((machine) => machine.online && (project.machines === null || project.machines.includes(machine.name))).map((machine) => {
    const reach = machine.report?.localProjects?.find((row) => row.id === project.id && row.path === project.path);
    return { machine: machine.name, reachable: reaching.has(machine.name), problem: reach?.problem === undefined ? null : text(`flows.problem.${reach.problem}`) };
  });
}

export function MachineReach({ project, machines }: { readonly project: Reaching; readonly machines: readonly MachineStatus[] }) {
  const rows = reachRows(project, machines);
  const reachable = rows.filter((row) => row.reachable);
  const problems = rows.filter((row) => !row.reachable && row.problem !== null);
  return <div className="flows-reach">
    <h3>{text("flows.machines")}</h3>
    {reachable.length === 0 ? <p className="muted">{text("flows.machinesNone")}</p> : <ul>
      {reachable.map((row) => <li key={row.machine}><span className="dot dot--ok" aria-hidden="true" /><span className="mono">{row.machine}</span></li>)}
    </ul>}
    {problems.length === 0 ? null : <ul>
      {problems.map((row) => <li key={row.machine}><span className="dot dot--warn" aria-hidden="true" /><span className="mono">{row.machine}</span><span className="muted">{row.problem}</span></li>)}
    </ul>}
  </div>;
}

type Adoption = Extract<LocalProjectCreateReply, { readonly adoption: unknown }>["adoption"];

export function NewLocalProjectDialog({ open, close, actions, machines, projects, done, ticketHref, openTicket }: {
  readonly open: boolean;
  readonly close: () => void;
  readonly actions: NewProjectActions;
  readonly machines: readonly MachineStatus[];
  readonly projects: readonly LocalProject[];
  readonly done: (project: string) => void;
  readonly ticketHref?: (ticket: number) => string;
  readonly openTicket?: (ticket: number) => void;
}) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [scaffold, setScaffold] = useState(true);
  const [adopt, setAdopt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<LocalProjectCreated | null>(null);
  const [adoption, setAdoption] = useState<Adoption | null>(null);
  const valid = name.trim() !== "" && path.trim() !== "";
  const finish = () => {
    setName("");
    setPath("");
    setScaffold(true);
    setAdopt(false);
    setError(null);
    setCreated(null);
    setAdoption(null);
    close();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await actions.createLocal({ name: name.trim(), path: path.trim(), ...(adopt ? { adopt: true as const } : scaffold ? { scaffold: true as const } : {}) });
      if (!answer.ok) {
        setError(failureLine(answer));
        return;
      }
      if ("adoption" in answer.value) {
        setAdoption(answer.value.adoption);
        return;
      }
      setCreated(answer.value);
      done(answer.value.project.id);
    } finally {
      setBusy(false);
    }
  };
  const project = created === null ? undefined : (projects.find((row) => row.id === created.project.id) ?? created.project);
  return <Modal open={open} close={finish} title={text("flows.form.localTitle")}>
    {adoption !== null ? <div className="flows-form">
      <p><strong>{text("flows.form.created")}</strong> <span className="z-badge z-badge-variant-secondary badge-mono">{adoption.name}</span></p>
      <p className="muted">{text("flows.form.adoptStarted", { reference: adoption.reference })}</p>
      <div className="card-actions">
        {ticketHref === undefined ? null : <a className="ui-button ui-button-variant-outline ui-button-size-default" href={ticketHref(adoption.ticket)} onClick={(event) => followLink(event, () => {
          finish();
          openTicket?.(adoption.ticket);
        })}>{text("flows.form.openAdoption")}</a>}
        <button className="ui-button ui-button-variant-default ui-button-size-default" type="button" onClick={finish}>{text("flows.form.done")}</button>
      </div>
    </div> : project === undefined || created === null ? <form className="flows-form" onSubmit={(event) => void submit(event)}>
      <label className="flows-field">
        <span>{text("flows.form.localName")}</span>
        <input className="ui-input" data-size="md" name="name" value={name} maxLength={80} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="flows-field">
        <span>{text("flows.form.localPath")}</span>
        <input className="ui-input mono" data-size="md" name="path" value={path} autoComplete="off" spellCheck={false} onChange={(event) => setPath(event.target.value)} />
        <small className="muted">{text("flows.form.localPathHint")}</small>
      </label>
      <label className="flows-check">
        <input type="checkbox" name="scaffold" checked={scaffold && !adopt} onChange={(event) => {
          setScaffold(event.target.checked);
          if (event.target.checked) setAdopt(false);
        }} />
        <span>{text("flows.form.scaffold")}</span>
      </label>
      <label className="flows-check">
        <input type="checkbox" name="adopt" checked={adopt} onChange={(event) => {
          setAdopt(event.target.checked);
          if (event.target.checked) setScaffold(false);
        }} />
        <span>{text("flows.form.adopt")}</span>
      </label>
      {error === null ? null : <p className="field-err" role="alert">{error}</p>}
      <div className="card-actions">
        <button className="ui-button ui-button-variant-outline ui-button-size-default" type="button" onClick={finish}>{text("flows.form.cancel")}</button>
        <button className="ui-button ui-button-variant-default ui-button-size-default" type="submit" disabled={busy || !valid}>{busy ? text("flows.form.creating") : text("flows.form.localSubmit")}</button>
      </div>
    </form> : <div className="flows-form">
      <p><strong>{text("flows.form.created")}</strong> <span className="z-badge z-badge-variant-secondary badge-mono">{project.name}</span></p>
      {created.scaffold === undefined ? null : <p className="muted">{created.scaffold.state === "created" ? text("flows.form.scaffoldCreated", { commit: created.scaffold.commit.slice(0, 8) }) : text("flows.form.scaffoldExisting")}</p>}
      <MachineReach project={project} machines={machines} />
      <div className="card-actions"><button className="ui-button ui-button-variant-default ui-button-size-default" type="button" onClick={finish}>{text("flows.form.done")}</button></div>
    </div>}
  </Modal>;
}
