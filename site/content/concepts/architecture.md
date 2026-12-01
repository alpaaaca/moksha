# Architecture overview

moksha has three parts: a **server** that records and schedules, **workers**
that run your code, and a **bucket** that holds your data.

```text
          moksha server  (one Go binary)
   ┌──────────────────────────────────────────┐
   │  event log + catalog (SQLite)   web UI   │
   │  scheduler, timers, reuse          API   │
   └──────────────┬──────────────────┬────────┘
                  │ work, results    │ data
          ┌───────┴───────┐   ┌──────┴────────────┐
          │ your workers  │   │ bucket            │
          │ (Python SDK)  │   │ (directory or S3) │
          └───────────────┘   └───────────────────┘
```

## The server

The server never runs your code. It:

- records everything that happens to a run as **events** in its event
  log (a step was scheduled, finished, failed; a timer fired; a signal
  came), and derives the state of runs, steps and the catalog from them;
- holds **queues** of work for workers to take, and **timers** for sleeps,
  signal timeouts, retries and schedules;
- decides which steps can be **reused** instead of run;
- keeps the **catalog**: every dataset, every data version and its
  lineage;
- serves the API, the web UI and, to workers on other machines, the data.

Its state is one SQLite database in its data directory. `moksha dev` runs
it with your project's workers in one terminal; `moksha server` runs it as
a service.

## Workers

A worker is a process that runs your project's code:
`python -m moksha.worker`. It imports the modules your project lists,
tells the server which pipelines and steps it has (its **build**), and
then pulls two kinds of work from its queues:

- **Run tasks**: replay a pipeline function against its run's history,
  and send back what the pipeline wants to do next (start this step,
  sleep, wait for that signal).
- **Step tasks**: call a step function with its arguments and send back
  its result and the files it wrote.

Workers are started by the server from your project's **pools**, as
processes, containers or Kubernetes Deployments, and scaled from the work
waiting on their queues. See [Projects and workers](projects.md).

## The bucket

The bucket holds data versions: a local directory, or an `s3://` bucket.
Only the server opens it. A worker on the server's machine reads and
writes the directory directly; a worker anywhere else moves data through
short-lived URLs the server hands it for each step. Step code is the same
either way.

## A run, start to finish

1. You start a run (`moksha start`, a schedule, new data, the web UI). The
   server records `RunStarted` and queues a run task.
2. A worker takes it and calls the pipeline function. The first
   `ctx.step(...)` has no result yet, so the replay stops there and the
   worker reports "start step `extract`".
3. The server records that, checks whether `extract` can be reused, and
   if not queues a step task.
4. A worker runs `extract`, writes its output, and reports. The server
   saves the data version and records `StepFinished`.
5. Something new happened, so the server queues another run task. A worker
   replays the pipeline from the top: `ctx.step(extract, ...)` now returns
   its recorded result at once, and the replay stops at the next step.
6. This repeats until the function returns or raises. The run is
   **completed** or **failed**.

A worker can crash at any point. A step whose worker stops sending
heartbeats is retried; a run task is simply handed out again. Because
pipeline code is replayed, it has rules to follow: see
[Determinism](determinism.md).

## Words

| Word | Meaning |
|---|---|
| Pipeline | Code that decides which steps run, with which inputs |
| Run | One execution of a pipeline, for some inputs |
| Step | One side-effecting call: a unit of real work, run on a worker |
| Dataset | A named table or set of files, optionally partitioned |
| Data version | An immutable version of a dataset: a step's output |
| Reused | A step that didn't run because an earlier result stands in |
| Queue | Where workers pull run and step tasks from |
| Build | A project's code as a worker registers it: its pipelines and each step's code version |
| Event log | A run's events: what a replay reads |
