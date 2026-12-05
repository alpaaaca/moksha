package state

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func onBranch(p DataVersion, branch string) DataVersion {
	p.Branch = branch
	return p
}

// Main builds m1 (1h) and m2 (3h); pr-1 builds b1 (2h); main reuses b1 at 4h;
// pr-2 reuses m1 at 5h.
func branchFixture(t *testing.T, s *Store) {
	t.Helper()
	const ds = "raw.orders"
	putCatalog(t, s, []Dataset{dataset(ds, "")}, []DataVersion{
		dataVersion("m1", ds, "", time.Hour),
		onBranch(dataVersion("b1", ds, "", 2*time.Hour), "pr-1"),
		dataVersion("m2", ds, "", 3*time.Hour),
		onBranch(dataVersion("x1", ds, "", 9*time.Hour), "pr-9"), // another branch's
	})
	put(t, s, nil, func(tx *Tx) error { return tx.PutBranchReuse("t", "", "b1", t0.Add(4*time.Hour)) },
		func(tx *Tx) error { return tx.PutBranchReuse("t", "pr-2", "m1", t0.Add(5*time.Hour)) })
}

func TestLatestDataVersionOnBranches(t *testing.T) {
	s, _ := openFile(t)
	branchFixture(t, s)
	latest := func(branch string) string {
		t.Helper()
		p, err := s.LatestDataVersion(ctx, "t", "raw.orders", "", branch)
		require.NoError(t, err)
		return p.ID
	}
	assert.Equal(t, "b1", latest(""), "main reused it last; pr-9's isn't main's")
	assert.Equal(t, "b1", latest("pr-1"), "its own, though main's are newer")
	assert.Equal(t, "m1", latest("pr-2"), "its own by reuse")
	assert.Equal(t, "b1", latest("pr-3"), "main's latest, with none of its own")
	assert.Equal(t, "x1", latest("pr-9"))

	parts, err := s.ListPartitions(ctx, "t", "raw.orders", "pr-2", "", 0)
	require.NoError(t, err)
	require.Len(t, parts, 1)
	assert.Equal(t, "m1", parts[0].Latest.ID)

	// Reusing again moves it forward.
	put(t, s, nil, func(tx *Tx) error { return tx.PutBranchReuse("t", "", "m1", t0.Add(6*time.Hour)) })
	assert.Equal(t, "m1", latest(""))
}

func TestBranchFilters(t *testing.T) {
	s, _ := openFile(t)
	branchFixture(t, s)
	main, pr1 := "", "pr-1"
	got, err := s.ListDataVersions(ctx, DataVersionFilter{Branch: &main})
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"m1", "m2"}, ids(got), "built on main")
	got, err = s.ListDataVersions(ctx, DataVersionFilter{Branch: &pr1})
	require.NoError(t, err)
	assert.Equal(t, []string{"b1"}, ids(got))

	r := run("r1", RunCompleted)
	r.Branch = "pr-1"
	put(t, s, nil, func(tx *Tx) error { return tx.PutRun(r) }, func(tx *Tx) error { return tx.PutRun(run("r2", RunCompleted)) })
	runs, err := s.ListRuns(ctx, RunFilter{Branch: &pr1})
	require.NoError(t, err)
	require.Len(t, runs, 1)
	assert.Equal(t, "pr-1", runs[0].Branch)
	runs, err = s.ListRuns(ctx, RunFilter{Branch: &main})
	require.NoError(t, err)
	require.Len(t, runs, 1)
	assert.Equal(t, "r2", runs[0].ID)

	// replay --dry-run compares a branch's run with the branch's, else main's.
	params := map[string]any{"day": "2026-10-24"}
	for branch, want := range map[string]string{"": "r2", "pr-1": "r1", "pr-2": "r2"} {
		got, err := s.LatestRunWithParams(ctx, "t", "daily_revenue", branch, params)
		require.NoError(t, err)
		assert.Equal(t, want, got.ID, "on %q", branch)
	}
}

func TestExpiryKeepsEachBranchsLatest(t *testing.T) {
	s, _ := openFile(t)
	branchFixture(t, s)
	c, err := s.ExpiryCandidates(ctx, Retention{Dataset: "raw.orders", Versions: 1}, t0.Add(10*time.Hour), 100)
	require.NoError(t, err)
	// main: b1 (reused at 4h) is latest, so m2 goes; pr-1 keeps b1, pr-2 m1, pr-9 x1.
	assert.Equal(t, []string{"m2"}, ids(c))
}
