import { create } from "@bufbuild/protobuf";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";

import { StepSchema, type Run, type Step } from "../gen/moksha/v1/run_pb";
import type { PlannedStep } from "../gen/moksha/v1/worker_pb";
import { checkpointed, clock, duration, stepStatus, Status, took } from "../format";
import { DbtMark, Icon } from "../icons";
import { navigate } from "../router";

const W = 196; // a stop's width: its station and labels
const H = 78; // a stop's height
const GX = 64; // gap between columns, where lines bend
const GY = 18; // gap between rows
const PAD = 32; // room around the graph when it is fitted
const LINE = 27; // the line's height in a stop: the name above it, the rest below
const SX = 9; // the station's centre from a stop's left
const R = 10; // a bend's radius
const MIN_K = 0.2;
const MAX_K = 2.5;
const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

type Node = { key: string; name: string; col: number; row: number; steps: Step[]; dataset: string };

// withRuns draws a pipeline's planned steps (read from its code before it
// runs) together with the steps a run ran: each ran step as it is, with
// the planned edges to and from its name too, and each planned step the
// run has none of as a plain node (no status: not run, or not yet), with a
// negative seq. Ran steps the plan doesn't know come after, as they ran.
export function withRuns(planned: PlannedStep[], ran: Step[]): Step[] {
  const sorted = [...ran].sort((a, b) => a.seq - b.seq);
  const ranOf = new Map<string, Step[]>();
  for (const r of sorted) ranOf.set(r.name, [...(ranOf.get(r.name) ?? []), r]);
  const seqsOf = new Map<string, number[]>(planned.map((p, i) => [p.name, ranOf.get(p.name)?.map((r) => r.seq) ?? [-(i + 1)]]));
  const out: Step[] = [];
  planned.forEach((p, i) => {
    const after = p.after.flatMap((a) => seqsOf.get(a) ?? []);
    const rs = ranOf.get(p.name);
    if (!rs) {
      out.push(create(StepSchema, { seq: -(i + 1), name: p.name, dataset: p.dataset, after }));
      return;
    }
    for (const r of rs) out.push(create(StepSchema, { ...r, after: [...new Set([...r.after, ...after])] }));
  });
  const names = new Set(planned.map((p) => p.name));
  return [...out, ...sorted.filter((r) => !names.has(r.name))];
}

// dbtSteps: the planned steps that are a dbt project's models and tests.
export const dbtSteps = (planned: PlannedStep[]) => new Set(planned.filter((p) => p.kind === "dbt").map((p) => p.name));

// layout puts each step in the column after the steps it reads from, and
// folds steps of one name in one column into one node (a fan-out of 100
// extracts is one box, "100 ×"). Rows follow the order of steps.
export function layout(steps: Step[]): { nodes: Node[]; edges: [Node, Node][] } {
  const bySeq = new Map(steps.map((l) => [l.seq, l]));
  const col = new Map<number, number>(); // seq → column
  const column = (l: Step, path: Set<number>): number => {
    if (col.has(l.seq)) return col.get(l.seq)!;
    path.add(l.seq);
    // data versions from outside the run start a column; a loop in a plan is cut
    const from = l.after.map((a) => bySeq.get(a)).filter((a): a is Step => !!a && !path.has(a.seq));
    const c = from.length ? Math.max(...from.map((a) => column(a, path) + 1)) : 0;
    path.delete(l.seq);
    col.set(l.seq, c);
    return c;
  };
  const nodeOf = new Map<number, Node>(); // seq → node
  const nodes: Node[] = [];
  const rows: number[] = [];
  for (const l of steps) {
    const c = column(l, new Set());
    const key = `${c}:${l.name}`;
    let n = nodes.find((x) => x.key === key);
    if (!n) {
      n = { key, name: l.name, col: c, row: rows[c] ?? 0, steps: [], dataset: l.dataset };
      rows[c] = n.row + 1;
      nodes.push(n);
    }
    n.steps.push(l);
    nodeOf.set(l.seq, n);
  }
  const edges: [Node, Node][] = [];
  const seen = new Set<string>();
  for (const l of steps) {
    for (const a of l.after) {
      const from = nodeOf.get(a);
      const to = nodeOf.get(l.seq)!;
      if (from && from !== to && !seen.has(from.key + ">" + to.key)) {
        seen.add(from.key + ">" + to.key);
        edges.push([from, to]);
      }
    }
  }
  return { nodes, edges };
}

// groupStatus is a node's status: the worst of its steps', or how far along
// they are; "plain" for steps that didn't run (a pipeline's planned steps).
function groupStatus(steps: Step[]): string {
  if (steps.every((l) => !l.status)) return "plain";
  const ss = steps.map(stepStatus);
  for (const s of ["failed", "cancelled", "retrying", "running", "waiting"]) if (ss.includes(s)) return s;
  return ss.every((s) => s === "reused") ? "reused" : "completed";
}

// Dag draws a run's steps as a line map: each step a stop on a line, its
// name above the line and its state and dataset below; lines run from the
// steps whose data versions each one reads, bending at right angles
// between columns, coloured by how the step they lead to went. plain: no statuses (a
// pipeline's steps rather than a run's).
// runs: the nodes that are runs of other pipelines (planned ctx.run), by
// name, each with the run's child run of that name if it has one: the node
// shows how that run went, and opens it.
// The graph sits in a viewport: it opens fitted, zooms (the buttons, a
// pinch, or ⌘/Ctrl and the wheel) and pans (dragging, or scrolling when it
// fills the page). fill: it takes the rest of the page's height (a
// pipeline's Steps tab); otherwise it is as tall as it needs, up to a limit.
// note: a line about what the graph shows, in its corner.
// dbt: the nodes (by name) that are a dbt project's, marked with its logo.
// states: each node's state by its first step's seq, in place of its
// steps' (a lineage's data versions: committed, invalid, expired).
export function Dag({
  steps,
  now,
  plain = false,
  selected = 0,
  onSelect,
  runs,
  fill = false,
  note,
  dbt,
  states,
  pickLabel = "show its logs",
  label = "steps graph",
}: {
  steps: Step[];
  now: number;
  plain?: boolean;
  selected?: number; // a step's seq, to mark its node
  onSelect?: (seq: number) => void; // clicking a node picks its (first) step; only steps that ran
  runs?: Map<string, Run | undefined>;
  fill?: boolean;
  note?: ReactNode;
  dbt?: Set<string>;
  pickLabel?: string; // what picking a node does, on hover
  label?: string; // the graph's name, for screen readers
  states?: Map<number, string>;
}) {
  const { nodes, edges } = layout(steps);
  const child = (n: Node) => (n.steps.every((l) => l.seq < 0) ? runs?.get(n.name) : undefined);
  const status = new Map(nodes.map((n) => [n.key, states?.get(n.steps[0].seq) ?? child(n)?.status ?? (plain ? "plain" : groupStatus(n.steps))]));
  const cols = Math.max(...nodes.map((n) => n.col)) + 1;
  const rows = Math.max(...nodes.map((n) => n.row)) + 1;
  const width = cols * W + (cols - 1) * GX;
  const height = rows * H + (rows - 1) * GY;
  const x = (n: Node) => n.col * (W + GX);
  const y = (n: Node) => n.row * (H + GY);
  const view = useViewport(width, height, fill);
  const { k, x: tx, y: ty } = view.t;
  return (
    <div ref={view.ref} className={`dag-canvas${fill ? " fill" : ""}${view.dragging ? " dragging" : ""}`} style={{ height: view.height }} {...view.handlers}>
      <div
        className="dag"
        style={{ width, height, transform: `translate(${tx}px, ${ty}px) scale(${k})` }}
        role="list"
        aria-label={label}
      >
        <svg width={width} height={height} aria-hidden="true">
          {/* Where lines share a trunk, the one that carried data shows: drawn last. */}
          {[...edges].sort(([, b], [, d]) => layer(status.get(b.key)) - layer(status.get(d.key))).map(([a, b]) => (
            <path key={a.key + ">" + b.key} className={`dag-edge edge-${status.get(b.key)}`} d={track(x(a) + SX, y(a) + LINE, x(b) + SX, y(b) + LINE, x(b) - GX / 2)} />
          ))}
        </svg>
        {nodes.map((n) => {
          const st = status.get(n.key)!;
          const quiet = st === "plain"; // no status to show
          const c = child(n);
          const isRun = n.steps.every((l) => l.seq < 0) && !!runs?.has(n.name);
          const pick = c
            ? () => navigate({ name: "run", id: c.id })
            : onSelect && n.steps[0].seq > 0
              ? () => onSelect(n.steps[0].seq)
              : undefined;
          const one = n.steps.length === 1 ? n.steps[0] : undefined;
          const done = n.steps.filter((l) => l.status === "completed").length;
          const t = c ? took(c.createdAt, c.finishedAt, now) : one && took(one.scheduledAt, one.finishedAt, now);
          const cls = [
            "dag-node",
            `node-${st}`,
            n.steps.length > 1 && "stacked",
            pick && "clickable",
            n.steps.some((l) => l.seq === selected) && "selected",
          ].filter(Boolean);
          return (
            <div
              key={n.key}
              role="listitem"
              className={cls.join(" ")}
              style={{ left: x(n), top: y(n), width: W, height: H }}
              onClick={pick}
              title={c ? "open this run" : pick ? pickLabel : undefined}
            >
              <div className="dag-name" title={n.name}>
                {n.name}
                {n.steps.length > 1 && (
                  <span className="dag-count" title={`${n.steps.length} steps of this name`}>
                    ×{n.steps.length}
                  </span>
                )}
              </div>
              {dbt?.has(n.name) ? (
                <div className="dag-badge dbt" title={n.name.endsWith(":tests") ? "dbt tests" : "a dbt model"}>
                  <DbtMark size={10} title={quiet ? "step" : st} />
                </div>
              ) : (
                <div className={`dag-badge${isRun ? " interchange" : ""}`} title={isRun ? "a run of another pipeline" : quiet ? "step" : st} />
              )}
              <div className="dag-body">
                {!quiet && (
                  <div className="dag-meta">
                    {(st !== "completed" || states) && <Status status={st} />}
                    <span>{one ? (t === undefined ? "" : duration(t)) : `${done} of ${n.steps.length} done`}</span>
                    {one && n.steps[0].attempts > 1 && (
                      <span className="dag-retried" title={`took ${n.steps[0].attempts} attempts: the logs have each`}>
                        {n.steps[0].attempts === 2 ? "retried" : `retried ${n.steps[0].attempts - 1}×`}
                      </span>
                    )}
                    {one && (whyWord(one) || hint(one)) && (
                      <span className={`dag-why${hint(one) ? " reuse-hint" : ""}`} title={[one.why, hint(one)].filter(Boolean).join(". ")}>
                        {whyWord(one) || "same result"}
                      </span>
                    )}
                    <Saved steps={n.steps} />
                  </div>
                )}
                {n.dataset && (
                  <div className="dag-dataset" title={`writes ${n.dataset}`}>
                    <Icon name="dataset" size={11} />
                    <span>{n.dataset}</span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className="dag-zoom" role="group" aria-label="zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" className="icon-button" onClick={() => view.zoomBy(1 / 1.25)} title="zoom out" aria-label="zoom out">
          −
        </button>
        <button type="button" className="dag-zoom-level" onClick={() => view.zoomTo(1)} title="actual size">
          {Math.round(k * 100)}%
        </button>
        <button type="button" className="icon-button" onClick={() => view.zoomBy(1.25)} title="zoom in" aria-label="zoom in">
          +
        </button>
        <button type="button" className="dag-zoom-fit" onClick={view.fit} title="fit the graph in view">
          Fit
        </button>
      </div>
      {note && <div className="dag-note">{note}</div>}
    </div>
  );
}

// whyWord says in a word or two why a step ran rather than being reused,
// when there is something to say: it's new, its code or inputs changed,
// what it would have reused was too old or invalidated. Nothing for a
// step that doesn't reuse (the default) or was reused (its status says so).
export function whyWord(l: Step): string {
  const r = l.runReason;
  if (!r || l.reused) return "";
  if (r.startsWith("no previous run")) return "new";
  if (r.startsWith("expired")) return "too old";
  if (r.includes("invalidated")) return "invalidated";
  if (/reuse|memo/.test(r)) return "";
  const first = r.split(/[,(]/)[0].trim();
  return r.includes(",") ? `${first} +` : first;
}

// hint is the reuse hint, for a step that ran with the same result as
// earlier runs with the same code and inputs.
function hint(l: Step): string {
  return l.sameResultRuns > 0
    ? `Same result as ${l.sameResultRuns} earlier run${l.sameResultRuns === 1 ? "" : "s"} with the same code and inputs: it may want reuse=True`
    : "";
}

// layer orders lines for drawing: those to steps that didn't run first,
// then failed, then running, and those that carried data last, on top.
const layer = (st?: string) =>
  st === "plain" || st === "expired" || st === "empty"
    ? 0
    : st === "failed" || st === "cancelled" || st === "invalid"
      ? 1
      : st === "completed" || st === "reused" || st === "committed" || st === "fresh"
        ? 3
        : 2;

// track is a line from one station to another: straight along a row, or
// along the first's row to the gap before the second's column (bx), down
// or up there with rounded corners, and on into the second.
export function track(x1: number, y1: number, x2: number, y2: number, bx: number): string {
  if (Math.abs(y1 - y2) < 1) return `M${x1},${y1} H${x2}`;
  const s = y2 > y1 ? 1 : -1;
  const r = Math.min(R, Math.abs(y2 - y1) / 2, Math.max(0, bx - x1));
  return `M${x1},${y1} H${bx - r} Q${bx},${y1} ${bx},${y1 + s * r} V${y2 - s * r} Q${bx},${y2} ${bx + r},${y2} H${x2}`;
}

type View = { k: number; x: number; y: number };

// useViewport keeps a graph's zoom (k) and offset in its viewport: fitted
// when the graph's size changes, zoomed about a point, panned by dragging.
function useViewport(width: number, height: number, fill: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [t, setT] = useState<View>({ k: 1, x: PAD, y: PAD });
  const [box, setBox] = useState<number | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const height0 = fill ? box : Math.max(160, Math.min(height + 2 * PAD, 480));

  // fill: the rest of the window below the viewport's top.
  useLayoutEffect(() => {
    if (!fill) return;
    const size = () => {
      const el = ref.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      setBox(Math.max(320, window.innerHeight - top - 24));
    };
    size();
    window.addEventListener("resize", size);
    return () => window.removeEventListener("resize", size);
  }, [fill]);

  const fit = useCallback(() => {
    const el = ref.current;
    const vw = el?.clientWidth ?? 0;
    const vh = el?.clientHeight ?? 0;
    if (!vw || !vh) return setT({ k: 1, x: PAD, y: PAD }); // not laid out (tests)
    const k = clampK(Math.min(1, (vw - 2 * PAD) / width, (vh - 2 * PAD) / height));
    setT({ k, x: (vw - width * k) / 2, y: (vh - height * k) / 2 });
  }, [width, height]);
  useLayoutEffect(fit, [fit, height0]);

  // Zoom about a point of the viewport (its middle by default).
  const zoomAt = useCallback((f: (k: number) => number, px?: number, py?: number) => {
    const el = ref.current;
    const cx = px ?? (el?.clientWidth ?? 0) / 2;
    const cy = py ?? (el?.clientHeight ?? 0) / 2;
    setT((v) => {
      const k = clampK(f(v.k));
      return { k, x: cx - (cx - v.x) * (k / v.k), y: cy - (cy - v.y) * (k / v.k) };
    });
  }, []);

  // The wheel: a pinch or ⌘/Ctrl zooms; scrolling pans when the graph fills
  // the page, and scrolls the page otherwise. Not passive, to keep the page still.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        zoomAt((k) => k * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      } else if (fill) {
        e.preventDefault();
        setT((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [fill, zoomAt]);

  // Dragging pans; a drag is no click, so a node under it doesn't open.
  const handlers = {
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    },
    onPointerMove: (e: PointerEvent) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      if (!d.moved) {
        d.moved = true;
        setDragging(true);
        ref.current?.setPointerCapture(e.pointerId);
      }
      d.x = e.clientX;
      d.y = e.clientY;
      setT((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
    },
    onPointerCancel: () => {
      setDragging(false);
      drag.current = null;
    },
    onPointerUp: () => {
      setDragging(false);
      setTimeout(() => (drag.current = null)); // after the click it would make
    },
    onClickCapture: (e: MouseEvent) => {
      if (drag.current?.moved) e.stopPropagation();
    },
  };

  return {
    ref,
    t,
    height: height0,
    dragging,
    handlers,
    fit,
    zoomBy: (f: number) => zoomAt((k) => k * f),
    zoomTo: (k: number) => zoomAt(() => k),
  };
}

// Saved marks a node whose steps are checkpointed: how they ended is in the
// run's event log, so they won't run again in this run. A fan-out says how
// many of its steps are.
function Saved({ steps }: { steps: Step[] }) {
  const saved = steps.filter(checkpointed);
  if (saved.length === 0) return null;
  const all = saved.length === steps.length;
  const title =
    steps.length === 1
      ? `checkpointed at ${clock(steps[0].finishedAt)} UTC: saved in the run's event log, it won't run again in this run`
      : `${saved.length} of ${steps.length} checkpointed: saved in the run's event log, they won't run again in this run`;
  return (
    <span className={`dag-saved${all ? "" : " partial"}`} title={title} aria-label={title}>
      <Icon name="saved" size={12} />
    </span>
  );
}
