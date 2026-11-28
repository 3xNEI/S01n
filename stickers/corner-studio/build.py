#!/usr/bin/env python3
"""Bundle Corner Studio into single-file pages.

    python3 build.py

Inlines generator.js into app.src.html and writes:
  app.html    the page body as published (the host adds <html>/<head>)
  index.html  a complete standalone page: open it in any browser
"""
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main():
    gen = (HERE / "generator.js").read_text()
    gen = re.sub(r"^export ", "", gen, flags=re.M)
    src = (HERE / "app.src.html").read_text()
    assert "/*__GENERATOR__*/" in src
    app = src.replace("/*__GENERATOR__*/", gen)
    (HERE / "app.html").write_text(app)

    head, _, rest = app.partition("<style>")
    style, _, body = rest.partition("</style>")
    page = ('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
            '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
            + head + "<style>\n:root { padding-block: env(safe-area-inset-top, 0px) env(safe-area-inset-bottom, 0px); }\n"
            + style + "</style>\n</head>\n<body>\n" + body.strip() + "\n</body>\n</html>\n")
    (HERE / "index.html").write_text(page)
    for f in ("app.html", "index.html"):
        print("%-10s %6.1f KB" % (f, (HERE / f).stat().st_size / 1024))


if __name__ == "__main__":
    main()
