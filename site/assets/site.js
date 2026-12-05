// moksha's website: copy buttons, heading anchors, the install tabs, the
// docs' menu and "On this page", and search over search.json.
(() => {
  const base = document.currentScript.dataset.base;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  document.addEventListener("DOMContentLoaded", () => {
    copyButtons();
    anchors();
    installTabs();
    sidebar();
    tocSpy();
    search();
  });

  function copyButtons() {
    for (const pre of $$("pre")) {
      const wrap = document.createElement("div");
      wrap.className = "code-wrap";
      pre.replaceWith(wrap);
      wrap.append(pre);
      const btn = document.createElement("button");
      btn.className = "copy";
      btn.type = "button";
      btn.textContent = "Copy";
      btn.addEventListener("click", async () => {
        // The shell prompts ($) aren't part of the commands.
        const clone = pre.cloneNode(true);
        $$(".p", clone).forEach((p) => p.remove());
        let text = clone.textContent.trimEnd();
        if (pre.classList.contains("shell")) text = text.replace(/^ /gm, "");
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = "Copied";
          btn.classList.add("done");
          setTimeout(() => { btn.textContent = "Copy"; btn.classList.remove("done"); }, 1400);
        } catch { btn.textContent = "Can't copy"; }
      });
      wrap.append(btn);
    }
  }

  function anchors() {
    for (const h of $$(".prose :is(h2, h3, h4)[id]")) {
      const a = document.createElement("a");
      a.className = "anchor";
      a.href = "#" + h.id;
      a.textContent = "#";
      a.setAttribute("aria-label", "Link to this section");
      h.prepend(a);
    }
  }

  function installTabs() {
    const box = $("[data-tabs]");
    if (!box) return;
    const tabs = $$("[data-tab]", box);
    const arch = $("[data-arch]", box);
    const pick = (t) => {
      tabs.forEach((b) => b.setAttribute("aria-selected", String(b === t)));
      arch.textContent = t.dataset.tab;
    };
    tabs.forEach((t) => t.addEventListener("click", () => pick(t)));
    // Start on the visitor's machine when the browser says what it is.
    const ua = navigator.userAgent;
    const guess = /Linux/.test(ua) && !/Android/.test(ua) ? (/aarch64|arm/i.test(ua) ? "linux_arm64" : "linux_amd64") : null;
    const t = guess && tabs.find((b) => b.dataset.tab === guess);
    if (t) pick(t);
  }

  function sidebar() {
    const side = $(".sidebar");
    const btn = $(".sidebar-toggle");
    if (!side || !btn) return;
    btn.addEventListener("click", () => {
      const open = side.classList.toggle("open");
      btn.setAttribute("aria-expanded", String(open));
    });
    $(".sidebar-nav a.active")?.scrollIntoView({ block: "center" });
    window.scrollTo(0, 0);
    if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  }

  function tocSpy() {
    const links = $$(".toc a");
    if (!links.length) return;
    const byId = new Map(links.map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
    const heads = [...byId.keys()].map((id) => document.getElementById(id)).filter(Boolean);
    const update = () => {
      let cur = heads[0];
      for (const h of heads) if (h.getBoundingClientRect().top < 120) cur = h;
      links.forEach((a) => a.classList.remove("active"));
      if (cur) byId.get(cur.id)?.classList.add("active");
    };
    document.addEventListener("scroll", update, { passive: true });
    update();
  }

  function search() {
    const overlay = $(".search");
    const input = $(".search input");
    const list = $(".search-results");
    let index = null;
    let sel = 0;

    const open = async () => {
      overlay.hidden = false;
      input.focus();
      input.select();
      if (!index) {
        try { index = await (await fetch(base + "search.json")).json(); } catch { index = []; }
        render();
      }
    };
    const close = () => { overlay.hidden = true; };

    $(".search-open").addEventListener("click", open);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    document.addEventListener("keydown", (e) => {
      const typing = /INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? "");
      if ((e.key === "/" && !typing) || (e.key === "k" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); open(); }
      else if (e.key === "Escape" && !overlay.hidden) close();
    });
    input.addEventListener("input", () => { sel = 0; render(); });
    input.addEventListener("keydown", (e) => {
      const items = $$("a", list);
      if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(sel + 1, items.length - 1); mark(items); }
      else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(sel - 1, 0); mark(items); }
      else if (e.key === "Enter" && items[sel]) { e.preventDefault(); items[sel].click(); close(); }
    });
    list.addEventListener("click", (e) => { if (e.target.closest("a")) close(); });

    const mark = (items) => items.forEach((a, i) => {
      a.classList.toggle("sel", i === sel);
      if (i === sel) a.scrollIntoView({ block: "nearest" });
    });

    const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const hi = (s, terms) => {
      let out = esc(s);
      for (const t of terms) out = out.replace(new RegExp("(" + t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "gi"), "<mark>$1</mark>");
      return out;
    };

    function render() {
      const q = input.value.trim().toLowerCase();
      if (!index || !q) { list.innerHTML = ""; return; }
      const terms = q.split(/\s+/);
      const hits = [];
      for (const e of index) {
        const h = (e.h || e.p).toLowerCase(), t = e.t.toLowerCase(), p = e.p.toLowerCase();
        let score = 0, ok = true;
        for (const term of terms) {
          const s = (h.includes(term) ? 10 : 0) + (p.includes(term) ? 3 : 0) + (t.includes(term) ? 1 : 0);
          if (!s) { ok = false; break; }
          score += s;
        }
        if (ok) hits.push({ e, score });
      }
      hits.sort((a, b) => b.score - a.score);
      if (!hits.length) { list.innerHTML = `<li class="none">Nothing found for “${esc(q)}”.</li>`; return; }
      list.innerHTML = hits.slice(0, 12).map(({ e }) => {
        const t = e.t.toLowerCase();
        const at = Math.max(0, t.indexOf(terms[0]) - 40);
        const snip = (at > 0 ? "…" : "") + e.t.slice(at, at + 160);
        return `<li><a href="${e.u}"><span class="where">${esc(e.p)}</span><span class="what">${hi(e.h || e.p, terms)}</span><span class="snip">${hi(snip, terms)}</span></a></li>`;
      }).join("");
      mark($$("a", list));
    }
  }
})();
