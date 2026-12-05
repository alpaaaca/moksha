# Determinism

A run survives crashes, restarts and deploys because its pipeline
function is **replayed**: whenever something new happens (a step
finished, a timer fired, a signal came), a worker calls the function
again from the top, and each `ctx` call returns its recorded result until
the replay reaches one that has none yet. There it stops, and the run
waits.

For that to work, pipeline code must make **the same `ctx` calls in the
same order on every replay**. Steps have no such rule: they run once per
attempt, and can do anything.

## The rules

In pipeline code:

| Don't | Do instead |
|---|---|
| Read the clock (`time.time`, `datetime.now`, `date.today`) | `ctx.now()`: the time of the newest result the replay used, the same every replay |
| Use randomness (`random.*`, `uuid4`, `os.urandom`) | `ctx.random()` or `ctx.rng`, seeded by the run |
| Do I/O: network, files, databases, environment variables | A step |
| Iterate a `set` to decide what to call | A sorted list |
| `except:` or `except BaseException:` | `except Exception:` |
| Call a step function directly | `ctx.step(f, ...)` |

`ctx.state` is a dict for whatever the replay computed so far; it is
rebuilt every replay, nothing more.

**Why `except Exception`**: when a replay reaches a call with no result,
`ctx` raises `mk.Blocked` to stop it. `Blocked` is a `BaseException`, so
`except Exception:` lets it through. A bare `except:` swallows it and the
run carries on with a made-up value.

## Guards and the linter

While pipeline code runs, calling `time.time`, `datetime.now`,
`date.today`, the module-level `random` functions, `uuid1`/`uuid4` or
`os.urandom` from your code raises `mk.NondeterminismError` with the line.
Libraries that read the clock themselves (such as `logging`) are left
alone, and so are steps.

`python -m moksha.lint` checks pipeline code for all of the rules before
it runs, from the source:

| Code | Finds |
|---|---|
| MK001 | The clock |
| MK002 | Randomness |
| MK003 | Iterating a set |
| MK004 | I/O, network, subprocesses, environment variables |
| MK005 | `except:` or `except BaseException` |
| MK006 | A step called directly instead of through `ctx.step` |
| MK007 | `memo=`, the old name of `reuse=` |
| MK008 | A [SQL step](sql.md)'s file or template: missing, a bad tag, `inputs=` and its `input(...)` don't agree |
| MK009 | A SQL step reading a table that isn't an input, or more than one SELECT |
| MK010 | A SQL step reading a file or URL directly |
| MK011 | `now()`, `random()` and the like in a SQL step that is reused |

It checks the modules in `pyproject.toml`, or the paths given, and the
SQL files of their SQL steps; `# noqa: MK004` silences one line (in SQL,
`-- noqa: MK009`). MK009–MK011 parse the SQL with DuckDB and are skipped,
with a note, where it isn't installed. It exits 1 if it finds anything.

## Stuck runs

A replay that contradicts what the run already did (a different step
where one was recorded, the clock read) makes the run **stuck**. Its
message names both call sites. A stuck run holds still: nothing runs,
nothing is lost. Fix the code and deploy it, and the new build resumes
the run.

The usual cause is changing a pipeline while runs of it are open. To do
that safely, see [Changing pipeline code](versioning.md).
