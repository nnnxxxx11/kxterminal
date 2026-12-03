import { useEffect, useRef, useState } from "react";
import { loadAlerts, onAlerts, playAlertSound, type AlertsState, type Fired } from "./api";

const SOUND_KEY = "kx.alertSound";

/** Live alert list + log; calls `onFired` (and plays a sound if enabled) when an alert fires. */
export function useAlerts(onFired: (f: Fired) => void) {
  const [state, setState] = useState<AlertsState>({ alerts: [], log: [] });
  const [sound, setSoundState] = useState(() => {
    try { return localStorage.getItem(SOUND_KEY) !== "false"; } catch { return true; }
  });
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const firedRef = useRef(onFired);
  firedRef.current = onFired;

  useEffect(() => {
    let alive = true;
    const refresh = () => loadAlerts().then((s) => alive && setState(s)).catch((e) => console.warn("loading alerts failed", e));
    refresh();
    const off = onAlerts(refresh, (f) => {
      if (soundRef.current) playAlertSound();
      firedRef.current(f);
      refresh();
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const setSound = (on: boolean) => {
    setSoundState(on);
    try { localStorage.setItem(SOUND_KEY, String(on)); } catch { /* storage unavailable */ }
  };

  return { state, sound, setSound };
}
