import { text } from "@super-agent2/catalog";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { browserStore } from "./hub/cache-store.js";
import { PageCache, ticketKey, topicKey } from "./hub/page-cache.js";
import { appPath } from "./parts/app-path.js";
import { fitComposerToKeyboard } from "./parts/composer-keyboard.js";
import { addressOf } from "./parts/route.js";
import { prepareShell } from "./parts/useShell.js";
import "./styles/openbot/tokens.css";
import "./styles/variables.css";
import "./styles/base.css";
import "./styles/openbot/primitives.css";
import "./styles/openbot/action-menu.css";
import "./styles/openbot/scroll-edges.css";
import "./styles/openbot/sliding-tabs.css";
import "./styles/openbot/sidebar-tabs.css";
import "./styles/openbot/sidebar.css";
import "./styles/openbot/thread-tabs.css";
import "./styles/openbot/conversation-header.css";
import "./styles/openbot/composer.css";
import "./styles/openbot/question-prompt.css";
import "./styles/openbot/tab-shape.css";
import "./styles/openbot/settings.css";
import "./styles/components.css";
import "./styles/views.css";
import "./styles/page.css";
import "./styles/todos.css";
import "./styles/workspace.css";
import "./styles/shell.css";
import "./styles/topics.css";
import "./styles/utility-pages.css";
import "./styles/settings.css";
import "./styles/annotations.css";

document.title = text("app.name");

const signedIn = prepareShell();

const cache = new PageCache({
  store: browserStore(),
  scope: appPath(""),
  schedule: (run, delay) => {
    const timer = window.setTimeout(run, delay);
    return () => window.clearTimeout(timer);
  },
});

function openedKeys(): string[] {
  const route = addressOf(new URL(window.location.href))?.route;
  if (route?.view === "ticket") return [ticketKey(route.ticket)];
  return (route?.view === "code" || route?.view === "daily") && route.conversation !== null ? [topicKey(route.conversation)] : [];
}

const slowestCacheRead = 300;

const container = document.getElementById("app");

if (container) {
  fitComposerToKeyboard(container);
  const root = createRoot(container);
  void Promise.race([cache.load(openedKeys()), new Promise((resolve) => window.setTimeout(resolve, slowestCacheRead))]).then(() => root.render(
    <StrictMode>
      <App signedIn={signedIn} cache={cache} />
    </StrictMode>,
  ));
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void cache.flush();
});
window.addEventListener("pagehide", () => void cache.flush());
