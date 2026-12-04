import { text } from "@super-agent2/catalog";
import { gitHubAccounts, type SettingsSnapshot } from "@super-agent2/protocol";
import { useEffect, useId, useState } from "react";
import { ItemGroup, SettingsLinkRow, SettingsRow, SettingsSection, SwitchField } from "../../ui/Settings.js";
import { Caption, type PageContext, PendingChanges, type SettingsActions, useDetailTitle } from "./common.js";

type Repository = SettingsSnapshot["repositories"][number];

function shortName(row: Repository): string {
  return row.alias || (row.repository.split("/").at(-1) ?? row.repository);
}

function RepositoryRows({ rows, empty, page }: { readonly rows: readonly Repository[]; readonly empty: string; readonly page: PageContext }) {
  if (rows.length === 0) return <Caption>{empty}</Caption>;
  return <ItemGroup>
    {rows.map((row) => <SettingsLinkRow key={row.repository} link={page.at(row.repository)} label={text("settings.open", { name: row.repository })}
      title={shortName(row)} description={<span className="repository-path mono">{row.repository}</span>}
      value={<span className="settings-link-value mono">{row.account}</span>} />)}
  </ItemGroup>;
}

function RepositoryList({ settings, page }: { readonly settings: SettingsSnapshot; readonly page: PageContext }) {
  const [expanded, setExpanded] = useState(false);
  const pinned = settings.repositories.filter((row) => row.pinned);
  const archived = settings.repositories.filter((row) => !row.pinned);
  return <>
    <SettingsSection title={text("repositories.pinned")}>
      <RepositoryRows rows={pinned} empty={text("repositories.emptyPinned")} page={page} />
    </SettingsSection>
    <SettingsSection title={text("repositories.archivedCount", { count: archived.length })} actions={
      <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-sm repository-group-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {text(expanded ? "repositories.hide" : "repositories.show")}
      </button>
    }>
      {expanded ? <RepositoryRows rows={archived} empty={text("repositories.emptyArchived")} page={page} /> : null}
    </SettingsSection>
  </>;
}

function RepositoryDetail({ row, actions }: { readonly row: Repository; readonly actions: SettingsActions }) {
  useDetailTitle(shortName(row));
  const id = useId();
  const [alias, setAlias] = useState(row.alias ?? "");
  const [sending, setSending] = useState(false);
  useEffect(() => setAlias(row.alias ?? ""), [row.alias]);
  const dirty = alias.trim() !== (row.alias ?? "");
  const run = (update: () => Promise<boolean>, done?: () => void) => {
    setSending(true);
    void update().then((ok) => { if (ok) done?.(); }).finally(() => setSending(false));
  };
  const saveAlias = () => {
    const value = alias.trim();
    run(() => actions.setAlias(row.repository, value || null), () => {
      setAlias(value);
      actions.notify(text("settings.saved"), "success");
    });
  };
  return <SettingsSection title={text("repositories.details")}>
    <form onSubmit={(event) => { event.preventDefault(); if (dirty && !sending) saveAlias(); }}>
      <ItemGroup>
        <SettingsRow title={text("repositories.aliasTitle")} labelFor={`${id}-alias`} className="settings-field-row" description={<span className="mono">{row.repository}</span>}>
          <input className="ui-input settings-wide-input" data-size="sm" id={`${id}-alias`} aria-label={text("repositories.alias", { repository: row.repository })}
            placeholder={row.repository.split("/").at(-1)} value={alias} maxLength={40} disabled={sending}
            onChange={(event) => setAlias(event.target.value)} />
        </SettingsRow>
        <SettingsRow title={text("repositories.accountTitle")} labelFor={`${id}-account`}>
          <select className="ui-native-select settings-modal-select mono" data-size="sm" id={`${id}-account`} aria-label={text("repositories.account", { repository: row.repository })}
            value={row.account} disabled={sending} onChange={(event) => {
              const account = gitHubAccounts.find((item) => item === event.target.value);
              if (account !== undefined && account !== row.account) run(() => actions.setAccount(row.repository, account));
            }}>
            {gitHubAccounts.map((account) => <option key={account} value={account}>{account}</option>)}
          </select>
        </SettingsRow>
        <SwitchField label={text("repositories.pinned")} description={text("repositories.pinnedHelp")} checked={row.pinned} disabled={sending}
          onChange={(pinned) => run(() => actions.setPinned(row.repository, pinned))} />
        <SwitchField label={text("repositories.contributorTitle")} description={text("repositories.contributorHelp")} checked={row.contributor === true} disabled={sending}
          onChange={(contributor) => run(async () => {
            const outcome = await actions.setContributor(row.repository, contributor);
            if (outcome === "busy") actions.notify(text("repositories.contributorBusy"), "error");
            return outcome === "saved";
          })} />
      </ItemGroup>
    </form>
    <PendingChanges dirty={dirty} busy={sending} reset={() => setAlias(row.alias ?? "")} save={saveAlias} />
  </SettingsSection>;
}

export function RepositoriesPage({ settings, actions, page, detail }: { readonly settings: SettingsSnapshot; readonly actions: SettingsActions; readonly page: PageContext; readonly detail: string | undefined }) {
  const row = detail === undefined ? undefined : settings.repositories.find((item) => item.repository === detail);
  if (row !== undefined) return <RepositoryDetail key={row.repository} row={row} actions={actions} />;
  return <RepositoryList settings={settings} page={page} />;
}
