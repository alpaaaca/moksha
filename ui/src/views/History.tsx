import { useState } from "react";

import { useApi } from "../api";
import { clock, duration, ms } from "../format";
import { POLL_MS, usePoll } from "../hooks";
import type { HistoryEntry, Run } from "../gen/moksha/v1/run_pb";
import { Link } from "../router";

// How many of a box's details show before "more".
const SHOWN = 6;

// History tells what happened in a run, left to right: a box for each
// thing that happened (what followed one after another of a kind is one
// box: "13 steps reused"), what it was about underneath, and the time
// between them on the line that joins them. From the sentences the server
// writes (internal/history); the engine's bookkeeping only when asked for,
// with the raw events.
export function History({ run, open, onSelect }: { run: Run; open: boolean; onSelect: (seq: number) => void }) {
  const api = useApi();
  const res = usePoll(() => api.runs.getHistory({ runId: run.id }), [run.id, open], open ? POLL_MS : 0);
  const [engine, setEngine] = useState(false);
  const entries = (res.data?.entries ?? []).filter((e) => engine || e.kind !== "engine");
  const groups = group(entries);

  return (
    <div className="story">
      <div className="toolbar">
        <span className="dim small">times in UTC</span>
        <label className="dim small">
          <input type="checkbox" checked={engine} onChange={(e) => setEngine(e.target.checked)} /> engine details
        </label>
      </div>
      {res.error && <p className="error">{res.error}</p>}
      <ol className="moments" aria-label="history">
        {groups.map((g, i) => (
          <Moment key={String(g[0].eventSeq)} g={g} before={groups[i - 1]} engine={engine} onSelect={onSelect} />
        ))}
        {open && !groups.some((g) => g[0].kind === "finished") && (
          <li className="moment kind-now">
            <div className="moment-gap" />
            <div className="moment-box">
              <strong>Now</strong>
              <span className="dim small">still running</span>
            </div>
          </li>
        )}
      </ol>
    </div>
  );
}

// group puts what follows one after another of a kind in one box; each
// start, end, stop and run it started is a box of its own.
function group(entries: HistoryEntry[]): HistoryEntry[][] {
  const out: HistoryEntry[][] = [];
  for (const e of entries) {
    const last = out.at(-1);
    if (last && last[0].kind === e.kind && !["started", "finished", "stuck", "run"].includes(e.kind)) last.push(e);
    else out.push([e]);
  }
  return out;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

// title says a box in a few words.
function title(g: HistoryEntry[]): string {
  const steps = new Set(g.map((e) => e.seq)).size;
  switch (g[0].kind) {
    case "started":
      return "Started";
    case "finished":
    case "stuck":
      return g[0].text.split(":")[0];
    case "data":
      return plural(g.length, "Looked up a version", "versions looked up");
    case "reused":
      return plural(steps, "A step reused", "steps reused");
    case "step":
      return plural(steps, "A step ran", "steps ran");
    case "problem":
      return plural(g.length, "Something failed", "failures");
    case "retry":
      return plural(g.length, "Tried again", "retries");
    case "wait":
      return g.length === 1 ? g[0].text.split("“")[0].trim() : `${g.length} waits`;
    case "run":
      return "Started a run";
    default:
      return plural(g.length, "Engine", "engine events");
  }
}

// details are what a box is about, a line each: a step's last word (its
// queued, started and done fold into "done in 1 ms"), the versions looked
// up, the error.
function details(g: HistoryEntry[]): HistoryEntry[] {
  const kind = g[0].kind;
  if (kind === "step") {
    const last = new Map<number, HistoryEntry>();
    for (const e of g) last.set(e.seq, e);
    return [...last.values()];
  }
  return g;
}

function line(e: HistoryEntry): string {
  switch (e.kind) {
    case "started":
      return e.text.replace(/^Started /, "");
    case "finished":
    case "stuck":
      return e.text.includes(":") ? e.text.slice(e.text.indexOf(":") + 1).trim() : "";
    case "data":
      return e.text.replace(/^Looked up the latest (version of )?/, "");
    case "reused":
      return "";
    default:
      return e.text;
  }
}

function tone(kind: string, g: HistoryEntry[]): string {
  if (kind === "finished") return /^Finished|^Continued/.test(g[0].text) ? "ok" : "bad";
  return { started: "accent", stuck: "bad", problem: "bad", retry: "warn", wait: "run", step: "ok", reused: "reused", run: "accent" }[kind] ?? "quiet";
}

function Moment({ g, before, engine, onSelect }: { g: HistoryEntry[]; before?: HistoryEntry[]; engine: boolean; onSelect: (seq: number) => void }) {
  const [all, setAll] = useState(false);
  const kind = g[0].kind;
  const from = ms(g[0].time);
  const to = ms(g.at(-1)!.time);
  const gap = before && from !== undefined ? from - (ms(before.at(-1)!.time) ?? from) : undefined;
  const lines = details(g);
  const shown = all ? lines : lines.slice(0, SHOWN);
  return (
    <li className={`moment kind-${kind} tone-${tone(kind, g)}`}>
      <div className="moment-gap" title={gap !== undefined ? `${duration(gap)} after the one before` : undefined}>
        {gap !== undefined && gap >= 50 && <span>{duration(gap)}</span>}
      </div>
      <div className="moment-box">
        <strong>{title(g)}</strong>
        <span className="dim small mono" title={from !== to && to !== undefined && from !== undefined ? `over ${duration(to - from)}` : undefined}>
          {clock(g[0].time, 1)}
        </span>
      </div>
      <ul className="moment-details">
        {shown.map((e) => (
          <Detail key={String(e.eventSeq)} e={e} engine={engine} onSelect={onSelect} />
        ))}
        {lines.length > SHOWN && (
          <li>
            <button type="button" className="link-button small" onClick={() => setAll(!all)}>
              {all ? "fewer" : `${lines.length - SHOWN} more`}
            </button>
          </li>
        )}
      </ul>
    </li>
  );
}

function Detail({ e, engine, onSelect }: { e: HistoryEntry; engine: boolean; onSelect: (seq: number) => void }) {
  const text = line(e);
  const full = `${clock(e.time, 1)} ${e.step ? e.step + " " : ""}${e.text}${e.detail ? `: ${e.detail}` : ""}`;
  if (!e.step && !text && !e.detail && !e.runId && !engine) return null;
  return (
    <li title={full}>
      {e.step && (
        <button type="button" className="step-name" onClick={() => onSelect(e.seq)} title="show its logs">
          {e.step}
        </button>
      )}
      {text && <span> {text}</span>}
      {e.runId && (
        <>
          {" "}
          <Link to={{ name: "run", id: e.runId }} label="open that run">
            ↗
          </Link>
        </>
      )}
      {e.detail && <div className={e.kind === "problem" || e.kind === "finished" || e.kind === "stuck" ? "error" : "dim"}>{e.detail}</div>}
      {engine && (
        <div className="dim mono raw-event">
          {e.eventType} {e.payloadJson}
        </div>
      )}
    </li>
  );
}
