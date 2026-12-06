package core

import (
	"fmt"

	"github.com/alper/moksha/internal/state"
)

// Single-flight. Two runs that need the same memoized step at the same time
// (a backfill and the daily schedule, say) would both miss the memo lookup,
// since neither has finished. So the first one to run a fingerprint owns the
// flight; a later step with the same fingerprint waits for it instead of
// running. When the owner completes (with its data version committed, if it has an
// output), every waiter reuses what it produced. When
// the owner fails or is cancelled, the first waiter runs itself, under its
// own retry policy, and the rest wait on it.
//
// Flights live in memory; a new leader rebuilds them from the steps it
// restores.

type flight struct {
	owner   *stepState
	waiters []*stepState
}

func flightKey(l *stepState) string { return l.run.rec.Tenant + "\x00" + l.rec.Fingerprint }

// runOrWait runs a step that missed the memo lookup, unless its fingerprint
// is already running. A step without reuse=, or of a run that reuses
// nothing, doesn't wait for another run's: it runs (and owns the flight if
// there is none, so steps that may reuse can wait for it).
func (c *Core) runOrWait(l *stepState) {
	if l.rec.Fingerprint == "" {
		c.startAttempt(l)
		return
	}
	if f := c.flights[flightKey(l)]; f != nil {
		if !l.memo.on || l.run.rec.Reuse == state.ReuseNone {
			c.startAttempt(l)
			return
		}
		c.waitOn(l, f)
		return
	}
	c.flights[flightKey(l)] = &flight{owner: l}
	c.startAttempt(l)
}

func (c *Core) waitOn(l *stepState, f *flight) {
	l.rec.Status = state.StepWaiting
	l.flight = f
	f.waiters = append(f.waiters, l)
	c.dirtyStep(l)
	c.emitH(state.EventStepWaiting, l.run, "", stepWaitingPayload{
		Seq: l.rec.Seq, Fingerprint: l.rec.Fingerprint, Run: f.owner.run.rec.ID, OnSeq: f.owner.rec.Seq})
}

// landFlight settles the flight l owns, once l has finished.
func (c *Core) landFlight(l *stepState) {
	key := flightKey(l)
	f := c.flights[key]
	if f == nil || f.owner != l {
		return
	}
	delete(c.flights, key)
	if l.rec.Status == state.StepCompleted && (l.dataVersion != "" || l.output == nil) {
		for _, w := range f.waiters {
			w.flight = nil
			c.reuseStep(w, memoMatch{dataVersion: l.dataVersion, branch: l.run.rec.Branch, runID: l.rec.RunID,
				seq: l.rec.Seq, result: l.rec.Result})
		}
		return
	}
	c.passFlight(key, f, fmt.Sprintf("the run it waited for (run %s, step %d) %s", l.rec.RunID, l.rec.Seq, l.rec.Status))
}

// passFlight hands f, whose owner no longer runs its fingerprint, to its
// first waiter, which runs itself (with reason); the rest wait on it.
func (c *Core) passFlight(key string, f *flight, reason string) {
	if len(f.waiters) == 0 {
		return
	}
	next := f.waiters[0]
	next.flight = nil
	next.rec.Status = state.StepScheduled
	next.rec.RunReason = reason
	c.dirtyStep(next)
	nf := &flight{owner: next}
	c.flights[key] = nf
	for _, w := range f.waiters[1:] {
		w.flight = nil
		c.waitOn(w, nf)
	}
	c.startAttempt(next)
}

// leaveFlight takes a waiting step out of its flight (it was cancelled).
func (c *Core) leaveFlight(l *stepState) {
	f := l.flight
	if f == nil {
		return
	}
	l.flight = nil
	for i, w := range f.waiters {
		if w == l {
			f.waiters = append(f.waiters[:i], f.waiters[i+1:]...)
			return
		}
	}
}

// reuseStep completes l with what a step with the same fingerprint produced,
// earlier or in the flight it waited on, without running anything.
func (c *Core) reuseStep(l *stepState, m memoMatch) {
	l.dataVersion, l.rec.Reused = m.dataVersion, true
	l.rec.RunReason = ""
	c.emitH(state.EventStepReused, l.run, "", stepReusedPayload{
		Seq: l.rec.Seq, DataVersion: m.dataVersion, Run: m.runID, OnSeq: m.seq, Fingerprint: l.rec.Fingerprint})
	if h := l.run; m.dataVersion != "" && m.branch != h.rec.Branch {
		// Built on another branch: from now on it is this run's branch's too
		// (main reusing what a branch built is how a branch's data reaches main).
		tenant, branch, id, at := h.rec.Tenant, h.rec.Branch, m.dataVersion, c.now()
		c.b.catalog = append(c.b.catalog, func(tx *state.Tx) error { return tx.PutBranchReuse(tenant, branch, id, at) })
	}
	c.finishStep(l, state.StepCompleted, m.result, "", "")
	c.wake(l.run)
}

// restoreFlights rebuilds flights from restored steps: every unfinished step
// with a fingerprint owns one (the first per fingerprint), waiting steps
// rejoin it, and a waiting step whose owner is gone runs itself. Restored
// steps don't know their reuse=, so one without it may own a flight too;
// only steps with reuse= wait (runOrWait), and they may take its result.
func (c *Core) restoreFlights(steps []*stepState) {
	var waiting []*stepState
	for _, l := range steps {
		switch {
		case l.rec.Fingerprint == "":
		case l.rec.Status == state.StepWaiting:
			waiting = append(waiting, l)
		case c.flights[flightKey(l)] == nil:
			c.flights[flightKey(l)] = &flight{owner: l}
		}
	}
	for _, l := range waiting {
		if f := c.flights[flightKey(l)]; f != nil {
			l.flight = f
			f.waiters = append(f.waiters, l)
			continue
		}
		l.rec.Status = state.StepScheduled
		c.dirtyStep(l)
		c.runOrWait(l)
	}
}
