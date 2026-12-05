import { ClockCounterClockwise, Pause, Play, SkipForward, X } from "@phosphor-icons/react";

export type ReplayState = { index: number; total: number; time: number; price: number; playing: boolean; speed: number };
export const REPLAY_SPEEDS = [1, 2, 5, 10, 20];

const WHEN = new Intl.DateTimeFormat(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/** Controls for bar replay: play / pause, step, speed, pick a new start, back to live. */
export function ReplayBar({ replay, onPlay, onStep, onSpeed, onPick, onExit }: {
  replay: ReplayState;
  onPlay: () => void;
  onStep: () => void;
  onSpeed: (s: number) => void;
  onPick: () => void;
  onExit: () => void;
}) {
  const left = replay.total - 1 - replay.index;
  return (
    <div className="replay-bar" role="toolbar" aria-label="Bar replay" onPointerDown={(e) => e.stopPropagation()}>
      <span className="replay-tag">Replay</span>
      <button title="Pick a new start bar" aria-label="Pick a new start bar" onClick={onPick}><ClockCounterClockwise aria-hidden /></button>
      <button className="replay-play" title={replay.playing ? "Pause (Shift+Space)" : "Play (Shift+Space)"} aria-label={replay.playing ? "Pause" : "Play"} onClick={onPlay} disabled={!left}>
        {replay.playing ? <Pause weight="fill" aria-hidden /> : <Play weight="fill" aria-hidden />}
      </button>
      <button title="Next bar (Shift+Right)" aria-label="Next bar" onClick={onStep} disabled={!left}><SkipForward aria-hidden /></button>
      <span className="seg mini" role="group" aria-label="Speed in bars per second">
        {REPLAY_SPEEDS.map((s) => (
          <button key={s} className={s === replay.speed ? "on" : ""} onClick={() => onSpeed(s)}>{s}x</button>
        ))}
      </span>
      <span className="replay-when">{WHEN.format(replay.time)}</span>
      <span className="muted replay-left">{left ? `${left} bars left` : "Caught up"}</span>
      <button className="replay-exit" title="Back to live (Esc)" onClick={onExit}><X aria-hidden /> Live</button>
    </div>
  );
}
