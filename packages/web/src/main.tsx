import { text } from "@super-agent2/catalog";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { fitComposerToKeyboard } from "./parts/composer-keyboard.js";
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

const container = document.getElementById("app");

if (container) {
  fitComposerToKeyboard(container);
  createRoot(container).render(
    <StrictMode>
      <App signedIn={signedIn} />
    </StrictMode>,
  );
}
