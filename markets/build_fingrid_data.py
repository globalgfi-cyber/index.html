"""Fingrid open data (CC BY 4.0) for the GFI Energy Market Data page.

Datasets (all produced by Fingrid, licence "Creative Commons Attribution 4.0"):
  424  Total installed battery energy storage system capacity, MW (hourly)
  398  Battery energy storage systems discharging power, MW (3 min)
  399  Battery energy storage systems charging power, MW (3 min)
  319  Imbalance price, EUR/MWh (15 min)

Needs the API key in the environment variable FINGRID_API_KEY (a GitHub Actions secret).
Without a key the script does nothing and the page keeps showing its "coming soon" note.
Also writes data/markets/fingrid_power.json: electricity production by source and consumption
(datasets 188, 191, 181, 201, 202, 205, 192, 193), hourly averages for the last seven days.

Writes data/markets/fingrid.json with daily aggregates (Finnish local dates) and hourly
averages for the last 48 hours. Runs hourly: when a previous file exists it refetches only
the last three days and merges them in.
API limits: one request every two seconds, 10 000 requests a day.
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
from collections import defaultdict
from zoneinfo import ZoneInfo

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "markets" / "fingrid.json"
API = "https://data.fingrid.fi/api/datasets/{id}/data"
HEL = ZoneInfo("Europe/Helsinki")
PAGE_SIZE = 20000
DAYS = 400

DATASETS = {
    424: {"key": "capacity", "name": "Total installed battery energy storage system capacity", "unit": "MW", "since": "2026-03-11"},
    398: {"key": "discharge", "name": "Battery energy storage systems discharging power", "unit": "MW", "since": "2025-07-31"},
    399: {"key": "charge", "name": "Battery energy storage systems charging power", "unit": "MW", "since": "2025-08-07"},
    319: {"key": "imbalance", "name": "Imbalance price", "unit": "EUR/MWh", "since": "2021-09-23"},
}

# Electricity production by source in Finland, real-time data (3 min, MW). Written to fingrid_power.json as
# hourly averages for the last seven days. Fingrid publishes no real-time solar measurement, so solar is part
# of "other", the remainder of total production.
POWER = {
    188: ("nuclear", "Nuclear power production - real-time data"),
    191: ("hydro", "Hydro power production - real-time data"),
    181: ("wind", "Wind power production - real-time data"),
    201: ("chp_dh", "Cogeneration of district heating - real-time data"),
    202: ("chp_ind", "Industrial cogeneration - real-time data"),
    205: ("reserve", "Electricity production, reserve power plants and small-scale production - real-time data"),
    192: ("production", "Electricity production in Finland - real-time data"),
    193: ("consumption", "Electricity consumption in Finland - real-time data"),
}
POWER_OUT = ROOT / "data" / "markets" / "fingrid_power.json"
POWER_DAYS = 7

_last_call = 0.0


def call(url: str, key: str) -> dict | list:
    global _last_call
    wait = 2.1 - (time.monotonic() - _last_call)
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={"x-api-key": key, "Accept": "application/json",
                                               "User-Agent": "GFI Energy Market Data (open-data pipeline)"})
    for attempt in range(4):
        try:
            _last_call = time.monotonic()
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < 3:  # throttled: back off and retry
                time.sleep(10 * (attempt + 1))
                continue
            raise


def fetch(ds: int, start: dt.datetime, end: dt.datetime, key: str) -> list[dict]:
    rows, page = [], 1
    while True:
        q = urllib.parse.urlencode({"startTime": start.strftime("%Y-%m-%dT%H:%M:%SZ"),
                                    "endTime": end.strftime("%Y-%m-%dT%H:%M:%SZ"),
                                    "format": "json", "page": page, "pageSize": PAGE_SIZE, "sortOrder": "asc"})
        body = call(API.format(id=ds) + "?" + q, key)
        data = body.get("data", []) if isinstance(body, dict) else body
        rows.extend(data)
        pag = body.get("pagination", {}) if isinstance(body, dict) else {}
        last = pag.get("lastPage") or 1
        if not data or page >= last or page > 200:
            return rows
        page += 1


def parse_t(s: str) -> dt.datetime:
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))


def daily(rows: list[dict], kind: str) -> list[dict]:
    by_day = defaultdict(list)
    for r in rows:
        v = r.get("value")
        if v is None:
            continue
        t0, t1 = parse_t(r["startTime"]), parse_t(r["endTime"])
        by_day[t0.astimezone(HEL).date().isoformat()].append((t0, (t1 - t0).total_seconds() / 3600, float(v)))
    out = []
    for day in sorted(by_day):
        pts = by_day[day]
        vals = [p[2] for p in pts]
        if kind == "capacity":
            out.append({"d": day, "mw": round(max(pts)[2], 1)})
        elif kind in ("discharge", "charge"):
            out.append({"d": day, "mwh": round(sum(h * v for _, h, v in pts), 1), "max_mw": round(max(vals), 1),
                        "hours": round(sum(h for _, h, _ in pts), 2)})
        else:
            out.append({"d": day, "avg": round(sum(vals) / len(vals), 2), "min": round(min(vals), 2),
                        "max": round(max(vals), 2), "n": len(vals)})
    return out


def hourly(rows: list[dict], since: dt.datetime) -> list[list]:
    """Hourly averages (UTC hour start, value) for the most recent hours."""
    acc = defaultdict(list)
    for r in rows:
        v = r.get("value")
        if v is None:
            continue
        t0 = parse_t(r["startTime"])
        if t0 >= since:
            acc[t0.replace(minute=0, second=0, microsecond=0)].append(float(v))
    return [[h.strftime("%Y-%m-%dT%H:%MZ"), round(sum(v) / len(v), 2)] for h, v in sorted(acc.items())]


def main():
    key = os.environ.get("FINGRID_API_KEY", "").strip()
    if not key:
        print("FINGRID_API_KEY not set: skipping Fingrid data.")
        return
    now = dt.datetime.now(dt.timezone.utc).replace(second=0, microsecond=0)
    result = {"generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "series": {}, "datasets": {},
              "source": {"name": "Fingrid Oyj, Fingrid Open Data", "url": "https://data.fingrid.fi/en/",
                         "licence": "Creative Commons Attribution 4.0 International (CC BY 4.0)",
                         "licence_url": "https://creativecommons.org/licenses/by/4.0/",
                         "acknowledgement": "Source: Fingrid Oyj, Fingrid Open Data, CC BY 4.0",
                         "changes": "Aggregated to daily values (Finnish local time) by GFI."}}
    try:
        previous = json.loads(OUT.read_text())
    except Exception:
        previous = {}
    failed = []
    recent_cut = now - dt.timedelta(hours=48)
    result["recent"] = {}
    for ds, meta in DATASETS.items():
        k = meta["key"]
        since = dt.datetime.fromisoformat(meta["since"]).replace(tzinfo=dt.timezone.utc)
        start = max(since, now - dt.timedelta(days=DAYS))
        prev = previous.get("series", {}).get(k) or []
        # Incremental: with enough history already stored, refetch only the last three days.
        if len(prev) >= 30:
            first_day = dt.date.fromisoformat(prev[-1]["d"]) - dt.timedelta(days=2)
            start = max(start, dt.datetime.combine(first_day, dt.time(), HEL).astimezone(dt.timezone.utc))
        if k != "capacity":
            start = min(start, recent_cut)
        try:
            rows = fetch(ds, start, now, key)
            fresh = daily(rows, k)
            if not fresh:
                raise RuntimeError("no rows")
            keep = [d for d in prev if d["d"] < fresh[0]["d"]] if len(prev) >= 30 else []
            cutoff = (now - dt.timedelta(days=DAYS)).astimezone(HEL).date().isoformat()
            result["series"][k] = [d for d in keep + fresh if d["d"] >= cutoff]
            if k != "capacity":
                result["recent"][k] = hourly(rows, recent_cut)
            print(f"Fingrid {ds} {k}: {len(rows)} rows fetched from {start:%Y-%m-%d %H:%M}, "
                  f"{len(result['series'][k])} days, last {result['series'][k][-1]}")
        except Exception as e:
            failed.append(ds)
            print(f"Fingrid {ds} failed: {e}", file=sys.stderr)
            if prev:
                result["series"][k] = prev
            if k in previous.get("recent", {}):
                result["recent"][k] = previous["recent"][k]
        result["datasets"][k] = {"id": ds, "name": meta["name"], "unit": meta["unit"],
                                 "url": f"https://data.fingrid.fi/en/datasets/{ds}"}
    if not result["series"]:
        print("No Fingrid data fetched; keeping previous file.", file=sys.stderr)
        return
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, separators=(",", ":")))


def power(key: str) -> None:
    now = dt.datetime.now(dt.timezone.utc).replace(second=0, microsecond=0)
    start = (now - dt.timedelta(days=POWER_DAYS)).replace(minute=0)
    try:
        previous = json.loads(POWER_OUT.read_text())
    except Exception:
        previous = {}
    out = {"generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "unit": "MW", "hourly": {}, "latest": {}, "datasets": {},
           "source": {"name": "Fingrid Oyj, Fingrid Open Data", "url": "https://data.fingrid.fi/en/",
                      "licence": "Creative Commons Attribution 4.0 International (CC BY 4.0)",
                      "licence_url": "https://creativecommons.org/licenses/by/4.0/",
                      "acknowledgement": "Source: Fingrid Oyj, Fingrid Open Data, CC BY 4.0",
                      "changes": "Averaged to hourly values by GFI; 'other' (including solar) calculated by GFI as total "
                                 "production minus the listed sources."}}
    for ds, (k, name) in POWER.items():
        out["datasets"][k] = {"id": ds, "name": name, "url": f"https://data.fingrid.fi/en/datasets/{ds}"}
        try:
            rows = fetch(ds, start, now, key)
            pts = hourly(rows, start)
            if len(pts) < 24:
                raise RuntimeError(f"only {len(pts)} hours")
            out["hourly"][k] = pts
            last = max((r for r in rows if r.get("value") is not None), key=lambda r: r["startTime"])
            out["latest"][k] = [last["startTime"], round(float(last["value"]), 1)]
            print(f"Fingrid {ds} {k}: {len(rows)} rows, {len(pts)} hours, latest {out['latest'][k]}")
        except Exception as e:
            print(f"Fingrid {ds} failed: {e}", file=sys.stderr)
            if k in previous.get("hourly", {}):
                out["hourly"][k] = previous["hourly"][k]
                out["latest"][k] = previous.get("latest", {}).get(k)
    if not out["hourly"]:
        print("No Fingrid production data fetched; keeping previous file.", file=sys.stderr)
        return
    POWER_OUT.write_text(json.dumps(out, separators=(",", ":")))


if __name__ == "__main__":
    main()
    key = os.environ.get("FINGRID_API_KEY", "").strip()
    if key:
        try:
            power(key)
        except Exception as e:
            print("Fingrid production data failed:", e, file=sys.stderr)
