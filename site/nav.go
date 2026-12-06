package main

// A docs page: its URL (docs/<slug>/), the markdown it is made from
// (relative to the repo's root) and its title in the sidebar.
type page struct {
	Slug, Src, Title string
}

type section struct {
	Title string
	Pages []*page
}

type sectionList []section

// nav is the docs' sidebar, in reading order, laid out like Airflow's:
// getting started, the concepts one page each, guides for tasks, and the
// reference. Most pages are in site/content; configuration and deployment
// are the repo's own docs.
func nav() sectionList {
	return sectionList{
		{"Get started", []*page{
			{Slug: "get-started/overview", Src: "site/content/get-started/overview.md", Title: "What is moksha?"},
			{Slug: "get-started/quick-start", Src: "site/content/get-started/quick-start.md", Title: "Quick start"},
			{Slug: "get-started/tutorial", Src: "site/content/get-started/tutorial.md", Title: "Tutorial"},
		}},
		{"Core concepts", []*page{
			{Slug: "concepts/architecture", Src: "site/content/concepts/architecture.md", Title: "Architecture overview"},
			{Slug: "concepts/pipelines", Src: "site/content/concepts/pipelines.md", Title: "Pipelines and runs"},
			{Slug: "concepts/steps", Src: "site/content/concepts/steps.md", Title: "Steps"},
			{Slug: "concepts/datasets", Src: "site/content/concepts/datasets.md", Title: "Datasets and data versions"},
			{Slug: "concepts/reuse", Src: "site/content/concepts/reuse.md", Title: "Reuse"},
			{Slug: "concepts/determinism", Src: "site/content/concepts/determinism.md", Title: "Determinism"},
			{Slug: "concepts/fan-out", Src: "site/content/concepts/fan-out.md", Title: "Fan-out: step_async and gather"},
			{Slug: "concepts/signals", Src: "site/content/concepts/signals.md", Title: "Sleeps and signals"},
			{Slug: "concepts/schedules", Src: "site/content/concepts/schedules.md", Title: "Schedules"},
			{Slug: "concepts/subscriptions", Src: "site/content/concepts/subscriptions.md", Title: "Subscriptions"},
			{Slug: "concepts/child-runs", Src: "site/content/concepts/child-runs.md", Title: "Runs that start runs"},
			{Slug: "concepts/versioning", Src: "site/content/concepts/versioning.md", Title: "Changing pipeline code"},
			{Slug: "concepts/dataframes", Src: "site/content/concepts/dataframes.md", Title: "Dataframes"},
			{Slug: "concepts/sql", Src: "site/content/concepts/sql.md", Title: "SQL steps"},
			{Slug: "concepts/dbt", Src: "site/content/concepts/dbt.md", Title: "dbt projects"},
			{Slug: "concepts/branches", Src: "site/content/concepts/branches.md", Title: "Branches"},
			{Slug: "concepts/projects", Src: "site/content/concepts/projects.md", Title: "Projects and workers"},
		}},
		{"Guides", []*page{
			{Slug: "guides/testing", Src: "site/content/guides/testing.md", Title: "Testing pipelines"},
			{Slug: "guides/backfills", Src: "site/content/guides/backfills.md", Title: "Backfills and reruns"},
			{Slug: "guides/deployment", Src: "docs/deploy.md", Title: "Deployment"},
		}},
		{"Reference", []*page{
			{Slug: "reference/python-api", Src: "site/content/reference/python-api.md", Title: "Python API: mk.*"},
			{Slug: "reference/ctx", Src: "site/content/reference/ctx.md", Title: "Pipeline context: ctx"},
			{Slug: "reference/cli", Src: "site/content/reference/cli.md", Title: "Command line"},
			{Slug: "reference/configuration", Src: "docs/config.md", Title: "Configuration: moksha.yaml"},
		}},
	}
}

func (s sectionList) pages() []*page {
	var out []*page
	for _, sec := range s {
		out = append(out, sec.Pages...)
	}
	return out
}

// aliases sends links to repo docs that aren't pages to the page that
// explains the same thing (without their #anchor, which it doesn't have).
var aliases = map[string]string{
	"docs/projects.md":     "concepts/projects",
	"docs/worker-pools.md": "concepts/projects",
	"docs/architecture.md": "concepts/architecture",
	"sdk/python/README.md": "reference/python-api",
}
