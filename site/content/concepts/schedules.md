# Schedules

A pipeline with a **schedule** is started by the server on its own, once
per **data interval**: the stretch of time a run covers.

```python
@mk.pipeline(schedule=mk.Schedule("0 3 * * *", interval="daily", catch_up="all"))
def daily_revenue(ctx, interval: mk.Interval):
    day = interval.start.date()      # yesterday; interval.end is today 00:00 UTC
    ...
```

A scheduled pipeline takes an `interval` input, a `mk.Interval` with a
`start` and an `end` (timezone-aware datetimes; the interval is `[start,
end)`). Building on the interval, not on "now", means a run for
2026-10-01 computes 2026-10-01, whether it starts on time, a day late, or
in a backfill.

## `mk.Schedule`

```python
mk.Schedule(cron, interval="cron", timezone="", catch_up="latest")
```

| Field | Meaning |
|---|---|
| `cron` | When runs start: a standard 5-field cron (`minute hour day month weekday`) |
| `interval` | The data each run covers: `hourly`, `daily`, `weekly`, `monthly` (the previous full period), or `cron` (from the previous tick to this one) |
| `timezone` | An IANA zone (`Europe/Berlin`) the cron fires in and whose days the intervals are; default UTC |
| `catch_up` | What happens to runs that came due while no server ran: `latest` starts the newest, `all` every one, oldest first, `skip` none |

`schedule="*/15 * * * *"`, a plain string, is `mk.Schedule` with the
`cron` interval.

**Time zones.** With `timezone="Europe/Berlin"` the cron fires on Berlin's
clock, and a `daily` interval is a Berlin day, including the 23- and
25-hour days when the clocks change. moksha still shows every time in
UTC.

## Schedules are code

A schedule is part of the pipeline's code, so it comes with a deploy: a
new build with another schedule, or none, replaces it. There is nothing to
turn on in a UI.

```bash
moksha schedules         # every schedule: cron, timezone, interval, catch-up, next run
```

To start a scheduled pipeline by hand, give it an interval; the web UI's
"Start a run" fills in the latest. For a backfill, write the work in a
pipeline that takes a day, and have the scheduled pipeline run it:

```python
@mk.pipeline(schedule=mk.Schedule("0 3 * * *", interval="daily"))
def nightly(ctx, interval: mk.Interval):
    return ctx.run(daily, day=interval.start.date().isoformat())
```

Then `moksha replay daily --param day=2026-01-01..2026-03-31` backfills
any range.
