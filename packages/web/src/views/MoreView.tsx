import { text } from "@super-agent2/catalog";
import { remotePeerPrefix, type PageRoute, type PeerStatus, type SettingsSnapshot } from "@super-agent2/protocol";
import type { ReactNode } from "react";
import { onlineCount, settingsGroups } from "../live/settings.js";
import { pagePath, remoteName } from "../parts/app-path.js";
import { Icon, type IconName } from "../parts/icons.js";
import type { Navigate } from "../parts/route.js";
import { followLink } from "../parts/Shell.js";
import { sectionIcons } from "./settings-sections.js";

interface MoreViewProps {
  readonly navigate: Navigate;
  readonly settings: SettingsSnapshot | null;
  readonly memoryCount: number;
  readonly allowance: ReactNode;
  readonly status: ReactNode;
  readonly peers: readonly PeerStatus[];
  readonly settingsOnly?: boolean;
}

export function MoreView({ navigate, settings, memoryCount, allowance, status, peers, settingsOnly = false }: MoreViewProps) {
  const machines = settings?.machines ?? [];
  const entry = (route: PageRoute, label: string, icon: IconName, badge?: ReactNode) => {
    const localRemote = route.view === "remote" && remoteName() !== undefined;
    const solePeer = route.view === "remote" && peers.length === 1 ? peers[0] : undefined;
    const offline = solePeer !== undefined && !solePeer.online;
    const href = localRemote ? "/remote" : route.view === "remote" && solePeer?.online ? `${remotePeerPrefix(solePeer.name)}/` : pagePath(route);
    return <a className="settings-link" href={href} aria-disabled={offline || undefined}
      onClick={localRemote || solePeer?.online ? undefined : (event) => {
        if (offline) event.preventDefault();
        else followLink(event, () => navigate(route));
      }}>
      <span className="settings-link-label">
        <span className="settings-link-icon"><Icon name={icon} /></span>
        <span className="settings-link-text">{label}{offline ? ` · ${text("remote.offline")}` : ""}</span>
      </span>
      <span className="settings-link-value">{badge}<Icon name="chev" size={16} /></span>
    </a>;
  };
  return <div className="page more-page">
    <nav className="more-nav" aria-label={text(settingsOnly ? "navigation.settings" : "navigation.more")}>
      {settingsOnly ? null : <ul className="settings-link-group settings-link-group-inset">
        <li>{entry({ view: "remote" }, text("navigation.remote"), "screen")}</li>
        <li>{entry({ view: "flows" }, text("navigation.flows"), "flow")}</li>
      </ul>}
      {settingsGroups.map(({ group, sections }) => <section className="settings-link-section" key={group} aria-labelledby={`more-${group}`}>
        <h2 className="settings-link-section-title" id={`more-${group}`}>{text(`settings.group.${group}`)}</h2>
        <ul className="settings-link-group settings-link-group-inset">
          {sections.map((section) => <li key={section}>
            {entry({ view: "settings", section }, text(`settings.section.${section}`), sectionIcons[section],
              section === "machines" && machines.length > 0 ? <span>{onlineCount(machines)}/{machines.length}</span>
                : section === "memory" && memoryCount > 0 ? <span className="settings-nav-count is-hot">{memoryCount}</span> : undefined)}
          </li>)}
        </ul>
      </section>)}
    </nav>
    {settingsOnly ? null : <div className="more-status">{allowance}{status}</div>}
  </div>;
}
