package main

// A docs page: its URL (docs/<slug>/), the markdown it is made from
// (relative to the repo's root) and its title in the sidebar.
type page struct {
	Slug, Src, Title string
	// Design marks a design note: parts of it may not be built yet.
	Design bool
}

type section struct {
	Title string
	Pages []*page
}

// nav is the docs' sidebar, in reading order. A page's source is the
// repo's own markdown, so editing docs/ edits the site.
func nav() sectionList {
	return sectionList{
		{"Start here", []*page{
			{Slug: "getting-started", Src: "site/content/getting-started.md", Title: "Getting started"},
			{Slug: "pipelines", Src: "sdk/python/README.md", Title: "Pipelines and steps"},
		}},
		{"Running moksha", []*page{
			{Slug: "config", Src: "docs/config.md", Title: "Configuration"},
			{Slug: "deploy", Src: "docs/deploy.md", Title: "Deployment"},
			{Slug: "projects", Src: "docs/projects.md", Title: "Projects and moksha deploy", Design: true},
			{Slug: "remote-storage", Src: "docs/remote-storage.md", Title: "Remote storage", Design: true},
		}},
		{"How it works", []*page{
			{Slug: "architecture", Src: "docs/architecture.md", Title: "Architecture"},
			{Slug: "api-simplification", Src: "docs/api-simplification.md", Title: "Values and dataframes", Design: true},
			{Slug: "worker-pools", Src: "docs/worker-pools.md", Title: "Worker pools", Design: true},
			{Slug: "failover", Src: "docs/failover.md", Title: "Failover", Design: true},
			{Slug: "roadmap", Src: "docs/roadmap.md", Title: "Roadmap"},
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

type sectionList []section
