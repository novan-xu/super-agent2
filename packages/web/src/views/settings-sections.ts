import type { PageRoute, SettingsSection, SettingsSnapshot } from "@super-agent2/protocol";
import type { IconName } from "../parts/icons.js";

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
