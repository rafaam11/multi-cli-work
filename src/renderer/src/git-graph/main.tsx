import React from "react";
import ReactDOM from "react-dom/client";
import { applyStoredTheme } from "../theme";
import { GitGraphApp } from "./GitGraphApp";
import "../theme-colors.css";
import "../index.css";
import "./git-graph.css";

applyStoredTheme();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <GitGraphApp />
  </React.StrictMode>,
);
