import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { templates } from "./templates";
import "@fontsource-variable/bricolage-grotesque/wdth.css";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");
createRoot(root).render(
  <StrictMode>
    <App templates={templates} />
  </StrictMode>,
);
