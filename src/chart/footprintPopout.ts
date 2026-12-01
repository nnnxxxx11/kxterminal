import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { isTauri, type Instrument, type Timeframe } from "../lib/market";
export async function openFootprintWindow(
  instrument: Instrument,
  timeframe: Timeframe,
) {
  const query = new URLSearchParams({
    view: "footprint",
    exchange: instrument.exchange,
    symbol: instrument.symbol ?? "BTCUSDT",
    label: instrument.label,
    timeframe,
  });
  const url = `/?${query}`;
  if (!isTauri()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const view = new WebviewWindow(`footprint-${Date.now()}`, {
      url,
      title: `${instrument.label} · Footprint`,
      width: 1280,
      height: 850,
      minWidth: 800,
      minHeight: 500,
      backgroundColor: "#090a0b",
    });
    view.once("tauri://created", () => resolve()).catch(reject);
    view
      .once("tauri://error", (event) =>
        reject(new Error(String(event.payload))),
      )
      .catch(reject);
  });
}
