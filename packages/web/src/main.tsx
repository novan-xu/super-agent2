import { text } from "@super-agent2/catalog";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./styles/material.css";
import "./styles/prototype.css";
import "./styles/page.css";
import "./styles/todos.css";
import "./styles/workspace.css";
import "./styles/shell.css";
import "./styles/topics.css";
import "./styles/utility-pages.css";

document.title = text("app.name");

const container = document.getElementById("app");

if (container) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
