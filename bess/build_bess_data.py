"""Build the open BESS dataset for the GFI BESS Market Monitor.

Pipeline (matches the planned architecture):
  1. External sources  - EIA-860M (USA, public domain), REPD (UK, Open Government Licence v3.0)
  2. Ingestion         - find the newest published file, download it
  3. Processing        - keep battery storage only, normalise units/status, merge generators
                         into projects, drop superseded and duplicate records, validate
  4. Central dataset   - data/bess/projects.json and data/bess/summary.json
  5. The page (bess.html) reads those files.

Run:  python scripts/bess/build_bess_data.py
Needs: openpyxl (pip install openpyxl)
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import json
import math
import pathlib
import re
import sys
import urllib.request
from collections import defaultdict

import openpyxl

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "bess"
UA = {"User-Agent": "Mozilla/5.0 (GFI BESS Market Monitor; open-data pipeline)"}
THIS_YEAR = dt.date.today().year

EIA_PAGE = "https://www.eia.gov/electricity/data/eia860m/"
REPD_PAGE = "https://www.gov.uk/government/publications/renewable-energy-planning-database-monthly-extract"

SOURCES = {
    "US": {
        "name": "U.S. Energy Information Administration (EIA), Form EIA-860M",
        "url": EIA_PAGE,
        "licence": "Public domain (U.S. Government work)",
        "licence_url": "https://www.eia.gov/about/copyrights_reuse.php",
    },
    "GB": {
        "name": "UK Department for Energy Security and Net Zero, Renewable Energy Planning Database (REPD)",
        "url": REPD_PAGE,
        "licence": "Open Government Licence v3.0",
        "licence_url": "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
        "attribution": "Contains public sector information licensed under the Open Government Licence v3.0.",
    },
}


# ---------- helpers ----------------------------------------------------------

def get(url: str, timeout: int = 180) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def num(v) -> float | None:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "")
    if s in ("", ".", "-"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def r1(x):
    return None if x is None else round(x, 1)


# ---------- 1-2. ingestion ---------------------------------------------------

def fetch_eia() -> tuple[openpyxl.Workbook, str]:
    """Try the monthly EIA-860M files newest first; the newest link is sometimes not live yet."""
    page = get(EIA_PAGE).decode("utf-8", "replace")
    links = re.findall(r'href="([^"]*_generator\d{4}\.xlsx)"', page)
    seen = []
    for link in links:
        url = link if link.startswith("http") else "https://www.eia.gov" + link
        if url in seen:
            continue
        seen.append(url)
        data = get(url)
        if data[:2] == b"PK":  # a real xlsx (zip), not an HTML placeholder
            wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
            return wb, url
    raise RuntimeError("No downloadable EIA-860M workbook found")


def fetch_repd() -> tuple[list[dict], str]:
    page = get(REPD_PAGE).decode("utf-8", "replace")
    m = re.search(r'href="(https://assets\.publishing\.service\.gov\.uk/[^"]+\.csv)"', page)
    if not m:
        raise RuntimeError("REPD CSV link not found")
    url = m.group(1)
    text = get(url).decode("latin-1")
    rows = list(csv.DictReader(io.StringIO(text)))
    return rows, url


# ---------- 3. processing ----------------------------------------------------

def sheet_rows(ws):
    """EIA sheets have a title row, a blank row, then the header."""
    it = ws.iter_rows(values_only=True)
    header = None
    for row in it:
        if row and row[0] == "Entity ID":
            header = [str(c).strip() if c is not None else "" for c in row]
            break
    if header is None:
        return
    for row in it:
        if not row or row[0] in (None, ""):
            continue
        if isinstance(row[0], str) and row[0].startswith("NOTE"):
            break
        yield dict(zip(header, row))


def is_battery(r) -> bool:
    return (str(r.get("Technology") or "").strip() == "Batteries"
            or str(r.get("Prime Mover Code") or "").strip() == "BA")


EIA_PLANNED_STATUS = {
    "(V) Under construction, more than 50 percent complete": "construction",
    "(U) Under construction, less than or equal to 50 percent complete": "construction",
    "(TS) Construction complete, but not yet in commercial operation": "construction",
    "(T) Regulatory approvals received. Not under construction": "consented",
    "(L) Regulatory approvals pending. Not under construction": "planning",
    "(P) Planned for installation, but regulatory approvals not initiated": "planning",
    "(OT) Other": "planning",
}


def eia_projects(wb) -> list[dict]:
    plants: dict[tuple, dict] = {}

    def add(r, status, year):
        mw = num(r.get("Nameplate Capacity (MW)"))
        if not mw or mw <= 0:
            return
        key = (r.get("Plant ID"), status)
        p = plants.get(key)
        if p is None:
            p = plants[key] = {
                "id": f"US-{r.get('Plant ID')}-{status[:3]}",
                "c": "US",
                "n": str(r.get("Plant Name") or "").strip(),
                "o": str(r.get("Entity Name") or "").strip(),
                "r": str(r.get("Plant State") or "").strip(),
                "s": status,
                "mw": 0.0,
                "mwh": None,
                "y": year,
                "lat": num(r.get("Latitude")),
                "lon": num(r.get("Longitude")),
            }
        p["mw"] += mw
        mwh = num(r.get("Nameplate Energy Capacity (MWh)"))
        if mwh:
            p["mwh"] = (p["mwh"] or 0) + mwh
        if year and (p["y"] is None or year < p["y"]):
            p["y"] = year

    for name in ("Operating", "Operating_PR"):
        if name in wb.sheetnames:
            for r in sheet_rows(wb[name]):
                if is_battery(r):
                    add(r, "operational", int(num(r.get("Operating Year")) or 0) or None)
    for name in ("Planned", "Planned_PR"):
        if name in wb.sheetnames:
            for r in sheet_rows(wb[name]):
                if is_battery(r):
                    st = EIA_PLANNED_STATUS.get(str(r.get("Status") or "").strip(), "planning")
                    add(r, st, int(num(r.get("Planned Operation Year")) or 0) or None)
    return list(plants.values())


REPD_STATUS = {
    "Operational": "operational",
    "Under Construction": "construction",
    "Awaiting Construction": "consented",
    "Application Submitted": "planning",
    "Appeal Lodged": "planning",
    "No Application Required": "consented",
}
# Everything else (Revised = superseded by a newer record, Refused, Withdrawn,
# Expired, Abandoned, Decommissioned, ...) is excluded from the active dataset.


def osgb_to_wgs84(E: float, N: float) -> tuple[float, float]:
    """British National Grid (OSGB36) easting/northing -> WGS84 lat/lon (approx. 5 m)."""
    a, b = 6377563.396, 6356256.909
    F0, lat0, lon0 = 0.9996012717, math.radians(49), math.radians(-2)
    N0, E0 = -100000, 400000
    e2 = 1 - (b * b) / (a * a)
    n = (a - b) / (a + b)
    lat, M = lat0, 0.0
    while True:
        lat = (N - N0 - M) / (a * F0) + lat
        Ma = (1 + n + 1.25 * n**2 + 1.25 * n**3) * (lat - lat0)
        Mb = (3 * n + 3 * n**2 + 21 / 8 * n**3) * math.sin(lat - lat0) * math.cos(lat + lat0)
        Mc = (15 / 8 * n**2 + 15 / 8 * n**3) * math.sin(2 * (lat - lat0)) * math.cos(2 * (lat + lat0))
        Md = 35 / 24 * n**3 * math.sin(3 * (lat - lat0)) * math.cos(3 * (lat + lat0))
        M = b * F0 * (Ma - Mb + Mc - Md)
        if abs(N - N0 - M) < 0.00001:
            break
    sl, cl, tl = math.sin(lat), math.cos(lat), math.tan(lat)
    nu = a * F0 / math.sqrt(1 - e2 * sl * sl)
    rho = a * F0 * (1 - e2) / (1 - e2 * sl * sl) ** 1.5
    eta2 = nu / rho - 1
    VII = tl / (2 * rho * nu)
    VIII = tl / (24 * rho * nu**3) * (5 + 3 * tl**2 + eta2 - 9 * tl**2 * eta2)
    IX = tl / (720 * rho * nu**5) * (61 + 90 * tl**2 + 45 * tl**4)
    X = 1 / (cl * nu)
    XI = 1 / (cl * 6 * nu**3) * (nu / rho + 2 * tl**2)
    XII = 1 / (cl * 120 * nu**5) * (5 + 28 * tl**2 + 24 * tl**4)
    XIIA = 1 / (cl * 5040 * nu**7) * (61 + 662 * tl**2 + 1320 * tl**4 + 720 * tl**6)
    dE = E - E0
    lat = lat - VII * dE**2 + VIII * dE**4 - IX * dE**6
    lon = lon0 + X * dE - XI * dE**3 + XII * dE**5 - XIIA * dE**7
    # OSGB36 -> WGS84 (Helmert transform)
    x1, y1, z1 = _to_cart(lat, lon, a, b)
    tx, ty, tz, s = 446.448, -125.157, 542.060, -20.4894e-6
    rx, ry, rz = (math.radians(v / 3600) for v in (0.1502, 0.2470, 0.8421))
    x2 = tx + (1 + s) * x1 - rz * y1 + ry * z1
    y2 = ty + rz * x1 + (1 + s) * y1 - rx * z1
    z2 = tz - ry * x1 + rx * y1 + (1 + s) * z1
    la, lo = _from_cart(x2, y2, z2, 6378137.0, 6356752.3142)
    return round(math.degrees(la), 5), round(math.degrees(lo), 5)


def _to_cart(lat, lon, a, b):
    e2 = 1 - (b * b) / (a * a)
    nu = a / math.sqrt(1 - e2 * math.sin(lat) ** 2)
    return (nu * math.cos(lat) * math.cos(lon), nu * math.cos(lat) * math.sin(lon),
            (1 - e2) * nu * math.sin(lat))


def _from_cart(x, y, z, a, b):
    e2 = 1 - (b * b) / (a * a)
    p = math.sqrt(x * x + y * y)
    lat = math.atan2(z, p * (1 - e2))
    for _ in range(10):
        nu = a / math.sqrt(1 - e2 * math.sin(lat) ** 2)
        lat = math.atan2(z + e2 * nu * math.sin(lat), p)
    return lat, math.atan2(y, x)


def repd_year(s: str) -> int | None:
    m = re.search(r"(\d{4})\s*$", (s or "").strip())
    return int(m.group(1)) if m else None


def repd_projects(rows: list[dict]) -> list[dict]:
    out, seen = [], set()
    for r in rows:
        if (r.get("Technology Type") or "").strip() != "Battery":
            continue
        status = REPD_STATUS.get((r.get("Development Status (short)") or "").strip())
        if not status:
            continue
        mw = num(r.get("Installed Capacity (MWelec)"))
        if not mw or mw <= 0:
            continue
        ref = (r.get("Ref ID") or "").strip()
        if ref in seen:
            continue
        seen.add(ref)
        lat = lon = None
        E, N = num(r.get("X-coordinate")), num(r.get("Y-coordinate"))
        if E and N and 0 < E < 700000 and 0 < N < 1300000:
            lat, lon = osgb_to_wgs84(E, N)
        year = repd_year(r.get("Operational")) if status == "operational" else None
        out.append({
            "id": f"GB-{ref}",
            "c": "GB",
            "n": (r.get("Site Name") or "").strip(),
            "o": (r.get("Operator (or Applicant)") or "").strip(),
            "r": (r.get("Region") or r.get("Country") or "").strip(),
            "s": status,
            "mw": mw,
            "mwh": None,
            "y": year,
            "lat": lat,
            "lon": lon,
        })
    return out


def validate(projects: list[dict]) -> list[dict]:
    ok = []
    for p in projects:
        if p["mw"] > 5000:  # no single BESS site is this large; treat as a data error
            continue
        if p["y"] and not (2000 <= p["y"] <= THIS_YEAR + 10):
            p["y"] = None
        p["mw"] = r1(p["mw"])
        p["mwh"] = r1(p["mwh"])
        ok.append(p)
    return ok


# ---------- 4. aggregates ----------------------------------------------------

STATUSES = ["operational", "construction", "consented", "planning"]


def summarise(projects: list[dict]) -> dict:
    countries: dict[str, dict] = {}
    for c in sorted({p["c"] for p in projects}):
        ps = [p for p in projects if p["c"] == c]
        by = {s: [p for p in ps if p["s"] == s] for s in STATUSES}
        op = by["operational"]
        with_mwh = [p for p in op if p["mwh"]]
        countries[c] = {
            "projects": len(ps),
            "mw": {s: r1(sum(p["mw"] for p in by[s])) for s in STATUSES},
            "count": {s: len(by[s]) for s in STATUSES},
            "operational_mwh": r1(sum(p["mwh"] for p in with_mwh)) if with_mwh else None,
            "avg_duration_h": r1(sum(p["mwh"] for p in with_mwh) / sum(p["mw"] for p in with_mwh)) if with_mwh else None,
            "avg_operational_mw": r1(sum(p["mw"] for p in op) / len(op)) if op else None,
        }
    additions: dict[int, dict] = defaultdict(lambda: defaultdict(float))
    for p in projects:
        if p["s"] == "operational" and p["y"] and p["y"] >= 2010:
            additions[p["y"]][p["c"]] += p["mw"]
    growth = [{"year": y, **{c: r1(v) for c, v in sorted(additions[y].items())}}
              for y in sorted(additions)]
    pipeline_by_year: dict[int, dict] = defaultdict(lambda: defaultdict(float))
    for p in projects:
        if p["s"] != "operational" and p["y"] and p["y"] >= THIS_YEAR:
            pipeline_by_year[p["y"]][p["c"]] += p["mw"]
    pipeline = [{"year": y, **{c: r1(v) for c, v in sorted(pipeline_by_year[y].items())}}
                for y in sorted(pipeline_by_year) if y <= THIS_YEAR + 5]
    total = {s: r1(sum(v["mw"][s] for v in countries.values())) for s in STATUSES}
    return {"countries": countries, "growth": growth, "planned_online": pipeline, "total_mw": total,
            "projects": len(projects)}


# ---------- main -------------------------------------------------------------

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    projects, fetched = [], {}

    try:
        wb, url = fetch_eia()
        us = eia_projects(wb)
        projects += us
        fetched["US"] = {"file": url, "records": len(us)}
        print(f"EIA: {len(us)} projects from {url}")
    except Exception as e:  # keep the other sources even if one fails
        print("EIA failed:", e, file=sys.stderr)

    try:
        rows, url = fetch_repd()
        gb = repd_projects(rows)
        projects += gb
        fetched["GB"] = {"file": url, "records": len(gb)}
        print(f"REPD: {len(gb)} projects from {url}")
    except Exception as e:
        print("REPD failed:", e, file=sys.stderr)

    if not projects:
        sys.exit("No data fetched; keeping the previous dataset.")

    # If a source failed this time, keep its previous records so the page never loses a country.
    prev_file = OUT / "projects.json"
    if prev_file.exists():
        prev = json.loads(prev_file.read_text())
        for c in SOURCES:
            if c not in fetched:
                kept = [p for p in prev.get("projects", []) if p["c"] == c]
                projects += kept
                print(f"{c}: kept {len(kept)} previous records")

    projects = validate(projects)
    projects.sort(key=lambda p: (-p["mw"], p["n"]))

    meta = {
        "generated": now,
        "sources": {c: {**SOURCES[c], **fetched.get(c, {"file": None, "note": "previous data kept"})}
                    for c in SOURCES},
        "countries": {"US": "United States", "GB": "United Kingdom"},
        "status_labels": {"operational": "Operational", "construction": "Under construction",
                          "consented": "Consented", "planning": "In planning"},
        "notes": [
            "Capacity is nameplate power capacity in MW (AC). Energy capacity (MWh) is reported by EIA for operating US systems only.",
            "US records are EIA generator entries merged to plant level. UK records are REPD sites; superseded ('Revised'), refused, withdrawn, expired and abandoned applications are excluded.",
            "UK REPD covers projects of 150 kW and above that require planning permission; very small systems are not included.",
        ],
    }
    (OUT / "projects.json").write_text(json.dumps({"meta": {"generated": now}, "projects": projects},
                                                  ensure_ascii=False, separators=(",", ":")))
    (OUT / "summary.json").write_text(json.dumps({"meta": meta, **summarise(projects)},
                                                 ensure_ascii=False, indent=1))
    print(f"Wrote {len(projects)} projects to {OUT}")


if __name__ == "__main__":
    main()
