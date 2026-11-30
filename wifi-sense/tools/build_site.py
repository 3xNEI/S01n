# ruff: noqa: E501  (the HTML page template has long lines)
"""Build the static WiFi Sense website: the replay visualizer plus the documentation.

    pip install "markdown>=3.5"
    python tools/build_site.py [OUT_DIR]        # default: site/

The documentation pages are rendered from the same Markdown files that live in
the repository (README.md, firmware/README.md, docs/autostart.md), so the site
never drifts from the code. Links between those files become site links,
images are copied, and links to source files point at GitHub.

Netlify runs this as the build command (see netlify.toml).
"""

from __future__ import annotations

import html
import os
import re
import shutil
import sys
from pathlib import Path

import markdown

ROOT = Path(__file__).resolve().parent.parent  # wifi-sense/
REPO_URL = "https://github.com/3xNEI/S01n"
GIT_REF = os.environ.get("WIFISENSE_GIT_REF", "claude/wifi-sensing-esp32-occupancy-gvkta7")
HOSTED_DOCS = "https://wifi-sense.netlify.app/docs/"

# (source Markdown, site path, navigation label)
PAGES = [
    ("README.md", "/docs/", "Guide"),
    ("firmware/README.md", "/docs/firmware/", "Firmware"),
    ("docs/autostart.md", "/docs/autostart/", "Run at boot"),
]
SITE_LINKS = {"docs/visualizer": "/"}


def site_path_for(target: Path) -> str | None:
    rel = target.relative_to(ROOT).as_posix().rstrip("/")
    for src, path, _ in PAGES:
        if rel == src:
            return path
    return SITE_LINKS.get(rel)


def rewrite_links(body: str, source: Path, out: Path) -> str:
    def fix(match: re.Match) -> str:
        attr, url = match.group(1), html.unescape(match.group(2))
        if re.match(r"^[a-z]+:|^#|^/", url):
            return match.group(0)
        path_part, _, anchor = url.partition("#")
        target = (source.parent / path_part).resolve()
        try:
            target.relative_to(ROOT)
        except ValueError:
            return match.group(0)
        mapped = site_path_for(target)
        if mapped is None and attr == "src" and target.is_file():
            dest = out / "docs" / "img" / target.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(target, dest)
            mapped = f"/docs/img/{target.name}"
        if mapped is None:
            kind = "tree" if target.is_dir() else "blob"
            mapped = f"{REPO_URL}/{kind}/{GIT_REF}/wifi-sense/{target.relative_to(ROOT).as_posix()}"
        if anchor:
            mapped += "#" + anchor
        extra = ' target="_blank" rel="noopener"' if mapped.startswith("http") and attr == "href" else ""
        return f'{attr}="{html.escape(mapped, quote=True)}"{extra}'

    return re.sub(r'(href|src)="([^"]+)"', fix, body)


DOC_TEMPLATE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{title} · WiFi Sense docs</title>
<meta name="description" content="WiFi Sense documentation: detect people at home with a mesh of ESP32 boards and Wi-Fi channel state information.">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0' fill='none' stroke='%2300463c' stroke-width='2.2' stroke-linecap='round'/%3E%3Ccircle cx='12' cy='19.5' r='1.6' fill='%2300463c'/%3E%3C/svg%3E">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@700&family=Inter:wght@400;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/docs/docs.css">
</head>
<body>
<header class="top">
  <div class="wrap bar">
    <a class="brand" href="/docs/">WiFi Sense <span>docs</span></a>
    <nav aria-label="Documentation">{nav}</nav>
    <a class="replay" href="/">Open the replay</a>
  </div>
</header>
<div class="wrap page">
  <aside class="toc">
    <details open><summary>On this page</summary><ol>{toc}</ol></details>
  </aside>
  <main class="doc">
{body}
    <footer class="foot">
      <a href="{repo}" target="_blank" rel="noopener">Source on GitHub</a>
      <span>Rendered from <a href="{source_url}" target="_blank" rel="noopener">{source}</a></span>
    </footer>
  </main>
</div>
</body>
</html>
"""


def build_docs(out: Path) -> None:
    for src, path, _label in PAGES:
        source = ROOT / src
        md = markdown.Markdown(
            extensions=["tables", "fenced_code", "toc", "sane_lists"],
            extension_configs={"toc": {"permalink": "#", "permalink_title": "Link to this section"}},
        )
        body = md.convert(source.read_text(encoding="utf-8"))
        body = rewrite_links(body, source, out)
        body = body.replace("<table>", '<div class="scroll"><table>').replace("</table>", "</table></div>")
        body = re.sub(r"<pre>", '<pre class="scroll">', body)
        h2s = [c for t in md.toc_tokens for c in t["children"]] or md.toc_tokens
        toc = "".join(f'<li><a href="#{h["id"]}">{h["name"]}</a></li>' for h in h2s)
        nav = "".join(
            f'<a href="{p}"{" aria-current=page" if p == path else ""}>{html.escape(label)}</a>'
            for _, p, label in PAGES
        )
        page = DOC_TEMPLATE.format(
            title=html.escape(_label),
            nav=nav,
            toc=toc,
            body=body,
            repo=f"{REPO_URL}/tree/{GIT_REF}/wifi-sense",
            source=html.escape(src),
            source_url=f"{REPO_URL}/blob/{GIT_REF}/wifi-sense/{src}",
        )
        dest = out / path.strip("/") / "index.html"
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(page, encoding="utf-8")
    shutil.copyfile(ROOT / "docs" / "site" / "docs.css", out / "docs" / "docs.css")


def build_visualizer(out: Path) -> None:
    """The visualizer source is a page body (as published to Claude); give it a full document."""
    vis = ROOT / "docs" / "visualizer"
    source = (vis / "index.html").read_text(encoding="utf-8").replace(HOSTED_DOCS, "/docs/")
    head, sep, body = source.partition("\n<header")
    page = (
        '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
        '<meta name="description" content="Watch a simulated house through the WiFi Sense engine: where people '
        'really were against what a mesh of ESP32 boards detected, second by second.">\n'
        f"{head}\n</head>\n<body>{sep}{body}</body>\n</html>\n"
    )
    (out / "index.html").write_text(page, encoding="utf-8")
    shutil.copyfile(vis / "replay.json", out / "replay.json")


def main(out_dir: str) -> None:
    out = Path(out_dir).resolve()
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    build_visualizer(out)
    build_docs(out)
    files = sorted(p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file())
    print(f"built {len(files)} files in {out}:")
    for f in files:
        print("  " + f)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else str(ROOT / "site"))
