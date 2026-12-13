import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { useState, type ReactNode } from "react";

import { useApi } from "../api";
import { datasetState, partitionLabel, summary, useCatalog, useDatasetState, type DatasetState, type Health, type PartitionState } from "../catalog";
import type { Dataset as DatasetMsg, DataVersion, Lineage } from "../gen/moksha/v1/catalog_pb";
import { ago, duration, shortId, when } from "../format";
import { message, usePoll } from "../hooks";
import { Icon } from "../icons";
import { usePipelines, type Pipelines } from "../pipelines";
import { Link, navigate } from "../router";
import { Crumbs } from "./Crumbs";

const EVERY = 10000;

// Data: the datasets apart from any group (pipelines of several groups can
// write and read one), each with its state: is what is there up to date?
// The ones that need something come first.
export function Data() {
  const catalog = useCatalog(EVERY);
  const pipelines = usePipelines();
  const states = catalog.data;
  const count = (h: Health) => states?.filter((s) => s.health === h).length ?? 0;

  return (
    <section>
      <div className="page-head">
        <h1>Data</h1>
      </div>
      <p className="lede">Every dataset your steps write, and whether what is there is up to date: invalidated, out of date since its inputs or code changed, or fresh.</p>
      {catalog.error && <p className="error">{catalog.error}</p>}
      {!states && !catalog.error && <p className="dim">loading…</p>}
      {states && states.length === 0 && (
        <p className="empty">
          No datasets yet. A step with an output (<code>@mk.step(output=mk.Dataset(...))</code>) adds one the first time it runs.
        </p>
      )}
      {states && states.length > 0 && (
        <>
          <dl className="stats">
            <div>
              <dt>datasets</dt>
              <dd>{states.length}</dd>
            </div>
            <div>
              <dt>invalid</dt>
              <dd className={count("invalid") ? "bad" : ""}>{count("invalid")}</dd>
            </div>
            <div>
              <dt>stale</dt>
              <dd className={count("stale") ? "warn" : ""}>{count("stale")}</dd>
            </div>
            <div>
              <dt>fresh</dt>
              <dd>{count("fresh")}</dd>
            </div>
          </dl>
          <table className="datasets">
            <thead>
              <tr>
                <th>dataset</th>
                <th>state</th>
                <th>partitions</th>
                <th>built by</th>
                <th>last change</th>
              </tr>
            </thead>
            <tbody>
              {states.map((s) => (
                <DatasetRow key={s.dataset.name} state={s} pipelines={pipelines} />
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function DatasetRow({ state: s, pipelines }: { state: DatasetState; pipelines: Pipelines }) {
  const to = { name: "dataset", dataset: s.dataset.name } as const;
  return (
    <tr className="clickable" onClick={() => navigate(to)}>
      <td>
        <Link to={to} className="mono">
          {s.dataset.name}
        </Link>
      </td>
      <td>
        <HealthMark health={s.health} />
      </td>
      <td className="dim">{summary(s)}</td>
      <td>
        <BuiltBy dataset={s.dataset.name} pipelines={pipelines} />
      </td>
      <td className="dim" title={s.changed ? when(timestampFromMs(s.changed)) : undefined}>
        {s.changed ? ago(timestampFromMs(s.changed)) : "never"}
      </td>
    </tr>
  );
}

// Dataset: one dataset's partitions, each with its state and why, and the
// run that brings it up to date; a data version of it, when one is picked.
export function Dataset({ dataset, version }: { dataset: string; version?: string }) {
  const api = useApi();
  const pipelines = usePipelines();
  const info = usePoll(() => api.catalog.listDatasets({}), [], 0).data?.datasets.find((d) => d.name === dataset);
  const parts = useDatasetState(dataset, EVERY);
  const state = info && parts.data ? datasetState(info, parts.data) : undefined;

  return (
    <section>
      <Crumbs items={[{ label: "Data", to: { name: "data" } }, { label: dataset }]} />
      <div className="page-head">
        <h1>{dataset}</h1>
        {state && <HealthMark health={state.health} />}
      </div>
      {state && <p className="lede">{summary(state)}</p>}
      {parts.error && <p className="error">{parts.error}</p>}
      {!parts.data && !parts.error && <p className="dim">loading…</p>}
      {info && (
        <dl className="facts meta">
          <dt>partitioned by</dt>
          <dd>{info.partitionKey ? <span className="mono">{info.partitionKey}</span> : "not partitioned"}</dd>
          <dt>built by</dt>
          <dd>
            <BuiltBy dataset={dataset} pipelines={pipelines} />
          </dd>
          <dt>keeps</dt>
          <dd>{retention(info)}</dd>
          <dt>since</dt>
          <dd>{when(info.createdAt)}</dd>
        </dl>
      )}
      {parts.data && parts.data.length > 0 && (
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
                <th>latest version</th>
                <th>versions</th>
                <th>refresh</th>
              </tr>
            </thead>
            <tbody>
              {parts.data.map((p) => (
                <PartitionRow key={p.partition} dataset={dataset} p={p} picked={version} pipelines={pipelines} />
              ))}
            </tbody>
          </table>
          </div>
          {parts.data.some((p) => p.health !== "fresh") && (
            <p className="dim small">
              Or from a terminal: <code>moksha stale {dataset}</code> lists what is out of date with the replay that refreshes it.
            </p>
          )}
        </>
      )}
      {version && <Version key={version} id={version} dataset={dataset} />}
    </section>
  );
}

function PartitionRow({ dataset, p, picked, pipelines }: { dataset: string; p: PartitionState; picked?: string; pipelines: Pipelines }) {
  const shown = p.invalid ?? p.latest;
  const to = shown ? ({ name: "dataset", dataset, version: shown.id } as const) : undefined;
  const selected = !!picked && (picked === p.latest?.id || picked === p.invalid?.id);
  return (
    <tr className={[to && "clickable", selected && "selected"].filter(Boolean).join(" ")} onClick={() => to && navigate(to)}>
      <td className="mono">{partitionLabel(p.partition)}</td>
      <td>
        <HealthMark health={p.health} />
      </td>
      <td className="dim">{p.reasons.length ? p.reasons.map((r, i) => <div key={i}>{r}</div>) : "—"}</td>
      <td>
        {p.latest ? (
          <span>
            <span className="mono">{shortId(p.latest.id)}</span> <span className="dim small">{ago(p.latest.committedAt)}</span>
          </span>
        ) : (
          <span className="dim">none left</span>
        )}
      </td>
      <td className="dim">{p.versions}</td>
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

// Version: one data version: what it is, its files, what it was built from
// and what was built from it, and the partition's versions before it.
function Version({ id, dataset }: { id: string; dataset: string }) {
  const api = useApi();
  const res = usePoll(() => api.catalog.getDataVersion({ id }), [id], 0);
  const v = res.data?.dataVersion;
  const history = usePoll(
    () => (v ? api.catalog.listDataVersions({ dataset, partition: v.partition, limit: 20 }) : Promise.resolve(undefined)),
    [v?.id],
    0,
  ).data?.dataVersions;
  if (res.error) return <p className="error">{res.error}</p>;
  if (!res.data || !v) return <p className="dim">loading…</p>;
  const m = res.data.manifest;

  return (
    <div className="version-detail">
      <div className="toolbar">
        <h2>Version</h2>
        <span className="mono">{shortId(v.id)}</span>
        <span className={`status status-${v.state}`}>
          <span className="dot" aria-hidden="true" />
          {v.state}
        </span>
      </div>
      <dl className="facts meta">
        <dt>partition</dt>
        <dd className="mono">{partitionLabel(v.partition)}</dd>
        <dt>built by</dt>
        <dd>
          step <span className="mono">{res.data.step || `#${v.stepSeq}`}</span> in{" "}
          <Link to={{ name: "run", id: v.runId, step: v.stepSeq || undefined }} className="mono">
            {shortId(v.runId)}
          </Link>
        </dd>
        <dt>committed</dt>
        <dd>{v.committedAt ? when(v.committedAt) : "not committed"}</dd>
        {v.reason && (
          <>
            <dt>why {v.state}</dt>
            <dd>{v.reason}</dd>
          </>
        )}
        {v.branch && (
          <>
            <dt>branch</dt>
            <dd className="mono">{v.branch}</dd>
          </>
        )}
        <dt>content</dt>
        <dd className="mono small">{v.contentHash || "—"}</dd>
        <dt>id</dt>
        <dd className="mono small">{v.id}</dd>
      </dl>

      <div className="version-cols">
        <Lineages title="Built from" lineage={res.data.upstream} self={v.id} />
        <Lineages title="Built from it" lineage={res.data.downstream} self={v.id} />
      </div>

      <h3>Files</h3>
      {m ? (
        m.files.length ? (
          <ul className="files">
            {m.files.map((f) => (
              <li key={f.path}>
                <span className="mono">{f.path}</span> <span className="dim small">{bytes(Number(f.size))}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="dim">no files{m.resultJson ? `; the step returned ${m.resultJson}` : ""}</p>
        )
      ) : (
        <p className="dim">{res.data.manifestError || "can't be read"}</p>
      )}

      {history && history.length > 1 && (
        <>
          <h3>Versions of {partitionLabel(v.partition)}</h3>
          <table className="history-versions">
            <tbody>
              {history.map((h) => (
                <tr key={h.id} className={["clickable", h.id === v.id && "selected"].filter(Boolean).join(" ")} onClick={() => navigate({ name: "dataset", dataset, version: h.id })}>
                  <td className="mono">{shortId(h.id)}</td>
                  <td>
                    <span className={`status status-${h.state}`}>
                      <span className="dot" aria-hidden="true" />
                      {h.state}
                    </span>
                  </td>
                  <td className="dim">{h.reason}</td>
                  <td className="dim">{ago(h.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

// Lineages lists the other data versions of a lineage, each a link to its dataset's page.
function Lineages({ title, lineage, self }: { title: string; lineage?: Lineage; self: string }) {
  const others = (lineage?.dataVersions ?? []).filter((d) => d.id !== self);
  return (
    <div>
      <h3>{title}</h3>
      {others.length === 0 ? (
        <p className="dim">nothing</p>
      ) : (
        <ul className="versions">
          {others.map((d: DataVersion) => (
            <li key={d.id}>
              <Icon name="dataset" size={14} />
              <Link to={{ name: "dataset", dataset: d.dataset, version: d.id }} className="mono">
                {d.dataset}
              </Link>
              {d.partition && <span className="mono dim">{d.partition}</span>}
              <span className="mono dim small">{shortId(d.id)}</span>
              {d.state !== "committed" && <span className={`status status-${d.state}`}>{d.state}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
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

function retention(d: DatasetMsg): string {
  const kept: string[] = [];
  if (d.keepVersions) kept.push(`the newest ${d.keepVersions}`);
  if (d.keepFor) kept.push(`those younger than ${duration(Number(d.keepFor.seconds) * 1000)}`);
  return kept.length ? `each partition's latest, and ${kept.join(" or ")}` : "every version";
}

function bytes(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i ? n.toFixed(1) : n} ${units[i]}`;
}

