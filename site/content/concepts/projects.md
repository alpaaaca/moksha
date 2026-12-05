# Projects and workers

A **project** is your code plus a **project file** that says how to run
it: a Python package with a `moksha.yaml` next to its `pyproject.toml`.
`moksha dev` runs it on your machine; `moksha deploy` hands it to a
server.

## The project file

```yaml
# moksha.yaml
apiVersion: moksha.dev/v1alpha1
kind: Project
name: revenue

build:                                 # for moksha deploy: the workers' image
  dockerfile: Dockerfile
  image: ghcr.io/acme/revenue

pools:
  - name: default
    min: 1                             # always running
    max: 3                             # more while work waits
    steps: 2                           # steps one worker runs at once (default 4)
  - name: gpu
    queues: [gpu]                      # default [default]
    min: 0                             # none while nothing waits
    max: 2
    idle_after: 10m                    # stop an idle worker after this long (default 5m)

env:
  DB_URL: {secret: revenue-db}         # the server holds the value
  LOG_LEVEL: info
```

The pipelines themselves aren't in it: they are the modules
`pyproject.toml` lists.

```toml
[tool.moksha]
modules = ["revenue.pipelines", "revenue.nightly"]
```

## Pools and queues

A **pool** is a group of identical workers. Each pool serves some
**queues**, and runs between `min` and `max` workers: the server starts
more while work waits on those queues and stops idle ones after
`idle_after`. With `min: 0`, nothing runs until there is work.

Steps and pipelines choose their queue (`@mk.step(queue="gpu")`); the
default is `default`. So the heavy steps of a pipeline can go to a pool of
big machines while the rest share a small one.

## Builds

When a worker starts, it registers its **build**: the pipelines its
modules define and each step's [code version](reuse.md#code-versions).
The server hands a worker only work its build can do, so projects with
different code can share one server. A deploy of new code is a new build:
its workers start, and the old ones finish what they run and stop.

## The worker

The worker is `python -m moksha.worker`. `moksha dev` and `moksha server`
start it for you from your pools; you rarely run it by hand. When you do
(a worker on another machine):

```bash
MOKSHA_SERVER=http://moksha.internal:7070 python -m moksha.worker
```

| Flag | Meaning |
|---|---|
| `modules...` | Modules to import; default `[tool.moksha] modules` |
| `--server` | The server's API (`$MOKSHA_SERVER`; default `http://127.0.0.1:7070`) |
| `--queue` | A queue to take work from (repeatable; default `default`) |
| `--steps N` | Steps to run at once (default 4) |
| `--data auto\|local\|remote` | Read the bucket directly or through URLs; `auto` picks |
| `--versions` | Print what each step's code version covers, and exit |
| `--build-json` | Print the build it would register, and exit |

A worker needs to reach only the server's API: no shared filesystem and
no storage credentials. If the server is down when a step finishes, the
worker keeps the result until it can report it. Ctrl-C stops polling and
lets running steps finish.

## Where workers run

| Where | How |
|---|---|
| Your machine | `moksha dev` in the project: workers run its code in place, redeployed on every change |
| A server | `moksha deploy`: workers are containers of the project's image (or processes in place with `--local`) |
| Kubernetes | `moksha deploy --push` to a server installed with the Helm chart: each pool is a Deployment, scaled from the work waiting |

See [Deployment](../../../docs/deploy.md).
