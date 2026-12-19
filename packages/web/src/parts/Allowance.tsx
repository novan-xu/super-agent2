import { text } from "@super-agent2/catalog";
import type { AllowanceReport } from "@super-agent2/protocol";
import { useContext } from "react";
import { providersOf, type ProviderView, type WindowView } from "../live/allowance.js";
import { FeatureContext, programForProvider } from "../live/features.js";
import { Icon } from "./icons.js";
import { ProviderLogo } from "./ProviderLogo.js";
import { RailPopover } from "./RailPopover.js";

function time(at: number): string {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
}
function resetTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${time(at)}`;
}
function remainingLabel(window: WindowView): string {
  return window.remaining === null ? text("allowance.unknown") : text("allowance.remaining", { percent: window.remaining });
}
function unavailableLabel(until: ProviderView["unavailableUntil"]): string | undefined {
  return until === undefined ? undefined : until === null ? text("allowance.unavailable") : text("allowance.unavailableUntil", { time: time(until) });
}
function updateLabel({ update, readAt }: ProviderView): string | undefined {
  if (!update || update.state === "current") return undefined;
  const reason = update.reason ?? "never";
  const status = update.state === "paused" ? text("allowance.paused") : text("allowance.stale", {
    reason: reason === "never" || reason === "expired" || reason === "noReader"
      ? text(`allowance.${reason}`)
      : text(`allowance.${reason}`, { machine: update.machine ?? "hub" }),
  });
  return readAt === null ? status : `${status} · ${text("allowance.last", { time: resetTime(readAt) })}`;
}
function Badge({ provider }: { readonly provider: ProviderView }) {
  return provider.update?.state === "stale" ? <svg className="allowance-badge" aria-hidden="true" viewBox="0 0 14 14">
    <path d="M7 3.5v4M7 10.5h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg> : null;
}
function Provider({ provider }: { readonly provider: ProviderView }) {
  const unavailable = unavailableLabel(provider.unavailableUntil);
  const update = updateLabel(provider);
  return <li className="allowance-provider">
    <span className="allowance-icon"><ProviderLogo provider={provider.id} className="allowance-provider-logo" /><Badge provider={provider} /></span>
    <div className="allowance-name"><strong>{provider.name}</strong>{provider.id === "dsh" ? <strong className={`allowance-text--${provider.tone}`}>{text("allowance.balance")} {provider.amount ?? text("allowance.unknown")}</strong> : null}</div>
    {update === undefined ? null : <div className={`allowance-note allowance-text--${provider.update?.state === "paused" ? "unknown" : "warn"}`}>{update}</div>}
    {unavailable === undefined ? null : <div className="allowance-note allowance-text--bad">{unavailable}</div>}
    {provider.windows.map((window) => <div className="allowance-window" data-tone={window.tone} key={window.name}>
      <span className="allowance-window-label">{text(`allowance.${window.name}`)}</span>
      <span className="allowance-track" aria-hidden="true">{window.remaining === null ? null : <span className="allowance-fill" style={{ inlineSize: `${window.remaining}%` }} />}</span>
      <strong className={`allowance-value allowance-text--${window.tone}`}>{remainingLabel(window)}</strong>
      <span className="allowance-reset">{window.resetsAt === null ? null : text("allowance.reset", { time: resetTime(window.resetsAt) })}</span>
    </div>)}
  </li>;
}
function useProviders(report: AllowanceReport | null, now: number): ProviderView[] {
  const features = useContext(FeatureContext);
  return providersOf(report, now).filter((row) => features === undefined || row.readAt !== null || row.update?.reason === "signedOut" || features.workerPrograms.includes(row.id)
    || features.brainProviders.some((provider) => programForProvider[provider] === row.id));
}
export function AllowanceRings({ report, now }: { readonly report: AllowanceReport | null; readonly now: number }) {
  const providers = useProviders(report, now);
  return providers.length === 0 ? null : <div className="allowance-rings">{providers.map((provider) => {
    const windows = provider.windows.filter((window) => window.remaining !== null).reverse();
    const detail = provider.windows.map((window) => `${text(`allowance.${window.name}`)} ${remainingLabel(window)}`).join("，");
    const label = [provider.name, unavailableLabel(provider.unavailableUntil), detail || provider.amount || text("allowance.unknown"), updateLabel(provider)].filter(Boolean).join(" ");
    return <RailPopover key={provider.id} label={label} ring trigger={<>
      <UsageRings provider={provider} windows={windows} />
      <ProviderLogo provider={provider.id} className="allowance-ring-logo" />
      <Badge provider={provider} />
    </>}>
      <div className="allowance-title"><Icon name="hub" />{text("allowance.title")}</div>
      <ul className="allowance-providers"><Provider provider={provider} /></ul>
    </RailPopover>;
  })}</div>;
}

const ring = { size: 34, stroke: 2.25, spacing: 4.5 };
const center = ring.size / 2;
const outerRadius = (ring.size - ring.stroke) / 2;

function UsageRings({ provider, windows }: { readonly provider: ProviderView; readonly windows: readonly WindowView[] }) {
  const hasBalance = provider.amount !== null;
  return <svg className="allowance-ring" viewBox={`0 0 ${ring.size} ${ring.size}`} fill="none" strokeWidth={ring.stroke} aria-hidden="true">
    {windows.length === 0 ? <circle className={hasBalance ? "allowance-ring-balance" : "allowance-ring-track"}
      data-tone={hasBalance ? provider.tone : "unknown"} cx={center} cy={center} r={outerRadius} pathLength="100" strokeDasharray={hasBalance ? undefined : "4 6"} />
      : windows.map((window, index) => {
        const radius = outerRadius - index * ring.spacing;
        return <g key={window.name} data-window={window.name}>
          <circle className="allowance-ring-track" cx={center} cy={center} r={radius} />
          {window.remaining === null || window.remaining === 0 ? null : <circle className="allowance-ring-value" data-tone={window.tone}
            cx={center} cy={center} r={radius} pathLength="100" strokeDasharray={`${window.remaining} 100`} strokeLinecap="round" />}
        </g>;
      })}
  </svg>;
}

export function AllowanceDetails({ report, now, refresh }: { readonly report: AllowanceReport | null; readonly now: number; readonly refresh: () => void }) {
  const providers = useProviders(report, now);
  return <details className="more-allowance">
    <summary className="nav-btn"><Icon name="hub" /><span className="nav-label">{text("allowance.title")}</span><Icon name="down" /></summary>
    <div className="allowance-panel">
      <div className="allowance-heading">
        <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" type="button" aria-label={text("allowance.refresh")} title={text("allowance.refresh")} onClick={refresh}><Icon name="history" /></button>
      </div>
      {providers.length === 0 ? <p className="muted">{text("allowance.unknown")}</p> : <ul className="allowance-providers">{providers.map((provider) => <Provider key={provider.id} provider={provider} />)}</ul>}
    </div>
  </details>;
}
