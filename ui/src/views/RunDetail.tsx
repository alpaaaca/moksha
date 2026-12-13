import { useEffect, useState, type FormEvent } from "react";

import { useApi } from "../api";
import type { Run, Step } from "../gen/moksha/v1/run_pb";
import { ago, checkpointed, duration, inputsText, pretty, shortId, Status, steps, took, trigger, triggerWord, Values, when } from "../format";
import { message, usePoll } from "../hooks";
import { usePipelines } from "../pipelines";
import { Link, navigate, type RunTab } from "../router";
import { Icon } from "../icons";
import { Crumbs } from "./Crumbs";
import { Dag, dbtSteps, withRuns } from "./Dag";
import { runNames } from "./Pipeline";
import { History } from "./History";
import { Logs } from "./Logs";
import { Waiting, Workers } from "./Waiting";

const OPEN = ["running", "stuck"];

const TABS: { tab: RunTab; label: string }[] = [
  { tab: "steps", label: "Steps" },
  { tab: "output", label: "Output" },
  { tab: "logs", label: "Logs" },
  { tab: "history", label: "History" },
];

// RunDetail: one run of a pipeline: what went in, and a tab each for how
// long each step took and why it ran, what came out, what its steps
// printed, and its history; refreshed while it is open, with
// cancel, resume and signal above the tabs.
export function RunDetail({ id, tab, step }: { id: string; tab: RunTab; step?: number }) {
  const api = useApi();
  const pipelines = usePipelines();
  const run = usePoll(() => api.runs.getRun({ runId: id }), [id]);
  const h = run.data?.run;
  const open = h ? OPEN.includes(h.status) : false;
  const children = usePoll(() => api.runs.listRuns({ parentId: id, limit: 100 }), [id]);
  const [actionError, setActionError] = useState("");
  const [picked, setPicked] = useState<number | undefined>(step); // the step whose logs show; unset: a failed step, else all
  useEffect(() => {
    if (step !== undefined) setPicked(step);
  }, [step]);

  async function act(f: () => Promise<unknown>) {
    setActionError("");
    try {
      await f();
      run.reload();
    } catch (e) {
      setActionError(message(e));
    }
  }

  if (run.error && !h) return <p className="error">{run.error}</p>;
  if (!h) return <p className="dim">loading…</p>;
  const now = Date.now();
  const t = took(h.createdAt, h.finishedAt, now);
  const selected = picked ?? h.steps.find((l) => l.status === "failed")?.seq ?? 0;
  // The pipeline's planned steps with this run's: what is still to come shows too.
  const planned = pipelines.info(h.name)?.steps ?? [];
  const graph = withRuns(planned, h.steps);
  // pick opens a step's logs; 0: every step's.
  const pick = (seq: number) => {
    setPicked(seq);
    navigate({ name: "run", id: h.id, tab: "logs", step: seq || undefined });
  };
  const hasOutput = !!h.resultJson || h.steps.some((l) => l.dataVersion);

  return (
    <section>
      <Crumbs
        items={[
          ...pipelines.trail(h.name),
          { label: pipelines.title(h.name), to: { name: "pipeline", run: h.name } },
          { label: inputsText(h) },
        ]}
      />
      <div className="page-head">
        <h1>{pipelines.title(h.name)}</h1>
        <Values json={h.paramsJson} />
        <Status status={h.status} />
        <span className="page-actions">
          {open && (
            <button className="danger" onClick={() => act(() => api.runs.cancelRun({ runId: h.id, by: "the web UI" }))}>
              Cancel
            </button>
          )}
          {h.status === "stuck" && (
            <button className="primary" onClick={() => act(() => api.runs.resumeRun({ runId: h.id }))}>
              Resume
            </button>
          )}
        </span>
      </div>
      <p className="run-meta" title={`run ${h.id}, started ${when(h.createdAt)}${h.trigger ? ` ${trigger(h.trigger)}` : ""}`}>
        {ago(h.createdAt, now)}
        {t !== undefined && <> · {duration(t)}{h.finishedAt ? "" : " so far"}</>} · {steps(h)}
        {h.trigger && <> · {triggerWord(h.trigger)}</>}
      </p>
      {h.status === "running" && h.waiting && (
        <div className="waiting-box">
          <p>
            <Waiting waiting={h.waiting} />
          </p>
          <Workers />
        </div>
      )}
      {actionError && <p className="error">{actionError}</p>}
      {(h.reason || h.message) && (
        <p className={h.status === "completed" ? "" : "error"}>
          {h.reason}
          {h.reason && h.message ? ": " : ""}
          {h.message}
        </p>
      )}
      {(h.parentId || h.continuedAs) && (
        <p>
          {h.parentId && (
            <>
              part of <Link to={{ name: "run", id: h.parentId }}>another run</Link>.{" "}
            </>
          )}
          {h.continuedAs && (
            <>
              continued in <Link to={{ name: "run", id: h.continuedAs }}>a new run</Link>.
            </>
          )}
        </p>
      )}

      {open && <SignalForm onSend={(name, payload) => act(() => api.runs.signalRun({ runId: h.id, name, payloadJson: payload }))} />}

      <nav className="tabs" role="tablist" aria-label="run">
        {TABS.map((t) => (
          <Link key={t.tab} to={{ name: "run", id: h.id, tab: t.tab }} role="tab" selected={t.tab === tab} className={t.tab === tab ? "tab active" : "tab"}>
            {t.label}
          </Link>
        ))}
      </nav>
      <div role="tabpanel" aria-label={TABS.find((t) => t.tab === tab)!.label}>
        {tab === "steps" && (
          <>
            {graph.length > 0 && (
              <Dag steps={graph} now={now} selected={selected} onSelect={pick} runs={runNames(planned, children.data?.runs)} dbt={dbtSteps(planned)} />
            )}
            {graph.some((l) => l.seq < 0 && !children.data?.runs.some((c) => c.name === l.name)) && (
              <p className="dim small">plain: {open ? "not run yet" : "not in this run"}</p>
            )}
            {h.steps.length === 0 ? (
              <p className="dim">none yet</p>
            ) : (
              <Durability run={h} />
            )}
            {children.data && children.data.runs.length > 0 && (
              <>
                <h2>Runs it started</h2>
                <ul>
                  {children.data.runs.map((c) => (
                    <li key={c.id}>
                      <Link to={{ name: "run", id: c.id }}>{pipelines.title(c.name)}</Link> <Values json={c.paramsJson} /> <Status status={c.status} />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
        {tab === "output" &&
          (hasOutput ? (
            <>
              <div className="output">
                {h.resultJson && <Result json={h.resultJson} />}
                <DataVersions steps={h.steps} />
              </div>
            </>
          ) : (
            <p className="dim">{open ? "nothing yet: no step has written data and the run hasn't returned" : "nothing: the run returned nothing and wrote no data"}</p>
          ))}
        {tab === "logs" &&
          (h.steps.length === 0 ? (
            <p className="dim">no steps yet</p>
          ) : (
            <Logs runId={h.id} steps={h.steps} seq={selected} onSelect={pick} open={open} />
          ))}
        {tab === "history" && <History runId={h.id} open={open} onSelect={pick} />}
      </div>
    </section>
  );
}

// Durability says how much of a run is checkpointed, only when some of
// it isn't: those steps would run again if the server or a worker stopped.
function Durability({ run: h }: { run: Run }) {
  const saved = h.steps.filter(checkpointed).length;
  const total = h.steps.length;
  if (saved === total) return null;
  return (
    <p className="durability dim small" role="status" aria-label="durability" title="Saved in the run's event log: if the server or a worker stops, these stay done and the others run again.">
      <Icon name="saved" size={13} />
      {saved}/{total} saved
    </p>
  );
}

// DataVersions lists the data versions a run's steps wrote or reused.
function DataVersions({ steps }: { steps: Step[] }) {
  const out = steps.filter((l) => l.dataVersion);
  if (out.length === 0) return null;
  return (
    <ul className="versions" aria-label="data versions">
      {out.map((l) => (
        <li key={l.seq} className={l.reused ? "reused" : "wrote"}>
          <Icon name={l.reused ? "reused" : "dataset"} size={14} />
          {l.dataset ? (
            <Link to={{ name: "dataset", dataset: l.dataset, version: l.dataVersion }} className="mono">
              {l.dataset}
            </Link>
          ) : (
            <span className="mono">{l.name}</span>
          )}
          <span className="dim">{l.reused ? "reused" : "new version"}</span>
          <span className="mono dim" title={`version ${l.dataVersion}`}>
            {shortId(l.dataVersion)}
          </span>
          <span className="dim small">by {l.name}</span>
        </li>
      ))}
    </ul>
  );
}

// Result shows a run's result: a flat object as a list of names and values,
// anything else as indented JSON.
function Result({ json }: { json: string }) {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return <pre>{json}</pre>;
  }
  if (v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => x === null || typeof x !== "object")) {
    return (
      <dl className="facts result">
        {Object.entries(v as Record<string, unknown>).map(([k, x]) => (
          <div key={k} style={{ display: "contents" }}>
            <dt>{k}</dt>
            <dd>{typeof x === "string" ? x : JSON.stringify(x)}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return <pre>{pretty(json)}</pre>;
}

function SignalForm({ onSend }: { onSend: (name: string, payload: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [payload, setPayload] = useState("");
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (payload) {
      try {
        JSON.parse(payload);
      } catch {
        setError("the payload must be JSON");
        return;
      }
    }
    await onSend(name.trim(), payload);
    setName("");
    setPayload("");
  }

  return (
    <form className="inline-form" onSubmit={submit}>
      <input aria-label="signal name" placeholder="signal, e.g. approve" value={name} onChange={(e) => setName(e.target.value)} required />
      <input aria-label="signal payload" className="mono wide" placeholder='payload JSON, e.g. {"by": "ana"}' value={payload} onChange={(e) => setPayload(e.target.value)} />
      <button type="submit">Send signal</button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}

