"""Fetch the latest Substack posts and write them into index.html.

Replaces everything between <!-- ARTICLES:START --> and <!-- ARTICLES:END -->.
Uses only the Python standard library.
"""
import html
import pathlib
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime

FEED = "https://globalgfi.substack.com/feed"
COUNT = 3
ROOT = pathlib.Path(__file__).resolve().parent.parent
PAGE = ROOT / "index.html"


def fetch_items():
    req = urllib.request.Request(FEED, headers={"User-Agent": "Mozilla/5.0 (site-builder)"})
    with urllib.request.urlopen(req, timeout=30) as r:
        root = ET.fromstring(r.read())
    items = []
    for it in root.iter("item"):
        enc = it.find("enclosure")
        date = parsedate_to_datetime(it.findtext("pubDate"))
        items.append({
            "title": it.findtext("title", "").strip(),
            "link": it.findtext("link", "").strip(),
            "desc": (it.findtext("description") or "").strip(),
            "image": enc.get("url") if enc is not None else "",
            "date": date,
        })
    items.sort(key=lambda i: i["date"], reverse=True)
    return items[:COUNT]


def card(i):
    e = lambda s: html.escape(s, quote=True)
    img = f'<img src="{e(i["image"])}" alt="" loading="lazy">' if i["image"] else ""
    desc = f'<p>{e(i["desc"])}</p>' if i["desc"] else ""
    return (
        f'        <a class="post" href="{e(i["link"])}" target="_blank" rel="noopener">\n'
        f'          <div class="thumb">{img}</div>\n'
        f'          <time datetime="{i["date"]:%Y-%m-%d}">{i["date"]:%B %-d, %Y}</time>\n'
        f'          <h3>{e(i["title"])}</h3>\n'
        f'          {desc}\n'
        f'        </a>'
    )


def main():
    items = fetch_items()
    if not items:
        sys.exit("No items in feed; leaving page unchanged.")
    page = PAGE.read_text(encoding="utf-8")
    block = "<!-- ARTICLES:START -->\n" + "\n".join(card(i) for i in items) + "\n        <!-- ARTICLES:END -->"
    new, n = re.subn(r"<!-- ARTICLES:START -->.*?<!-- ARTICLES:END -->", lambda _: block, page, flags=re.S)
    if n != 1:
        sys.exit("Markers not found in index.html")
    PAGE.write_text(new, encoding="utf-8")
    print(f"Wrote {len(items)} articles.")


if __name__ == "__main__":
    main()
