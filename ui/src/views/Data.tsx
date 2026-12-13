import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { useState, type ReactNode } from "react";

import { useApi } from "../api";
import { partitionLabel, summary, tally, useCatalog, type DatasetState, type Health, type PartitionState } from "../catalog";
import type { Dataset as DatasetMsg } from "../gen/moksha/v1/catalog_pb";
import { StepSchema } from "../gen/moksha/v1/run_pb";
import { ago, duration, shortId, when } from "../format";
import { message } from "../hooks";
import { usePipelines, type Pipelines } from "../pipelines";
import { Link, navigate } from "../router";
import { Crumbs } from "./Crumbs";
import { Dag } from "./Dag";

const EVERY = 10000;

// Data: the datasets apart from any group (pipelines of several groups can
// write and read one), each with its state: is what is there up to date?
// The ones that need something come first.
export function Data() {
  const catalog = useCatalog(EVERY);
  const states = catalog.data;
  const count = (h: Health) => states?.filter((s) => s.health === h).length ?? 0;

  return (
    <section>
      <div className="page-head">
        <h1>Data</h1>
        {states && (count("invalid") > 0 || count("stale") > 0) && (
          <span className="small">
            {count("invalid") > 0 && <span className="error">{count("invalid")} invalid</span>}
            {count("invalid") > 0 && count("stale") > 0 && <span className="dim"> · </span>}
            {count("stale") > 0 && <span className="status-stale">{count("stale")} stale</span>}
          </span>
        )}
      </div>
      {catalog.error && <p className="error">{catalog.error}</p>}
      {!states && !catalog.error && <p className="dim">loading…</p>}
      {states && states.length === 0 && (
        <p className="empty">
          No datasets yet. A step with an output (<code>@mk.step(output=mk.Dataset(...))</code>) adds one the first time it runs.
        </p>
      )}
      {states && states.length > 0 && (
        <>
          <table className="datasets">
            <thead>
              <tr>
                <th>dataset</th>
                <th>state</th>
                <th className="num">changed</th>
              </tr>
            </thead>
            <tbody>
              {states.map((s) => (
                <DatasetRow key={s.dataset.name} state={s} />
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function DatasetRow({ state: s }: { state: DatasetState }) {
  const to = { name: "dataset", dataset: s.dataset.name } as const;
  return (
    <tr className="clickable" onClick={() => navigate(to)}>
      <td>
        <Link to={to} className="mono">
          {s.dataset.name}
        </Link>
      </td>
      <td title={summary(s)}>
        <HealthMark health={s.health} /> <span className="dim small">{tally(s)}</span>
      </td>
      <td className="dim num" title={s.changed ? when(timestampFromMs(s.changed)) : undefined}>
        {s.changed ? ago(timestampFromMs(s.changed)) : "never"}
      </td>
    </tr>
  );
}

// Dataset: one dataset: what it is built from and what is built from it,
// its partitions, each with its state and why, and the run that brings it
// up to date. A version, when the address names one, marks its partition.
export function Dataset({ dataset, version }: { dataset: string; version?: string }) {
  const pipelines = usePipelines();
  const catalog = useCatalog(EVERY);
  const state = catalog.data?.find((s) => s.dataset.name === dataset);
  const info = state?.dataset;
  const parts = state?.partitions;

  return (
    <section>
      <Crumbs items={[{ label: "Data", to: { name: "data" } }, { label: dataset }]} />
      <div className="page-head">
        <h1>{dataset}</h1>
        {state && <HealthMark health={state.health} />}
      </div>
      {info && (
        <p className="run-meta">
          {summary(state!)} · {info.partitionKey ? <>by <span className="mono">{info.partitionKey}</span></> : "not partitioned"} · <BuiltBy dataset={dataset} pipelines={pipelines} /> ·{" "}
          <span title={`since ${when(info.createdAt)}`}>keeps {retention(info)}</span>
        </p>
      )}
      {catalog.error && <p className="error">{catalog.error}</p>}
      {!catalog.data && !catalog.error && <p className="dim">loading…</p>}
      {catalog.data && !state && <p className="empty">No dataset {dataset} in the catalog.</p>}
      {catalog.data && state && (
        <>
          <DatasetGraph dataset={dataset} catalog={catalog.data} />
        </>
      )}
      {parts && parts.length > 0 && (
        <>
          <div className="toolbar">
            <h2>Partitions</h2>
          </div>
          <div className="table-scroll">
          <table className="partitions" aria-label="partitions">
            <thead>
              <tr>
                <th>partition</th>
                <th>state</th>
                <th>why</th>
                <th>refresh</th>
              </tr>
            </thead>
            <tbody>
              {parts.map((p) => (
                <PartitionRow key={p.partition} p={p} picked={version} pipelines={pipelines} />
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}
    </section>
  );
}

// DatasetGraph draws the datasets a dataset is built from and those built
// from it, all the way up and down, as lineage recorded them: a station
// each, coloured by its state; picking one opens it.
function DatasetGraph({ dataset, catalog }: { dataset: string; catalog: DatasetState[] }) {
  const byName = new Map(catalog.map((s) => [s.dataset.name, s]));
  const inputs = (n: string) => (byName.get(n)?.dataset.inputs ?? []).filter((i) => byName.has(i));
  const readers = new Map<string, string[]>();
  for (const s of catalog) for (const i of inputs(s.dataset.name)) readers.set(i, [...(readers.get(i) ?? []), s.dataset.name]);

  // What it depends on and what depends on it, not its neighbours' other branches.
  const keep = new Set([dataset]);
  const walk = (next: (n: string) => string[]) => {
    const todo = [dataset];
    for (let n = todo.pop(); n !== undefined; n = todo.pop()) {
      for (const m of next(n)) if (!keep.has(m)) (keep.add(m), todo.push(m));
    }
  };
  walk(inputs);
  walk((n) => readers.get(n) ?? []);
  if (keep.size === 1) return <p className="dim">Built from no other dataset, and none is built from it yet.</p>;

  // Inputs first; a cycle, if lineage ever has one, keeps only its forward lines.
  const order: string[] = [];
  const left = new Set(keep);
  while (left.size) {
    const ready = [...left].filter((n) => inputs(n).every((i) => !left.has(i))).sort();
    const take = ready.length ? ready : [[...left].sort()[0]];
    for (const n of take) (order.push(n), left.delete(n));
  }
  const seq = new Map(order.map((n, i) => [n, i + 1]));
  const steps = order.map((n) =>
    create(StepSchema, {
      seq: seq.get(n)!,
      name: n,
      dataset: tally(byName.get(n)!) && `${tally(byName.get(n)!)} partitions`,
      after: inputs(n).filter((i) => keep.has(i) && seq.get(i)! < seq.get(n)!).map((i) => seq.get(i)!),
    }),
  );
  const states = new Map(order.map((n) => [seq.get(n)!, byName.get(n)!.health as string]));
  return (
    <Dag
      steps={steps}
      now={Date.now()}
      states={states}
      selected={seq.get(dataset)}
      pickLabel="open this dataset"
      label="dataset dependencies"
      onSelect={(n) => {
        if (order[n - 1] !== dataset) navigate({ name: "dataset", dataset: order[n - 1] });
      }}
    />
  );
}

function PartitionRow({ p, picked, pipelines }: { p: PartitionState; picked?: string; pipelines: Pipelines }) {
  const selected = !!picked && (picked === p.latest?.id || picked === p.invalid?.id);
  return (
    <tr className={selected ? "selected" : undefined}>
      <td className="mono">{partitionLabel(p.partition)}</td>
      <td>
        <HealthMark health={p.health} />
      </td>
      <td className="dim" title={p.reasons.join("\n") || undefined}>
        {p.reasons.length ? p.reasons.map((r, i) => <div key={i}>{shortIds(r)}</div>) : "—"}
      </td>
      <td onClick={(e) => e.stopPropagation()}>
        {p.health === "fresh" ? (
          <span className="dim">—</span>
        ) : p.run?.id ? (
          <RunAgain id={p.run.id} title={p.run.name ? pipelines.title(p.run.name) : undefined} />
        ) : (
          <span className="dim">—</span>
        )}
      </td>
    </tr>
  );
}

// RunAgain starts the run that built a partition's latest (or invalidated)
// version again, with the same params and on the same branch: what
// `moksha stale` suggests. Its steps that are still up to date are reused.
function RunAgain({ id, title }: { id: string; title?: string }) {
  const api = useApi();
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  const start = async () => {
    setState({ busy: true });
    try {
      const { run } = await api.runs.getRun({ runId: id });
      if (!run) throw new Error(`run ${id} not found`);
      const res = await api.runs.startRun({ tenant: run.tenant, name: run.name, paramsJson: run.paramsJson, branch: run.branch, trigger: "the web UI" });
      navigate({ name: "run", id: res.runId });
    } catch (e) {
      setState({ error: message(e) });
    }
  };
  return (
    <span className="run-again">
      <button type="button" className="small" disabled={state.busy} onClick={start} title="start the pipeline again with the same inputs">
        Run again
      </button>{" "}
      <Link to={{ name: "run", id }} className="dim small" label={`the run that built it${title ? ` (${title})` : ""}`}>
        {title ?? shortId(id)}
      </Link>
      {state.error && <div className="error small">{state.error}</div>}
    </span>
  );
}

// Health is a dataset's or partition's state, as a word with a dot.
export function HealthMark({ health }: { health: Health }) {
  return (
    <span className={`status status-${health}`}>
      <span className="dot" aria-hidden="true" />
      {health}
    </span>
  );
}

// BuiltBy names the pipelines whose steps write a dataset, as their builds say.
function BuiltBy({ dataset, pipelines }: { dataset: string; pipelines: Pipelines }) {
  const names = [...pipelines.names, ...pipelines.loops].filter((n) => pipelines.info(n)?.steps.some((s) => s.dataset === dataset));
  if (names.length === 0) return <span className="dim">—</span>;
  const out: ReactNode[] = [];
  names.forEach((n, i) => {
    if (i) out.push(", ");
    out.push(
      <Link key={n} to={{ name: "pipeline", run: n }} onClick={(e) => e.stopPropagation()}>
        {pipelines.title(n)}
      </Link>,
    );
  });
  return <span>{out}</span>;
}

// shortIds cuts the IDs (ULIDs) in a sentence short, as elsewhere: "…EJVAGVT".
function shortIds(s: string): string {
  return s.replace(/\b[0-9A-HJKMNP-TV-Z]{26}\b/g, (id) => shortId(id));
}

function retention(d: DatasetMsg): string {
  const kept: string[] = [];
  if (d.keepVersions) kept.push(`the newest ${d.keepVersions}`);
  if (d.keepFor) kept.push(`those younger than ${duration(Number(d.keepFor.seconds) * 1000)}`);
  return kept.length ? `the latest and ${kept.join(" or ")}` : "every version";
}

