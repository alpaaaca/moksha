import { useEffect, useState } from "react";

import { useApi } from "../api";
import { clock, duration, ms, stepStatus } from "../format";
import { POLL_MS, usePoll } from "../hooks";
import type { HistoryEntry, Run, Step } from "../gen/moksha/v1/run_pb";
import { Link, navigate } from "../router";

// What the timeline marks: the moments that aren't a step starting or
// ending (its bar shows those).
const MARKED = new Set(["problem", "retry", "wait", "run", "data", "stuck"]);

// History tells what happened in a run: drawn on a timeline, a lane for
// the run and one per step, then in sentences the server writes
// (internal/history). The engine's bookkeeping is left out unless asked
// for, with the raw events.
export function History({ run, open, onSelect }: { run: Run; open: boolean; onSelect: (seq: number) => void }) {
  const api = useApi();
  const res = usePoll(() => api.runs.getHistory({ runId: run.id }), [run.id, open], open ? POLL_MS : 0);
  const [engine, setEngine] = useState(false);
  const [lit, setLit] = useState<bigint>(); // the line a mark on the timeline points at
  const all = res.data?.entries ?? [];
  const entries = all.filter((e) => engine || e.kind !== "engine");

  useEffect(() => {
    if (lit !== undefined) document.getElementById(`history-${lit}`)?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [lit]);

  return (
    <div className="story">
      {res.data && <Timeline run={run} entries={all} open={open} onSelect={onSelect} onMark={setLit} />}
      <div className="toolbar">
        <span className="dim small">times in UTC</span>
        <label className="dim small">
          <input type="checkbox" checked={engine} onChange={(e) => setEngine(e.target.checked)} /> engine details
        </label>
      </div>
      {res.error && <p className="error">{res.error}</p>}
      <ol className="history-lines" aria-label="history">
        {entries.map((e) => (
          <Line key={String(e.eventSeq)} e={e} engine={engine} lit={e.eventSeq === lit} onSelect={onSelect} />
        ))}
      </ol>
    </div>
  );
}

// Timeline draws a run over time: a lane for the run, one per step, each a
// bar from when it was asked for to when it ended, coloured by how it
// ended, with marks where something happened in between (an attempt
// failed, a retry, a wait, a run it started, a lookup in the catalog).
function Timeline({
  run,
  entries,
  open,
  onSelect,
  onMark,
}: {
  run: Run;
  entries: HistoryEntry[];
  open: boolean;
  onSelect: (seq: number) => void;
  onMark: (eventSeq: bigint) => void;
}) {
  const now = Date.now();
  const start = ms(run.createdAt) ?? now;
  const times = [ms(run.finishedAt), ...run.steps.map((l) => ms(l.finishedAt)), ...entries.map((e) => ms(e.time))].filter((t): t is number => t !== undefined);
  const end = Math.max(open ? now : start, ...times, start + 1);
  const span = end - start;
  const at = (t?: number) => `${(((t ?? end) - start) / span) * 100}%`;
  const width = (from?: number, to?: number) => `max(${(((to ?? end) - (from ?? start)) / span) * 100}%, 3px)`;
  const marks = (seq: number) => entries.filter((e) => e.seq === seq && MARKED.has(e.kind));

  const lane = (key: string, name: string, seq: number, bar: { from?: number; to?: number; status: string; title: string }) => (
    <div className="tl-lane" key={key} role="listitem" aria-label={name}>
      {seq ? (
        <button type="button" className="tl-name" onClick={() => onSelect(seq)} title="show its logs">
          {name}
        </button>
      ) : (
        <span className="tl-name run">{name}</span>
      )}
      <div className="tl-track">
        <div className={`tl-bar bar-${bar.status}`} style={{ left: at(bar.from), width: width(bar.from, bar.to) }} title={bar.title} />
        {marks(seq).map((e) => (
          <Mark key={String(e.eventSeq)} e={e} left={at(ms(e.time))} onMark={onMark} />
        ))}
      </div>
    </div>
  );

  return (
    <div className="timeline" aria-label="timeline" role="list">
      {lane("run", "run", 0, {
        from: start,
        to: ms(run.finishedAt),
        status: run.status,
        title: `the run: ${run.status}, ${duration((ms(run.finishedAt) ?? end) - start)}${run.finishedAt ? "" : " so far"}`,
      })}
      {run.steps.map((l) => lane(String(l.seq), name(l, run.steps), l.seq, stepBar(l, end)))}
      <div className="tl-axis" aria-hidden="true">
        <span />
        <span className="tl-ticks">
          <span>{clock(run.createdAt, 1)}</span>
          <span>{duration(span)}</span>
          <span>{open && !run.finishedAt ? "now" : clock(run.finishedAt, 1)}</span>
        </span>
      </div>
    </div>
  );
}

function stepBar(l: Step, end: number) {
  const st = stepStatus(l);
  const from = ms(l.scheduledAt);
  const to = ms(l.finishedAt) ?? end;
  return {
    from,
    to,
    status: st,
    title: `${l.name}: ${st}${from !== undefined ? `, ${duration(to - from)}` : ""}${l.attempts > 1 ? `, ${l.attempts} attempts` : ""}`,
  };
}

function name(l: Step, steps: Step[]): string {
  return steps.filter((s) => s.name === l.name).length > 1 ? `${l.name} #${l.seq}` : l.name;
}

// Mark is one moment on a lane: its sentence on hover; it points at its
// line below, or opens the run it names.
function Mark({ e, left, onMark }: { e: HistoryEntry; left: string; onMark: (eventSeq: bigint) => void }) {
  const title = `${clock(e.time, 1)} ${e.step ? e.step + " " : ""}${e.text}${e.detail ? `: ${e.detail}` : ""}`;
  return (
    <button
      type="button"
      className={`tl-mark kind-${e.kind}`}
      style={{ left }}
      title={title}
      aria-label={title}
      onClick={() => (e.runId && e.kind === "run" ? navigate({ name: "run", id: e.runId }) : onMark(e.eventSeq))}
    />
  );
}

function Line({ e, engine, lit, onSelect }: { e: HistoryEntry; engine: boolean; lit: boolean; onSelect: (seq: number) => void }) {
  return (
    <li id={`history-${e.eventSeq}`} className={`history-line kind-${e.kind}${lit ? " lit" : ""}`}>
      <span className="dim mono">{clock(e.time, 1)}</span>
      <span>
        {e.step && (
          <button type="button" className="step-name" onClick={() => onSelect(e.seq)} title="show its logs">
            {e.step}
          </button>
        )}{" "}
        {e.text}
        {e.runId && (
          <>
            {" "}
            <Link to={{ name: "run", id: e.runId }} label="open that run">
              ↗
            </Link>
          </>
        )}
        {e.detail && <div className={e.kind === "problem" || e.kind === "finished" || e.kind === "stuck" ? "error small" : "dim small"}>{e.detail}</div>}
        {engine && (
          <div className="dim small mono raw-event">
            {e.eventType} {e.payloadJson}
          </div>
        )}
      </span>
    </li>
  );
}
