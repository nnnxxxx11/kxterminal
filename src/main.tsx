import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { IconContext } from "@phosphor-icons/react";
import App from "./App";
import { FootprintWindow } from "./chart/FootprintWindow";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {/* One icon family, one size and weight everywhere (Phosphor regular, 16 px). */}
    <IconContext.Provider value={{ size: 16, weight: "regular" }}>
      {new URLSearchParams(window.location.search).get("view") === "footprint" ? <FootprintWindow /> : <App />}
    </IconContext.Provider>
  </React.StrictMode>,
);
