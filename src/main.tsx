import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/inter";
import App from "./App";
import { FootprintWindow } from "./chart/FootprintWindow";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {new URLSearchParams(window.location.search).get("view") === "footprint" ? <FootprintWindow /> : <App />}
  </React.StrictMode>,
);
