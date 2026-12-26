import { text } from "@super-agent2/catalog";
import type { PageRoute, SettingsSection, SettingsSnapshot, Ticket } from "@super-agent2/protocol";
import { Fragment, type MouseEvent, type ReactNode, useCallback, useMemo, useState } from "react";
import type { Appearance } from "../live/appearance.js";
import type { PushPhase } from "../live/push.js";
import { firstSection, onlineCount, settingsGroups } from "../live/settings.js";
import { pagePath } from "../parts/app-path.js";
import { Icon, type IconName } from "../parts/icons.js";
import type { Navigate } from "../parts/route.js";
import { followLink } from "../parts/Shell.js";
import { SettingsNavGroupLabel, SettingsPageShell } from "../ui/Settings.js";
import { AppearancePage } from "./settings/AppearancePage.js";
import { Caption, DetailTitleProvider, type PageContext, type PageLink, type SettingsActions } from "./settings/common.js";
import { ConnectionsPage } from "./settings/ConnectionsPage.js";
import { MachinesPage } from "./settings/MachinesPage.js";
import { ModelsPage } from "./settings/ModelsPage.js";
import { NotificationsPage } from "./settings/NotificationsPage.js";
import { RepositoriesPage } from "./settings/RepositoriesPage.js";
import { UsagePage } from "./settings/UsagePage.js";

export type { SettingsActions, ToastTone } from "./settings/common.js";

export interface SettingsViewProps {
  readonly phone?: boolean;
  readonly history?: ReactNode;
  readonly memory: ReactNode;
  readonly allowance?: ReactNode;
  readonly sectionCounts: Readonly<Partial<Record<SettingsSection, number>>>;
  readonly section: SettingsSection | null;
  readonly detail?: string | undefined;
  readonly settings: SettingsSnapshot | null;
  readonly tickets: readonly Ticket[];
  readonly appearance: Appearance;
  readonly actions: SettingsActions;
  readonly navigate: Navigate;
  readonly now: number;
  readonly close?: ReactNode;
  readonly pageActions?: ReactNode;
  readonly titleChanged?: (title: string | null) => void;
  readonly push?: PushPhase;
  readonly togglePush?: () => void;
}

export const sectionIcons: Readonly<Record<SettingsSection, IconName>> = {
  machines: "machine",
  models: "hub",
  repositories: "repo",
  connections: "connect",
  appearance: "sun",
  usage: "hub",
  history: "history",
  memory: "memory",
  notifications: "bell",
};

export function settingsRoute(section: SettingsSection | null, detail?: string): PageRoute {
  if (section === null) return { view: "settings" };
  return detail === undefined ? { view: "settings", section } : { view: "settings", section, detail };
}

export function settingsSectionEnabled(section: SettingsSection, settings: SettingsSnapshot | null): boolean {
  if (section === "notifications") return settings?.pushCategories !== undefined;
  const features = settings?.features;
  if (features === undefined && settings !== null) return true;
  if (section === "models") return !!features && (features.workerPrograms.length > 0 || features.brainProviders.length > 0);
  if (section === "connections") return !!features && (
    features.brainProviders.length > 0 || settings?.accounts.some((account) => account.configured) === true
    || settings?.tickTickSync !== undefined
    || features.enabled.some((feature) => feature === "inboxSources" || feature === "appGateway")
  );
  return true;
}

function SettingsNav({ settings, active, counts, link }: {
  readonly settings: SettingsSnapshot | null;
  readonly active: SettingsSection;
  readonly counts: Readonly<Partial<Record<SettingsSection, number>>>;
  readonly link: (section: SettingsSection) => PageLink;
}) {
  const groups = settingsGroups
    .map((group) => ({ ...group, sections: group.sections.filter((item) => settingsSectionEnabled(item, settings)) }))
    .filter((group) => group.sections.length > 0);
  return <nav className="settings-modal-nav" aria-label={text("settings.sections")}>
    {groups.map((group) => <Fragment key={group.group}>
      <SettingsNavGroupLabel label={text(`settings.group.${group.group}`)} />
      {group.sections.map((item) => {
        const count = counts[item] ?? 0;
        const current = item === active;
        const target = link(item);
        return <a key={item} className="settings-modal-nav-item" href={target.href} onClick={target.open}
          aria-current={current ? "page" : undefined} data-selected={current ? "" : undefined}>
          <Icon name={sectionIcons[item]} />
          <span className="settings-modal-nav-label">{text(`settings.section.${item}`)}</span>
          {count > 0 ? <span className="settings-nav-count is-hot">{count}</span> : null}
          {item === "machines" && settings !== null && settings.machines.length > 0
            ? <span className="settings-nav-count">{`${onlineCount(settings.machines)}/${settings.machines.length}`}</span> : null}
        </a>;
      })}
    </Fragment>)}
  </nav>;
}

export function SettingsView({ section, detail, settings, tickets, appearance, actions, navigate, now, history, memory, allowance, sectionCounts, phone = false, close, pageActions, titleChanged, push = "hidden", togglePush }: SettingsViewProps) {
  const active = section ?? firstSection;
  const [detailTitle, setDetailTitle] = useState<string | null>(null);
  const showTitle = useCallback((title: string | null) => {
    setDetailTitle(title);
    titleChanged?.(title);
  }, [titleChanged]);
  const link = useCallback((target: SettingsSection | null, targetDetail?: string): PageLink => {
    const route = settingsRoute(target, targetDetail);
    return { href: pagePath(route), open: (event: MouseEvent<HTMLAnchorElement>) => followLink(event, () => navigate(route)) };
  }, [navigate]);
  const page = useMemo<PageContext>(() => ({
    at: (target) => link(active, target),
    go: (target) => navigate(settingsRoute(active, target)),
  }), [active, link, navigate]);
  const sectionTitle = text(`settings.section.${active}`);
  const body = (): ReactNode => {
    if (phone && settings !== null && !settingsSectionEnabled(active, settings)) return <Caption>{text("settings.sectionUnavailable")}</Caption>;
    if (active === "history") return history;
    if (active === "memory") return memory;
    if (active === "usage") return <UsagePage page={page} detail={detail} allowance={allowance} />;
    if (active === "appearance") return <AppearancePage appearance={appearance} choose={actions.setAppearance} clearCache={actions.clearCache} phone={phone} />;
    if (settings === null) return <Caption role="status">{text("settings.loading")}</Caption>;
    switch (active) {
      case "machines":
        return <MachinesPage settings={settings} tickets={tickets} actions={actions} page={page} detail={detail} now={now} />;
      case "models":
        return <ModelsPage settings={settings} actions={actions} page={page} detail={detail} />;
      case "repositories":
        return <RepositoriesPage settings={settings} actions={actions} page={page} detail={detail} />;
      case "connections":
        return <ConnectionsPage settings={settings} actions={actions} page={page} detail={detail} now={now} />;
      case "notifications":
        return settings.pushCategories === undefined ? null
          : <NotificationsPage settings={settings} actions={actions} page={page} detail={detail} now={now} push={push} togglePush={togglePush ?? (() => undefined)} />;
    }
  };
  const crumb = phone || detailTitle === null ? null : { title: sectionTitle, ...link(active) };
  return <SettingsPageShell
    phone={phone}
    heading={text("navigation.settings")}
    nav={phone ? undefined : <SettingsNav settings={settings} active={active} counts={sectionCounts} link={(item) => link(item)} />}
    close={close}
    title={detailTitle ?? sectionTitle}
    description={text(`settings.about.${active}`)}
    crumb={crumb}
    actions={pageActions}
    contentKey={`${active}:${detail ?? ""}`}
  >
    <DetailTitleProvider value={showTitle}>{body()}</DetailTitleProvider>
  </SettingsPageShell>;
}
