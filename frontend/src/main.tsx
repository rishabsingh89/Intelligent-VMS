import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./dashboard.css";
import "./workspace.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

import "./branding.css";
import "./command-centre.css";

import "./eyroviz-theme.css";
import "./cctv-wall.css";
import "./motion.css";
import "./operations-ui.css";
