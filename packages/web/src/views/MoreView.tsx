import { text } from "@super-agent2/catalog";
import { remotePeerPrefix, type PageRoute, type PeerStatus, type SettingsSnapshot } from "@super-agent2/protocol";
import type { ReactNode } from "react";
import { onlineCount, settingsGroups } from "../live/settings.js";
import { pagePath, remoteName } from "../parts/app-path.js";
import { Icon, type IconName } from "../parts/icons.js";
import type { Navigate } from "../parts/route.js";
import { followLink } from "../parts/Shell.js";
import { sectionIcons } from "./SettingsView.js";

interface MoreViewProps {
  readonly navigate: Navigate;
  readonly settings: SettingsSnapshot | null;
  readonly memoryCount: number;
  readonly allowance: ReactNode;
  readonly status: ReactNode;
  readonly peers: readonly PeerStatus[];
}

export function MoreView({ navigate, settings, memoryCount, allowance, status, peers }: MoreViewProps) {
  const machines = settings?.machines ?? [];
  const entry = (route: PageRoute, label: string, icon: IconName, badge?: ReactNode) => {
    const localRemote = route.view === "remote" && remoteName() !== undefined;
    const solePeer = route.view === "remote" && peers.length === 1 ? peers[0] : undefined;
    const offline = solePeer !== undefined && !solePeer.online;
    const href = localRemote ? "/remote" : route.view === "remote" && solePeer?.online ? `${remotePeerPrefix(solePeer.name)}/` : pagePath(route);
    return <a className="nav-btn" href={href} aria-disabled={offline || undefined}
      onClick={localRemote || solePeer?.online ? undefined : (event) => {
        if (offline) event.preventDefault();
        else followLink(event, () => navigate(route));
      }}>
      <Icon name={icon} /><span className="nav-label">{label}{offline ? ` · ${text("remote.offline")}` : ""}</span>{badge}<Icon name="chev" size={16} />
    </a>;
  };
  return <div className="page more-page">
    <nav className="more-nav" aria-label={text("navigation.more")}>
      <ul className="more-group">
        <li>{entry({ view: "remote" }, text("navigation.remote"), "screen")}</li>
        <li>{entry({ view: "flows" }, text("navigation.flows"), "flow")}</li>
      </ul>
      {settingsGroups.map(({ group, sections }) => <ul className="more-group" key={group}>
        {sections.map((section) => <li key={section}>
          {entry({ view: "settings", section }, text(`settings.section.${section}`), sectionIcons[section],
            section === "machines" && machines.length > 0 ? <span className="count">{onlineCount(machines)}/{machines.length}</span>
              : section === "memory" && memoryCount > 0 ? <span className="count count--hot">{memoryCount}</span> : undefined)}
        </li>)}
      </ul>)}
    </nav>
    <div className="more-status">{allowance}{status}</div>
  </div>;
}
