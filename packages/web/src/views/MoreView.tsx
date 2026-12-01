import { text } from "@super-agent2/catalog";
import type { PageRoute, SettingsSnapshot } from "@super-agent2/protocol";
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
}

export function MoreView({ navigate, settings, memoryCount, allowance, status }: MoreViewProps) {
  const machines = settings?.machines ?? [];
  const entry = (route: PageRoute, label: string, icon: IconName, badge?: ReactNode) => {
    const localRemote = route.view === "remote" && remoteName() !== undefined;
    return <a className="nav-btn" href={localRemote ? "/remote" : pagePath(route)}
      onClick={localRemote ? undefined : (event) => followLink(event, () => navigate(route))}>
      <Icon name={icon} /><span className="nav-label">{label}</span>{badge}<Icon name="chev" size={16} />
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
