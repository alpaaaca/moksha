package core

import (
	"fmt"
	"regexp"
)

// Branches. A run is on a branch ("" is main), and so are the data versions it
// builds. A branch sees its own data versions, and main's where it has none
// (state.Store.LatestDataVersion); main never sees a branch's until a run on
// main reuses one (same fingerprint: same code and inputs), which makes it
// main's from then on (state.Tx.PutBranchReuse). The branch is not in the
// fingerprint, so a branch reuses what main built and the other way round.
// Schedules start runs on main only; a subscription's run is on the branch of
// the data versions that started it.

var branchName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$`)

// ValidBranch checks a branch name: "" (main), or up to 100 letters, digits
// and . _ / - , starting with a letter or digit, like a git branch (pr-123,
// feature/fx-rates). "main" itself is refused: main has no name.
func ValidBranch(b string) error {
	switch {
	case b == "":
		return nil
	case b == "main":
		return fmt.Errorf(`branch "main": main is the branch with no name; leave the branch out`)
	case !branchName.MatchString(b):
		return fmt.Errorf("branch %q: use up to 100 letters, digits, '.', '_', '/' and '-', starting with a letter or digit", b)
	}
	return nil
}
