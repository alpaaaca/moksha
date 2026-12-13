import { useEffect, useState, type FormEvent } from "react";

import { useApi } from "../api";
import type { Run, Step } from "../gen/moksha/v1/run_pb";
import { ago, checkpointed, clock, duration, inputsText, stepStatus, ms, pretty, shortId, Status, steps, took, trigger, unsaved, Values, when } from "../format";
import { message, usePoll } from "../hooks";
import { usePipelines } from "../pipelines";
import { Link, navigate, type RunTab } from "../router";
import { Hint } from "../words";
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
  { tab: "history", label: "What happened" },
];

// RunDetail: one run of a pipeline: what went in, and a tab each for how
// long each step took and why it ran, what came out, what its steps
// printed, and what happened, in order; refreshed while it is open, with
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
      <p className="run-meta">
        started <span title={when(h.createdAt)}>{ago(h.createdAt, now)}</span>
        {h.trigger && <> {trigger(h.trigger)}</>}
        {t !== undefined && <> · {h.finishedAt ? "took" : "running for"} {duration(t)}</>} · {steps(h)}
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
            <div className="toolbar">
              <h2>
                Steps <Hint word="step" />
              </h2>
            </div>
            {graph.length > 0 && (
              <Dag steps={graph} now={now} selected={selected} onSelect={pick} runs={runNames(planned, children.data?.runs)} dbt={dbtSteps(planned)} />
            )}
            {graph.some((l) => l.seq < 0 && !children.data?.runs.some((c) => c.name === l.name)) && (
              <p className="dim small">plain: {open ? "not run yet" : "not in this run"}</p>
            )}
            {h.steps.length === 0 ? (
              <p className="dim">none yet</p>
            ) : (
              <>
                <Durability run={h} open={open} />
                <Steps run={h} now={now} selected={selected} onSelect={pick} />
              </>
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
              <div className="toolbar">
                <h2>
                  Output <Hint word="version" />
                </h2>
              </div>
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
      <p className="dim mono small">run {h.id}</p>
    </section>
  );
}

// Durability says how much of a run is checkpointed: which steps have
// ended and are saved in its event log, so a restart won't run them again.
function Durability({ run: h, open }: { run: Run; open: boolean }) {
  const saved = h.steps.filter(checkpointed).length;
  const total = h.steps.length;
  return (
    <div className="durability" role="status" aria-label="durability">
      <Icon name="saved" />
      <strong>
        {saved} of {total} {total === 1 ? "step" : "steps"} checkpointed
      </strong>
      <Hint word="checkpoint" />
      <span className="durability-bar" aria-hidden="true">
        {h.steps.map((l) => (
          <i key={l.seq} className={checkpointed(l) ? "saved" : stepStatus(l)} />
        ))}
      </span>
      <span className="dim">
        {!open
          ? "How each step ended is saved in the run's event log."
          : saved === total
            ? "If the server or a worker stops now, the run picks up from here and none of its steps runs again."
            : saved === 0
              ? "Nothing saved yet: if the server or a worker stops now, its steps run from the start."
              : "If the server or a worker stops now, these stay done and the run picks up from here; the others run again."}
      </span>
    </div>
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

// Steps lays the steps out on the run's timeline: when each started and how
// long it took, whether it ran or was reused, and what it returned.
function Steps({ run, now, selected, onSelect }: { run: Run; now: number; selected: number; onSelect: (seq: number) => void }) {
  const start = ms(run.createdAt)!;
  const end = Math.max(ms(run.finishedAt) ?? now, ...run.steps.map((l) => ms(l.finishedAt) ?? now), start + 1);
  const span = end - start;
  return (
    <table className="steps">
      <thead>
        <tr>
          <th>step</th>
          <th>
            status <Hint word="reused" />
          </th>
          <th className="timeline-head">
            timeline <span className="dim">({duration(span)})</span>
          </th>
          <th>took</th>
          <th>
            checkpoint <Hint word="checkpoint" />
          </th>
          <th>why</th>
          <th>
            output <Hint word="version" />
          </th>
        </tr>
      </thead>
      <tbody>
        {run.steps.map((l) => (
          <Step key={l.seq} step={l} start={start} span={span} now={now} selected={l.seq === selected} onSelect={() => onSelect(l.seq)} />
        ))}
      </tbody>
    </table>
  );
}

function Step({ step: l, start, span, now, selected, onSelect }: { step: Step; start: number; span: number; now: number; selected: boolean; onSelect: () => void }) {
  const from = ms(l.scheduledAt) ?? start;
  const to = ms(l.finishedAt) ?? now;
  const left = ((from - start) / span) * 100;
  const width = Math.max(((to - from) / span) * 100, 0.6);
  const t = took(l.scheduledAt, l.finishedAt, now);
  return (
    <tr className={`clickable${selected ? " selected" : ""}`} onClick={onSelect} title="show its logs">
      <td>
        <strong>{l.name}</strong>
      </td>
      <td>
        <Status status={stepStatus(l)} />
        {l.reason && (
          <div className="error small">
            {l.reason}
            {l.message ? `: ${l.message}` : ""}
          </div>
        )}
      </td>
      <td className="timeline">
        <div className="track">
          <div className={`bar bar-${stepStatus(l)}`} style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }} />
        </div>
      </td>
      <td>{t === undefined ? "–" : duration(t)}</td>
      <td className="checkpoint">
        {checkpointed(l) ? (
          <span className="saved" title={`saved in the run's event log at ${when(l.finishedAt)}: it won't run again in this run`}>
            <Icon name="saved" size={13} />
            saved <span className="mono dim">{clock(l.finishedAt, 1)}</span>
          </span>
        ) : (
          <span className="dim small">{unsaved(l)}</span>
        )}
      </td>
      <td className="dim">
        {l.why}
        {l.attempts > 1 && <div>{l.attempts} attempts</div>}
        {l.sameResultRuns > 0 && (
          <div className="reuse-hint small" title="If it reads nothing but its code, inputs and arguments, @mk.step(reuse=True) would reuse it">
            same result as {l.sameResultRuns} earlier run{l.sameResultRuns === 1 ? "" : "s"} with the same code and inputs: it may want <code>reuse=True</code>
          </div>
        )}
      </td>
      <td>
        <Values json={l.resultJson} />
        {l.dataVersion && (
          <div className="dim small" title={`version ${l.dataVersion}`}>
            {l.reused ? "reused a version of" : "wrote a new version of"} <span className="mono">{l.dataset || shortId(l.dataVersion)}</span>
          </div>
        )}
      </td>
    </tr>
  );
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

