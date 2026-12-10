"""Cross-border physical electricity flows from the ENTSO-E Transparency Platform.

Uses only data item 18 "Physical flows" (Transparency Regulation article 12.1.g), which is on ENTSO-E's
"List of data available for free re-use" and licensed under CC BY 4.0. Borders with Great Britain are left
out, because data from the IFA and Nemo Link interconnectors is excluded from that list.

Needs the API token in the environment variable ENTSOE_API_TOKEN (a GitHub Actions secret). Without a token
the script does nothing and the page keeps its "coming soon" note.

Writes data/markets/entsoe_flows.json: daily imports and exports in MWh per border for Finland, Germany,
France, Italy, Spain and Poland. Each run refetches the last 35 days and keeps up to 400 days of history.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import defaultdict
from zoneinfo import ZoneInfo

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "markets" / "entsoe_flows.json"
API = "https://web-api.tp.entsoe.eu/api"
CET = ZoneInfo("Europe/Brussels")
FETCH_DAYS = 35
KEEP_DAYS = 400

# EIC codes of countries and bidding zones
EIC = {
    "AT": "10YAT-APG------L", "BE": "10YBE----------2", "CH": "10YCH-SWISSGRIDZ", "CZ": "10YCZ-CEPS-----N",
    "DE_LU": "10Y1001A1001A82H", "DK_1": "10YDK-1--------W", "DK_2": "10YDK-2--------M", "EE": "10Y1001A1001A39I",
    "ES": "10YES-REE------0", "FI": "10YFI-1--------U", "FR": "10YFR-RTE------C", "GR": "10YGR-HTSO-----Y",
    "IT": "10YIT-GRTN-----B", "LT": "10YLT-1001A0008Q", "ME": "10YCS-CG-TSO---S", "MT": "10Y1001A1001A93C",
    "NL": "10YNL----------L", "NO_2": "10YNO-2--------T", "NO_4": "10YNO-4--------9", "PL": "10YPL-AREA-----S",
    "PT": "10YPT-REN------W", "SE_1": "10Y1001A1001A44P", "SE_3": "10Y1001A1001A46L", "SE_4": "10Y1001A1001A47J",
    "SI": "10YSI-ELES-----O", "SK": "10YSK-SEPS-----K",
}
NAMES = {
    "AT": "Austria", "BE": "Belgium", "CH": "Switzerland", "CZ": "Czechia", "DE_LU": "Germany", "DK_1": "Denmark (West)",
    "DK_2": "Denmark (East)", "EE": "Estonia", "ES": "Spain", "FI": "Finland", "FR": "France", "GR": "Greece",
    "IT": "Italy", "LT": "Lithuania", "ME": "Montenegro", "MT": "Malta", "NL": "Netherlands", "NO_2": "Norway (South)",
    "NO_4": "Norway (North)", "PL": "Poland", "PT": "Portugal", "SE_1": "Sweden (North, SE1)",
    "SE_3": "Sweden (Central, SE3)", "SE_4": "Sweden (South, SE4)", "SI": "Slovenia", "SK": "Slovakia",
}
# Country -> (its own area, neighbouring areas). Germany is the German-Luxembourg bidding zone.
COUNTRIES = {
    "FI": ("FI", ["SE_1", "SE_3", "NO_4", "EE"]),
    "DE": ("DE_LU", ["AT", "BE", "CH", "CZ", "DK_1", "DK_2", "FR", "NL", "NO_2", "PL", "SE_4"]),
    "FR": ("FR", ["BE", "CH", "DE_LU", "ES", "IT"]),
    "IT": ("IT", ["FR", "CH", "AT", "SI", "GR", "ME", "MT"]),
    "ES": ("ES", ["FR", "PT"]),
    "PL": ("PL", ["DE_LU", "CZ", "SK", "LT", "SE_4"]),
}
COUNTRY_NAMES = {"FI": "Finland", "DE": "Germany", "FR": "France", "IT": "Italy", "ES": "Spain", "PL": "Poland"}

_last = 0.0


def call(params: dict) -> bytes:
    """GET with a small gap between requests (ENTSO-E allows 400 requests a minute)."""
    global _last
    wait = 0.3 - (time.monotonic() - _last)
    if wait > 0:
        time.sleep(wait)
    url = API + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "GFI Energy Market Data (open-data pipeline)"})
    for attempt in range(4):
        try:
            _last = time.monotonic()
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            if e.code == 400 and b"No matching data" in body:
                return body  # an acknowledgement document: no data for the period
            if e.code in (429, 503) and attempt < 3:
                time.sleep(20 * (attempt + 1))
                continue
            raise RuntimeError(f"HTTP {e.code}: {body[:300]!r}") from None
        except urllib.error.URLError:
            if attempt < 3:
                time.sleep(10 * (attempt + 1))
                continue
            raise


def local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def child(node, name):
    for c in node:
        if local(c.tag) == name:
            return c
    return None


def parse_flows(xml: bytes) -> dict[str, float]:
    """Physical flow document -> MWh per Central European date."""
    root = ET.fromstring(xml)
    if local(root.tag).startswith("Acknowledgement"):
        return {}
    days = defaultdict(float)
    for ts in root.iter():
        if local(ts.tag) != "TimeSeries":
            continue
        for period in ts:
            if local(period.tag) != "Period":
                continue
            ti = child(period, "timeInterval")
            start = dt.datetime.strptime(child(ti, "start").text, "%Y-%m-%dT%H:%MZ").replace(tzinfo=dt.timezone.utc)
            end = dt.datetime.strptime(child(ti, "end").text, "%Y-%m-%dT%H:%MZ").replace(tzinfo=dt.timezone.utc)
            res = child(period, "resolution").text  # PT15M, PT30M or PT60M
            minutes = int(res[2:-1]) * (60 if res.endswith("H") else 1)
            n = int((end - start).total_seconds() // 60 // minutes)
            vals = {}
            for pt in period:
                if local(pt.tag) == "Point":
                    vals[int(child(pt, "position").text)] = float(child(pt, "quantity").text)
            last = None
            for pos in range(1, n + 1):  # curve type A03: a missing position repeats the previous value
                v = vals.get(pos, last)
                last = v
                if v is None:
                    continue
                t = start + dt.timedelta(minutes=minutes * (pos - 1))
                days[t.astimezone(CET).date().isoformat()] += v * minutes / 60
    return days


def fetch(out_area: str, in_area: str, start: dt.datetime, end: dt.datetime, token: str) -> dict[str, float]:
    """Flow from out_area into in_area."""
    xml = call({"securityToken": token, "documentType": "A11", "out_Domain": EIC[out_area], "in_Domain": EIC[in_area],
                "periodStart": start.strftime("%Y%m%d%H%M"), "periodEnd": end.strftime("%Y%m%d%H%M")})
    return parse_flows(xml)


def main():
    token = os.environ.get("ENTSOE_API_TOKEN", "").strip()
    if not token:
        print("ENTSOE_API_TOKEN not set: skipping ENTSO-E data.")
        return
    now = dt.datetime.now(dt.timezone.utc)
    today = now.astimezone(CET).date()
    start = dt.datetime.combine(today - dt.timedelta(days=FETCH_DAYS), dt.time(), CET).astimezone(dt.timezone.utc)
    end = dt.datetime.combine(today, dt.time(), CET).astimezone(dt.timezone.utc)  # complete days only
    try:
        previous = json.loads(OUT.read_text())
    except Exception:
        previous = {}
    cutoff = (today - dt.timedelta(days=KEEP_DAYS)).isoformat()
    result = {"generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "unit": "MWh", "countries": {}, "names": NAMES,
              "source": {"name": "ENTSO-E Transparency Platform, Cross-Border Physical Flows (12.1.G)",
                         "url": "https://transparency.entsoe.eu/",
                         "licence": "Creative Commons Attribution 4.0 International (CC BY 4.0), per ENTSO-E's list of data available for free re-use",
                         "licence_url": "https://creativecommons.org/licenses/by/4.0/",
                         "acknowledgement": "Source: ENTSO-E Transparency Platform",
                         "changes": "Summed to daily energy (MWh, Central European dates) per border, imports and exports, by GFI."}}
    ok = 0
    for c, (area, neighbours) in COUNTRIES.items():
        prev_b = previous.get("countries", {}).get(c, {}).get("borders", {})
        borders = {}
        for nb in neighbours:
            key = nb
            try:
                imp = fetch(nb, area, start, end, token)
                exp = fetch(area, nb, start, end, token)
                fresh = {d: [round(imp.get(d, 0.0), 1), round(exp.get(d, 0.0), 1)] for d in sorted(set(imp) | set(exp))}
                if not fresh:
                    raise RuntimeError("no data")
                old = {r[0]: r[1:] for r in prev_b.get(key, []) if r[0] >= cutoff and r[0] not in fresh}
                merged = {**old, **fresh}
                borders[key] = [[d, *merged[d]] for d in sorted(merged)]
                ok += 1
                print(f"{c} <-> {nb}: {len(fresh)} days, last {borders[key][-1]}")
            except Exception as e:
                print(f"{c} <-> {nb} failed: {e}", file=sys.stderr)
                if key in prev_b:
                    borders[key] = prev_b[key]
        if borders:
            result["countries"][c] = {"name": COUNTRY_NAMES[c], "area": area, "borders": borders}
    if not ok:
        print("No ENTSO-E data fetched; keeping previous file.", file=sys.stderr)
        return
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
