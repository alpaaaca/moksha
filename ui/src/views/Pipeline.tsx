import { useApi } from "../api";
import { ago, duration, fromNow, Status, when } from "../format";
import { create } from "@bufbuild/protobuf";

import { StepSchema, type Run, type Step } from "../gen/moksha/v1/run_pb";
import type { PlannedStep } from "../gen/moksha/v1/worker_pb";
import { usePoll } from "../hooks";
import { usePipelines } from "../pipelines";
import { Link, type PipelineTab } from "../router";
import { Hint } from "../words";
import { Dag } from "./Dag";
import { PipelineRuns } from "./PipelineRuns";
import { PipelineWorkers } from "./PipelineWorkers";
import { Crumbs } from "./Crumbs";
import { StartRun, summary } from "./RunList";

const TABS: { tab: PipelineTab; label: string }[] = [
  { tab: "steps", label: "Steps" },
  { tab: "runs", label: "Runs" },
  { tab: "workers", label: "Workers" },
  { tab: "start", label: "Start a run" },
];

// Pipeline: one pipeline (a run by name): what it is and how it is started,
// then a tab each for its steps as a graph (first: what it does), its runs
// (by day and hour), the workers that worked on it, and starting a run. Each tab asks only for
// what it shows, and has its own URL.
export function Pipeline({ run, tab }: { run: string; tab: PipelineTab }) {
  const api = useApi();
  const pipelines = usePipelines();
  const all = usePoll(() => api.runs.listRuns({ name: run, limit: 500 }), [run]);
  const latest = all.data?.runs[0];
  const info = pipelines.info(run);
  const s = all.data && all.data.runs.length ? summary(all.data.runs) : undefined;
  const schedule = pipelines.schedule(run);
  const sub = pipelines.subscription(run);
  const now = Date.now();

  return (
    <section>
      <Crumbs items={[...pipelines.trail(run), { label: pipelines.title(run) }]} />
      <div className="page-head">
        <h1>{pipelines.title(run)}</h1>
        {s && <Status status={s.last.status} />}
      </div>
      {info?.description && <p className="lede">{info.description}</p>}
      <dl className="facts meta">
        <dt>in code</dt>
        <dd className="mono">{run}</dd>
        <dt>runs</dt>
        <dd>
          {schedule ? (
            <>
              on a schedule: <span className="mono">{schedule.cron}</span>
              {` (${schedule.timezone || "UTC"})`}, {schedule.interval} data, catch-up {schedule.catchUp || "latest"}
            </>
          ) : sub ? (
            <>
              when new data arrives in <span className="mono">{sub.datasets.join(", ")}</span>
              {sub.waiting > 0 && ` (${sub.waiting} waiting)`}
            </>
          ) : (
            "when started (from here, moksha start, or another pipeline)"
          )}
        </dd>
        {schedule && (
          <>
            <dt>next run</dt>
            <dd>
              {fromNow(schedule.nextRun, now)} <span className="dim">({when(schedule.nextRun)})</span>
            </dd>
          </>
        )}
        {s && (
          <>
            <dt>history</dt>
            <dd>
              {all.data!.runs.length} runs, last {ago(s.last.createdAt, now)}
              {s.usually !== undefined && `, usually ${duration(s.usually)}`}
              {s.failed > 0 && <span className="error">, {s.failed} failed</span>}
            </dd>
          </>
        )}
      </dl>

      <nav className="tabs" role="tablist" aria-label="pipeline">
        {TABS.map((t) => (
          <Link
            key={t.tab}
            to={{ name: "pipeline", run, tab: t.tab }}
            role="tab"
            selected={t.tab === tab}
            className={t.tab === tab ? "tab active" : "tab"}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <div role="tabpanel" aria-label={TABS.find((t) => t.tab === tab)!.label}>
        {tab === "runs" && <PipelineRuns run={run} />}
        {tab === "steps" && <Steps planned={info?.steps ?? []} latest={latest} loaded={!!all.data} now={now} />}
        {tab === "workers" && <PipelineWorkers run={run} />}
        {tab === "start" && (
          <>
            {/* A scheduled pipeline takes its data interval as an input: start with the latest one. */}
            <StartRun run={run} inputs={schedule?.latestParamsJson || latest?.paramsJson || "{}"} />
            {schedule?.latestParamsJson && <p className="dim small">inputs of the latest interval that came due</p>}
          </>
        )}
      </div>
    </section>
  );
}

// Steps: the pipeline's steps as a graph, and which data each one writes.
// A pipeline whose steps are known before it runs (a dbt project's models)
// shows them all, each as the latest run left it, or plain where it didn't
// run them; for the others, pipeline code decides its steps as it runs, so
// the graph is its newest run's.
function Steps({ planned, latest, loaded, now }: { planned: PlannedStep[]; latest?: Run; loaded: boolean; now: number }) {
  const api = useApi();
  const graph = usePoll(() => (latest ? api.runs.getRun({ runId: latest.id }) : Promise.resolve(undefined)), [latest?.id]);
  const ran = graph.data?.run?.steps ?? [];
  if (graph.error) return <p className="error">{graph.error}</p>;
  const head = (
    <h2>
      Steps <Hint word="step" />
    </h2>
  );
  if (planned.length) {
    return (
      <>
        {head}
        <Dag steps={withRuns(planned, ran)} now={now} />
        <p className="dim small">
          {latest ? (
            <>
              as the <Link to={{ name: "run", id: latest.id }}>latest run</Link> left them, {ago(latest.createdAt, now)}; plain: not in that run
            </>
          ) : (
            "what it runs; no run yet"
          )}
        </p>
      </>
    );
  }
  if (!ran.length) return <p className="dim">{loaded && (!latest || graph.data) ? "no run has steps yet" : "loading…"}</p>;
  return (
    <>
      {head}
      <Dag steps={ran} now={now} plain />
      <p className="dim small">
        as in the <Link to={{ name: "run", id: latest!.id }}>latest run</Link>, {ago(latest!.createdAt, now)}
      </p>
    </>
  );
}

// withRuns makes the planned steps steps the graph can draw: each with what
// it reads, and how its newest step of that name in ran ended (no status:
// it didn't run).
export function withRuns(planned: PlannedStep[], ran: Step[]): Step[] {
  const seq = new Map(planned.map((p, i) => [p.name, i + 1]));
  const last = new Map<string, Step>();
  for (const r of [...ran].sort((a, b) => a.seq - b.seq)) last.set(r.name, r);
  return planned.map((p, i) => {
    const after = p.after.map((a) => seq.get(a)).filter((a): a is number => a !== undefined);
    const r = last.get(p.name);
    return create(StepSchema, r ? { ...r, seq: i + 1, after } : { seq: i + 1, name: p.name, dataset: p.dataset, after });
  });
}
