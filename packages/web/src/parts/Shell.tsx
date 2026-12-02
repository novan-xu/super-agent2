import { text } from "@super-agent2/catalog";
import { remotePeerPrefix, type PageRoute, type PageView, type PeerStatus } from "@super-agent2/protocol";
import { type MouseEvent, type ReactNode, useId } from "react";
import type { SocketStatus } from "../hub/socket.js";
import { Icon, type IconName, Logo } from "./icons.js";
import { RailPopover } from "./RailPopover.js";
import type { Navigate } from "./route.js";

interface Destination {
  readonly view: PageView;
  readonly icon: IconName;
  readonly label: string;
}

const transfer: Destination = { view: "transfer", icon: "clip", label: text("conversation.transfer") };
const tickets: Destination = { view: "tickets", icon: "inbox", label: text("navigation.tickets") };
const code: Destination = { view: "code", icon: "chat", label: text("conversation.code") };
const daily: Destination = { view: "daily", icon: "calendar", label: text("conversation.daily") };
const todos: Destination = { view: "todos", icon: "todos", label: text("navigation.todos") };
const more: Destination = { view: "more", icon: "more", label: text("navigation.more") };
const main: readonly Destination[] = [
  tickets, code, daily, transfer, todos,
  { view: "flows", icon: "flow", label: text("navigation.flows") },
];
const phoneDestinations = [todos, tickets, code, daily, transfer, more];

const remote: Destination = { view: "remote", icon: "screen", label: text("navigation.remote") };
const foot: readonly Destination[] = [{ view: "settings", icon: "gear", label: text("navigation.settings") }];

function mainDestinations(hasTransfer: boolean): readonly Destination[] {
  const available = hasTransfer ? main : main.filter(({ view }) => view !== "transfer");
  return available;
}

export function workspaceDestinations(hasTransfer: boolean): readonly Destination[] {
  return mainDestinations(hasTransfer);
}

export function viewOf(route: PageRoute, ticketFrom: PageView = "tickets"): PageView {
  if (route.view === "home") return "code";
  if (route.view === "conversations") return route.scope?.kind === "daily" ? "daily" : "code";
  if (route.view === "workbench") return "tickets";
  return route.view === "ticket" ? (ticketFrom === "history" ? "settings" : ticketFrom) : route.view;
}

export function iconOf(view: PageView): IconName {
  return (view === "remote" ? remote : view === "more" ? more : [...main, ...foot].find((destination) => destination.view === view))?.icon ?? "doc";
}

export function titleOf(view: PageView): string {
  return (view === "remote" ? remote : view === "more" ? more : [...main, ...foot].find((destination) => destination.view === view))?.label ?? "";
}

export function followLink(event: MouseEvent, go: () => void): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  go();
}

export interface Toast {
  readonly message: string;
  readonly tone: "success" | "error";
}

interface PageFrameProps {
  readonly view: PageView;
  readonly bare?: boolean;
  readonly subtitle?: string | null | undefined;
  readonly heading?: string | undefined;
  readonly back?: ReactNode;
  readonly fill: boolean;
  readonly actions?: ReactNode;
  readonly headerTabs?: ReactNode;
  readonly children?: ReactNode;
  readonly onClick?: ((event: MouseEvent) => void) | undefined;
  readonly desktop?: boolean;
}

export function PageFrame({ view, bare = false, heading, back, subtitle, fill, actions, headerTabs, children, onClick, desktop = false }: PageFrameProps) {
  const id = useId();
  if (bare) return <div className="body body--bare" onClick={onClick}>
    <div className={fill ? "main is-fill" : "main"} id={id} tabIndex={-1}>{children}</div>
  </div>;
  const hideTitle = back === undefined && (headerTabs !== undefined || desktop && subtitle == null);
  const headerClass = headerTabs !== undefined ? "top top--workbench" : desktop && hideTitle && actions === undefined ? "top sr-only" : "top";
  return <div className="body" onClick={onClick}>
    <header className={headerClass}>
      <div className={hideTitle ? "sr-only" : "top-title"}>
        {back}
        <h1>{heading ?? titleOf(view)}</h1>
        {subtitle == null ? null : <><span className="muted">/</span><span className="muted top-sub">{subtitle}</span></>}
      </div>
      {headerTabs}
      {actions === undefined ? null : <div className="top-actions">{actions}</div>}
    </header>
    {desktop
      ? <div className={fill ? "main is-fill" : "main"} id={id} tabIndex={-1}>{children}</div>
      : <main className={fill ? "main is-fill" : "main"} id="main" tabIndex={-1}>{children}</main>}
  </div>;
}

export interface ShellProps {
  readonly route: PageRoute;
  readonly shown?: readonly PageView[];
  readonly ticketFrom?: PageView;
  readonly navigate: Navigate;
  readonly destinationOf: (view: PageView) => PageRoute;
  readonly hrefOf: (view: PageView) => string;
  readonly actions?: ReactNode;
  readonly headerTabs?: ReactNode;
  readonly fill: boolean;
  readonly subtitle?: string | null | undefined;
  readonly toast: Toast | null;
  readonly waiting: number;
  readonly settingsCount?: number;
  readonly hasPeers?: boolean;
  readonly peers?: readonly PeerStatus[];
  readonly hasTransfer?: boolean;
  readonly allowance?: ReactNode;
  readonly status?: ReactNode;
  readonly children?: ReactNode;
  readonly content?: ReactNode;
}

export function countOf(view: PageView, waiting: number, settingsCount = 0): number {
  return view === "tickets" ? waiting : view === "settings" || view === "more" ? settingsCount : 0;
}

export function HubStatus({ status, linked, model, rail = false }: {
  readonly status: SocketStatus;
  readonly linked: boolean;
  readonly model: string | null;
  readonly rail?: boolean;
}) {
  const online = status === "open";
  const brainOnline = online && linked;
  const hubDetail = online ? text("hub.online") : text("hub.reconnecting");
  const brainDetail = brainOnline ? model ?? text("hub.online") : text("brain.offline");
  if (rail) {
    return <div className="rail-status">
      <RailPopover label={`${text("hub.name")} ${hubDetail}`} trigger={<><Icon name="hub" /><i className={`dot ${online ? "dot--ok" : "dot--warn"}`} aria-hidden="true" /></>}>
        <div className="hub-line"><strong>{text("hub.name")}</strong><span>{hubDetail}</span></div>
      </RailPopover>
      <RailPopover label={`${text("brain.name")} ${brainDetail}`} trigger={<><Icon name="cpu" /><i className={`dot ${brainOnline ? "dot--ok" : "dot--bad"}`} aria-hidden="true" /></>}>
        <div className="hub-line"><strong>{text("brain.name")}</strong><span className="mono">{brainDetail}</span></div>
      </RailPopover>
    </div>;
  }
  return (
    <div className="hub-card">
      <div className="hub-line">
        <span className={`dot ${online ? "dot--ok" : "dot--warn"}`} />
        <span>{text("hub.name")}</span>
        <span className="hub-line-value">{online ? text("hub.online") : text("hub.reconnecting")}</span>
      </div>
      <div className="hub-line">
        <span className={`dot ${online && linked ? "dot--ok" : "dot--bad"}`} />
        <span>{text("brain.name")}</span>
        <span className="hub-line-value mono ui-text-truncate">{linked ? (model ?? "") : text("brain.offline")}</span>
      </div>
    </div>
  );
}

export function Shell(props: ShellProps) {
  const destinations = mainDestinations(props.hasTransfer !== false);
  const footDestinations = props.hasPeers ? [remote, ...foot] : foot;
  const solePeer = props.peers?.length === 1 ? props.peers[0] : undefined;
  const current = viewOf(props.route, props.ticketFrom);
  const phoneCurrent = phoneDestinations.some(({ view }) => view === current) ? current : "more";
  const count = (view: PageView) => countOf(view, props.waiting, props.settingsCount);
  const link = (destination: Destination, className: string, inner: ReactNode, active = current) => {
    const offline = destination.view === "remote" && solePeer !== undefined && !solePeer.online;
    const label = offline ? `${destination.label} · ${text("remote.offline")}` : destination.label;
    return (
    <a
      key={destination.view}
      className={className}
      href={destination.view === "remote" && solePeer?.online ? `${remotePeerPrefix(solePeer.name)}/` : props.hrefOf(destination.view)}
      aria-disabled={offline || undefined}
      aria-label={count(destination.view) > 0 ? `${label} ${count(destination.view)}` : label}
      aria-current={active === destination.view ? "page" : undefined}
      data-shown={active !== destination.view && props.shown?.includes(destination.view) ? "" : undefined}
      title={label}
      onClick={destination.view === "remote" && solePeer?.online ? undefined : event => {
        if (offline) event.preventDefault();
        else followLink(event, () => props.navigate(props.destinationOf(destination.view)));
      }}
    >
      {inner}
    </a>
    );
  };
  const navItem = (destination: Destination) => (
    <li key={destination.view}>
      {link(
        destination,
        "rail-button",
        <>
          <Icon name={destination.icon} />
          {count(destination.view) > 0 ? <span className="rail-badge" aria-hidden="true">{Math.min(count(destination.view), 99)}{count(destination.view) > 99 ? "+" : null}</span> : null}
        </>,
      )}
    </li>
  );
  return (
    <>
      <div className="app">
        <nav className="side" aria-label={text("navigation.main")}>
          <div className="rail-brand" title={text("app.name")}><Logo size={20} /></div>
          <ul className="rail-group">{destinations.map(navItem)}</ul>
          <div className="side-foot">
            <div className="rail-status-group">
              {props.allowance}
              {props.status}
            </div>
            <ul className="rail-group">{footDestinations.map(navItem)}</ul>
          </div>
        </nav>
        {props.content ?? <PageFrame view={current} subtitle={props.subtitle} fill={props.fill} actions={props.actions} headerTabs={props.headerTabs}>
          {props.children}
        </PageFrame>}
        <nav className="tabbar" aria-label={text("navigation.main")}>
          {phoneDestinations.map((destination) =>
            link(
              destination,
              "tab",
              <>
                <span>
                  <Icon name={destination.icon} />
                </span>
                <span>{destination.label}{destination.view === "remote" && solePeer !== undefined && !solePeer.online ? ` · ${text("remote.offline")}` : ""}</span>
                {count(destination.view) > 0 ? <span className="tab-badge">{Math.min(count(destination.view), 99)}{count(destination.view) > 99 ? "+" : null}</span> : null}
              </>,
              phoneCurrent,
            ),
          )}
        </nav>
      </div>
      <div className="toasts" aria-live="polite">
        {props.toast === null ? null : (
          <div className={props.toast.tone === "success" ? "toast toast--ok" : "toast toast--bad"} role="status">
            <Icon name={props.toast.tone === "success" ? "check" : "alert"} />
            <span>{props.toast.message}</span>
          </div>
        )}
      </div>
    </>
  );
}
