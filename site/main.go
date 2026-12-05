// Command site builds moksha's website: a landing page and the docs, made
// from the repo's own markdown (docs/, sdk/python/README.md) so the site
// never drifts from them.
//
//	cd site && go run .                  # writes site/dist
//	go run . -serve 127.0.0.1:4000       # build, then serve it
//	go run . -base /moksha/              # for a site served under a path (GitHub Pages)
//
// It is a module of its own, so the moksha binary's go.mod doesn't carry
// the markdown libraries.
package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"html/template"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"

	"github.com/alecthomas/chroma/v2"
	chromahtml "github.com/alecthomas/chroma/v2/formatters/html"
	"github.com/alecthomas/chroma/v2/lexers"
	"github.com/alecthomas/chroma/v2/styles"
	"github.com/yuin/goldmark"
	highlighting "github.com/yuin/goldmark-highlighting/v2"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/renderer/html"
	"github.com/yuin/goldmark/text"
)

const repo = "https://github.com/alpaaaca/moksha"

//go:embed templates/*.html
var templatesFS embed.FS

//go:embed assets
var assetsFS embed.FS

func main() {
	root := flag.String("root", "..", "the repo's root")
	out := flag.String("out", "dist", "where the site is written")
	base := flag.String("base", "/", "the path the site is served under, with slashes at both ends")
	version := flag.String("version", "", "the release the install commands name (default: the newest v* git tag)")
	serve := flag.String("serve", "", "after building, serve the site on this address")
	flag.Parse()

	if *version == "" {
		*version = latestTag(*root)
	}
	b := &builder{root: *root, out: *out, base: normBase(*base), version: *version}
	if err := b.build(); err != nil {
		log.Fatal(err)
	}
	fmt.Printf("site: %d pages in %s (release %s)\n", len(nav().pages())+1, *out, *version)

	if *serve != "" {
		h := http.StripPrefix(strings.TrimSuffix(b.base, "/"), http.FileServer(http.Dir(*out)))
		fmt.Printf("site: serving http://%s%s\n", *serve, b.base)
		log.Fatal(http.ListenAndServe(*serve, h))
	}
}

func normBase(s string) string {
	s = "/" + strings.Trim(s, "/") + "/"
	if s == "//" {
		return "/"
	}
	return s
}

// latestTag is the newest release tag (v1.2.3) the checkout knows.
func latestTag(root string) string {
	cmd := exec.Command("git", "tag", "--list", "v*", "--sort=-v:refname")
	cmd.Dir = root
	if b, err := cmd.Output(); err == nil {
		if tag, _, _ := strings.Cut(string(b), "\n"); tag != "" {
			return strings.TrimSpace(tag)
		}
	}
	return "v0.0.0"
}

type builder struct {
	root, out, base, version string
	tmpl                     *template.Template
	md                       goldmark.Markdown
	bySrc                    map[string]*page
}

// A rendered docs page.
type rendered struct {
	*page
	Body    template.HTML
	TOC     []tocEntry
	EditURL string
	Prev    *page
	Next    *page
}

type tocEntry struct {
	ID, Text string
	Level    int
}

type searchEntry struct {
	Page    string `json:"p"`
	Heading string `json:"h"`
	URL     string `json:"u"`
	Text    string `json:"t"`
}

func (b *builder) build() error {
	b.bySrc = map[string]*page{}
	for _, p := range nav().pages() {
		b.bySrc[p.Src] = p
	}
	funcs := template.FuncMap{
		"url":   func(p string) string { return b.base + strings.TrimPrefix(p, "/") },
		"nav":   func() sectionList { return nav() },
		"repo":  func() string { return repo },
		"ver":   func() string { return b.version },
		"verNo": func() string { return strings.TrimPrefix(b.version, "v") },
		"hl":    highlight,
	}
	var err error
	if b.tmpl, err = template.New("").Funcs(funcs).ParseFS(templatesFS, "templates/*.html"); err != nil {
		return err
	}
	b.md = goldmark.New(
		goldmark.WithExtensions(
			extension.GFM,
			highlighting.NewHighlighting(
				highlighting.WithFormatOptions(chromahtml.WithClasses(true)),
				highlighting.WithGuessLanguage(false),
			),
		),
		goldmark.WithParserOptions(parser.WithAutoHeadingID()),
		goldmark.WithRendererOptions(html.WithUnsafe()),
	)

	if err := os.RemoveAll(b.out); err != nil {
		return err
	}
	if err := b.copyAssets(); err != nil {
		return err
	}

	pages := nav().pages()
	var index []searchEntry
	for i, p := range pages {
		r, entries, err := b.render(p)
		if err != nil {
			return fmt.Errorf("%s: %w", p.Src, err)
		}
		if i > 0 {
			r.Prev = pages[i-1]
		}
		if i < len(pages)-1 {
			r.Next = pages[i+1]
		}
		if err := b.write(path.Join("docs", p.Slug, "index.html"), "doc.html", r); err != nil {
			return err
		}
		index = append(index, entries...)
	}
	if err := b.write("index.html", "home.html", nil); err != nil {
		return err
	}
	if err := b.write("404.html", "notfound.html", nil); err != nil {
		return err
	}
	if err := b.write("docs/index.html", "redirect.html", b.base+"docs/"+pages[0].Slug+"/"); err != nil {
		return err
	}
	js, err := json.Marshal(index)
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(b.out, "search.json"), js, 0o644); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(b.out, ".nojekyll"), nil, 0o644)
}

func (b *builder) write(name, tmpl string, data any) error {
	var buf bytes.Buffer
	if err := b.tmpl.ExecuteTemplate(&buf, tmpl, data); err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	dst := filepath.Join(b.out, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	return os.WriteFile(dst, buf.Bytes(), 0o644)
}

func (b *builder) copyAssets() error {
	err := fs.WalkDir(assetsFS, "assets", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := assetsFS.ReadFile(p)
		if err != nil {
			return err
		}
		dst := filepath.Join(b.out, filepath.FromSlash(p))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		return os.WriteFile(dst, data, 0o644)
	})
	if err != nil {
		return err
	}
	return b.writeChromaCSS()
}

// The code colors: one chroma style for the dark theme, one for the light.
func (b *builder) writeChromaCSS() error {
	var buf bytes.Buffer
	f := chromahtml.New(chromahtml.WithClasses(true))
	buf.WriteString("@media (prefers-color-scheme: dark) {\n")
	if err := f.WriteCSS(&buf, codeStyle("github-dark")); err != nil {
		return err
	}
	buf.WriteString("}\n@media (prefers-color-scheme: light) {\n")
	if err := f.WriteCSS(&buf, codeStyle("github")); err != nil {
		return err
	}
	buf.WriteString("}\n")
	return os.WriteFile(filepath.Join(b.out, "assets", "code.css"), buf.Bytes(), 0o644)
}

// A chroma style without its own background: code blocks take the site's.
func codeStyle(name string) *chroma.Style {
	s := styles.Get(name)
	bld := s.Builder()
	bld.Add(chroma.Background, "bg:")
	st, err := bld.Build()
	if err != nil {
		return s
	}
	return st
}

var versionRef = regexp.MustCompile(`\{\{version\}\}|\{\{versionNo\}\}`)

func (b *builder) render(p *page) (*rendered, []searchEntry, error) {
	src, err := os.ReadFile(filepath.Join(b.root, filepath.FromSlash(p.Src)))
	if err != nil {
		return nil, nil, err
	}
	src = versionRef.ReplaceAllFunc(src, func(m []byte) []byte {
		if string(m) == "{{versionNo}}" {
			return []byte(strings.TrimPrefix(b.version, "v"))
		}
		return []byte(b.version)
	})
	ctx := parser.NewContext(parser.WithIDs(&githubIDs{seen: map[string]int{}}))
	doc := b.md.Parser().Parse(text.NewReader(src), parser.WithContext(ctx))

	// The first heading is the page's title, shown by the layout.
	if h, ok := doc.FirstChild().(*ast.Heading); ok && h.Level == 1 {
		doc.RemoveChild(doc, h)
	}

	var toc []tocEntry
	err = ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch n := n.(type) {
		case *ast.Link:
			n.Destination = []byte(b.link(p, string(n.Destination)))
		case *ast.Image:
			n.Destination = []byte(b.link(p, string(n.Destination)))
		case *ast.Heading:
			if n.Level == 2 || n.Level == 3 {
				id, _ := n.AttributeString("id")
				toc = append(toc, tocEntry{ID: string(id.([]byte)), Text: plain(n, src), Level: n.Level})
			}
		}
		return ast.WalkContinue, nil
	})
	if err != nil {
		return nil, nil, err
	}

	var body bytes.Buffer
	if err := b.md.Renderer().Render(&body, src, doc); err != nil {
		return nil, nil, err
	}
	html := wrapTables(body.String())
	return &rendered{
		page:    p,
		Body:    template.HTML(html),
		TOC:     toc,
		EditURL: repo + "/blob/main/" + p.Src,
	}, b.searchEntries(p, doc, src), nil
}

// Tables scroll on their own on narrow screens.
func wrapTables(s string) string {
	s = strings.ReplaceAll(s, "<table>", `<div class="table"><table>`)
	return strings.ReplaceAll(s, "</table>", "</table></div>")
}

// link rewrites a link in a page's markdown: to another page of the site
// when it names one's source, to the file on GitHub when it names another
// file of the repo, and as it is otherwise (web links, #anchors).
func (b *builder) link(p *page, dest string) string {
	if dest == "" || strings.HasPrefix(dest, "#") || strings.Contains(dest, "://") || strings.HasPrefix(dest, "mailto:") {
		return dest
	}
	file, frag, _ := strings.Cut(dest, "#")
	if frag != "" {
		frag = "#" + frag
	}
	target := path.Clean(path.Join(path.Dir(p.Src), file))
	if strings.HasPrefix(target, "../") {
		return dest
	}
	if t, ok := b.bySrc[target]; ok {
		return b.base + "docs/" + t.Slug + "/" + frag
	}
	if slug, ok := aliases[target]; ok {
		return b.base + "docs/" + slug + "/"
	}
	return repo + "/blob/main/" + target + frag
}

// searchEntries splits a page into its sections (the text up to each
// level-2 or level-3 heading) for the search box.
func (b *builder) searchEntries(p *page, doc ast.Node, src []byte) []searchEntry {
	var out []searchEntry
	cur := searchEntry{Page: p.Title, Heading: "", URL: b.base + "docs/" + p.Slug + "/"}
	var sb strings.Builder
	flush := func() {
		cur.Text = truncate(strings.Join(strings.Fields(sb.String()), " "), 600)
		if cur.Text != "" || cur.Heading != "" {
			out = append(out, cur)
		}
		sb.Reset()
	}
	for n := doc.FirstChild(); n != nil; n = n.NextSibling() {
		if h, ok := n.(*ast.Heading); ok && h.Level <= 3 {
			flush()
			id, _ := h.AttributeString("id")
			cur = searchEntry{Page: p.Title, Heading: plain(h, src), URL: b.base + "docs/" + p.Slug + "/#" + string(id.([]byte))}
			continue
		}
		sb.WriteString(plain(n, src))
		sb.WriteString(" ")
	}
	flush()
	return out
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// plain is a node's text without markup.
func plain(n ast.Node, src []byte) string {
	var sb strings.Builder
	_ = ast.Walk(n, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch n := n.(type) {
		case *ast.Text:
			sb.Write(n.Segment.Value(src))
			if n.SoftLineBreak() || n.HardLineBreak() {
				sb.WriteByte(' ')
			}
		case *ast.String:
			sb.Write(n.Value)
		case *ast.FencedCodeBlock, *ast.CodeBlock:
			lines := n.Lines()
			for i := 0; i < lines.Len(); i++ {
				seg := lines.At(i)
				sb.Write(seg.Value(src))
			}
			return ast.WalkSkipChildren, nil
		case *extast.TableCell:
			sb.WriteByte(' ')
		}
		return ast.WalkContinue, nil
	})
	return sb.String()
}

// githubIDs makes heading IDs the way GitHub does, so the anchors the docs
// link to (deploy.md#kubernetes-the-helm-chart) work on the site too.
type githubIDs struct{ seen map[string]int }

func (g *githubIDs) Generate(value []byte, _ ast.NodeKind) []byte {
	var sb strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(string(value))) {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_':
			sb.WriteRune(r)
		case r == ' ':
			sb.WriteByte('-')
		}
	}
	id := sb.String()
	if id == "" {
		id = "section"
	}
	n := g.seen[id]
	g.seen[id] = n + 1
	if n > 0 {
		id = fmt.Sprintf("%s-%d", id, n)
	}
	return []byte(id)
}

func (g *githubIDs) Put(value []byte) { g.seen[string(value)]++ }

// highlight colors a piece of code for a template, as the docs' code blocks are.
func highlight(lang, code string) (template.HTML, error) {
	lexer := lexers.Get(lang)
	if lexer == nil {
		lexer = lexers.Fallback
	}
	it, err := chroma.Coalesce(lexer).Tokenise(nil, code)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := chromahtml.New(chromahtml.WithClasses(true)).Format(&buf, styles.Fallback, it); err != nil {
		return "", err
	}
	return template.HTML(buf.String()), nil
}
