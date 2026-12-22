"""Build the open BESS dataset for the GFI BESS Market Monitor.

Pipeline (matches the planned architecture):
  1. External sources  - EIA-860M (USA, public domain), REPD (UK, Open Government Licence v3.0),
                         Marktstammdatenregister (Germany, Datenlizenz Deutschland - Namensnennung 2.0),
                         AEMO NEM Generation Information (Australia, AEMO copyright permission with attribution)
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
import time
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict

import openpyxl

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "bess"
UA = {"User-Agent": "Mozilla/5.0 (GFI BESS Market Monitor; open-data pipeline)"}
THIS_YEAR = dt.date.today().year

EIA_PAGE = "https://www.eia.gov/electricity/data/eia860m/"
REPD_PAGE = "https://www.gov.uk/government/publications/renewable-energy-planning-database-monthly-extract"
MASTR_PAGE = "https://www.marktstammdatenregister.de/MaStR/Datendownload"
AEMO_PAGE = ("https://www.aemo.com.au/energy-systems/electricity/national-electricity-market-nem/"
             "nem-forecasting-and-planning/forecasting-and-planning-data/generation-information")
AEMO_FILE = ("https://www.aemo.com.au/-/media/files/electricity/nem/planning_and_forecasting/"
             "generation_information/{y}/nem-generation-information-{m}-{y}.xlsx")
LARGE_KW = 1000  # German units of 1 MW and above are listed one by one; smaller ones only as totals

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
    "DE": {
        "name": "Bundesnetzagentur, Marktstammdatenregister (MaStR), public full data export",
        "url": MASTR_PAGE,
        "licence": "Datenlizenz Deutschland – Namensnennung – Version 2.0 (dl-de/by-2-0)",
        "licence_url": "https://www.govdata.de/dl-de/by-2-0",
        "attribution": "Data: Bundesnetzagentur, Marktstammdatenregister, dl-de/by-2-0. Modified by GFI: battery units filtered, units at one location merged, small units aggregated.",
    },
    "AU": {
        "name": "Australian Energy Market Operator (AEMO), NEM Generation Information",
        "url": AEMO_PAGE,
        "licence": "AEMO copyright permission: use for any purpose with accurate attribution",
        "licence_url": "https://www.aemo.com.au/privacy-and-legal-notices/copyright-permissions",
        "attribution": "Source: AEMO, NEM Generation Information. AEMO is the author of the source material; GFI has filtered and aggregated it.",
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


# ---------- Germany: Marktstammdatenregister ---------------------------------

class HttpFile(io.RawIOBase):
    """Read-only file over HTTP range requests, so single members of the ~3 GB MaStR zip
    can be read without downloading the whole archive."""

    def __init__(self, url: str):
        self.url, self.pos = url, 0
        # size from a one-byte range request (the server does not always answer HEAD)
        r = self._get(0, 0)
        self.size = int(r[1].split("/")[-1])

    def _get(self, start: int, end: int) -> tuple[bytes, str]:
        req = urllib.request.Request(self.url, headers={**UA, "Range": f"bytes={start}-{end}"})
        for attempt in range(6):
            try:
                with urllib.request.urlopen(req, timeout=300) as r:
                    return r.read(), r.headers.get("Content-Range", "")
            except Exception:
                if attempt == 5:
                    raise
                time.sleep(5 * (attempt + 1))

    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos

    def readinto(self, b):
        n = min(len(b), self.size - self.pos)
        if n <= 0:
            return 0
        d, _ = self._get(self.pos, self.pos + n - 1)
        b[:len(d)] = d
        self.pos += len(d)
        return len(d)


def mastr_records(z: zipfile.ZipFile, prefix: str, tag: str):
    names = sorted(n for n in z.namelist() if re.fullmatch(prefix + r"(_\d+)?\.xml", n))
    for name in names:
        with z.open(name) as f:
            for _, e in ET.iterparse(f):
                if e.tag == tag:
                    yield {c.tag: c.text for c in e}
                    e.clear()


def fetch_mastr() -> tuple[list[dict], dict, str]:
    page = get(MASTR_PAGE).decode("utf-8", "replace")
    m = re.search(r'href="(https://download\.marktstammdatenregister\.de/Gesamtdatenexport_\d{8}[^"]*\.zip)"', page)
    if not m:
        raise RuntimeError("MaStR export link not found")
    url = m.group(1)
    z = zipfile.ZipFile(io.BufferedReader(HttpFile(url), buffer_size=16 << 20))
    cat = {}
    with z.open("Katalogwerte.xml") as f:
        for _, e in ET.iterparse(f):
            if e.tag == "Katalogwert":
                d = {c.tag: c.text for c in e}
                cat[d.get("Id")] = d.get("Wert")
                e.clear()
    st_map = {"In Betrieb": "operational", "In Planung": "planning"}
    sites: dict[tuple, dict] = {}
    large_sse: dict[str, tuple] = {}
    small_sse: dict[int, float] = {}  # storage-plant number -> kW, for operational small battery units
    small = {"units": 0, "mw": 0.0, "mwh": 0.0, "added": defaultdict(float)}
    for r in mastr_records(z, "EinheitenStromSpeicher", "EinheitStromSpeicher"):
        if cat.get(r.get("Technologie")) != "Batterie":
            continue
        status = st_map.get(cat.get(r.get("EinheitBetriebsstatus")))
        kw = num(r.get("Bruttoleistung"))
        if not status or not kw or kw <= 0:
            continue
        date = r.get("Inbetriebnahmedatum") if status == "operational" else r.get("GeplantesInbetriebnahmedatum")
        year = int(date[:4]) if date else None
        if kw < LARGE_KW:
            if status == "operational":  # small systems: totals only (most are household batteries)
                small["units"] += 1
                small["mw"] += kw / 1000
                sse = r.get("SpeMastrNummer") or ""
                if sse[3:].isdigit():
                    small_sse[int(sse[3:])] = small_sse.get(int(sse[3:]), 0) + kw
                if year:
                    small["added"][year] += kw / 1000
            continue
        key = (r.get("LokationMaStRNummer") or r.get("EinheitMastrNummer"), status)
        p = sites.get(key)
        if p is None:
            p = sites[key] = {
                "id": "DE-" + (r.get("EinheitMastrNummer") or ""), "c": "DE",
                "n": (r.get("NameStromerzeugungseinheit") or "").strip(), "o": "",
                "r": cat.get(r.get("Bundesland"), "") or "", "s": status,
                "mw": 0.0, "mwh": None, "y": year,
                "lat": num(r.get("Breitengrad")), "lon": num(r.get("Laengengrad")),
            }
        p["mw"] += kw / 1000
        if year and (p["y"] is None or year < p["y"]):
            p["y"] = year
        if r.get("SpeMastrNummer"):
            large_sse[r["SpeMastrNummer"]] = key
    for r in mastr_records(z, "AnlagenStromSpeicher", "AnlageStromSpeicher"):
        kwh = num(r.get("NutzbareSpeicherkapazitaet"))
        if not kwh:
            continue
        key = large_sse.get(r.get("MaStRNummer"))
        if key:
            sites[key]["mwh"] = (sites[key]["mwh"] or 0) + kwh / 1000
        else:
            sse = r.get("MaStRNummer") or ""
            kw = small_sse.get(int(sse[3:])) if sse[3:].isdigit() else None
            if kw and kwh <= kw * 24:  # skip implausible entries (over 24 h of storage)
                small["mwh"] += kwh / 1000
    out = []
    for p in sites.values():
        if p["lat"] is not None and p["lon"] is not None:
            p["lat"], p["lon"] = round(p["lat"], 5), round(p["lon"], 5)
        out.append(p)
    small_summary = {
        "units": small["units"], "mw": r1(small["mw"]), "mwh": r1(small["mwh"]),
        "threshold_mw": LARGE_KW / 1000,
        "added": [{"year": y, "mw": r1(v)} for y, v in sorted(small["added"].items()) if 2010 <= y <= THIS_YEAR],
    }
    return out, small_summary, url


# ---------- Australia: AEMO NEM Generation Information -----------------------

def fetch_aemo() -> tuple[openpyxl.Workbook, str]:
    """AEMO publishes the file quarterly with a predictable name; try the newest month first."""
    names = {1: ["jan", "january"], 2: ["feb", "february"], 3: ["mar", "march"], 4: ["apr", "april"],
             5: ["may"], 6: ["jun", "june"], 7: ["july", "jul"], 8: ["aug", "august"],
             9: ["sep", "september"], 10: ["oct", "october"], 11: ["nov", "november"], 12: ["dec", "december"]}
    d = dt.date.today().replace(day=1)
    for _ in range(15):
        for m in names[d.month]:
            url = AEMO_FILE.format(y=d.year, m=m)
            try:
                data = get(url, timeout=120)
            except Exception:
                continue
            if data[:2] == b"PK":
                return openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True), url
        d = (d - dt.timedelta(days=1)).replace(day=1)
    raise RuntimeError("No AEMO Generation Information file found")


AEMO_STATUS = {
    "In Service": "operational",
    "In Commissioning": "construction",
    "Committed": "construction",
    "Committed*": "construction",
    "Anticipated": "consented",
    "Publicly Announced": "planning",
}
AEMO_REGION = {"NSW1": "New South Wales", "QLD1": "Queensland", "VIC1": "Victoria", "SA1": "South Australia", "TAS1": "Tasmania"}


def aemo_projects(wb) -> list[dict]:
    it = wb["Generator Information"].iter_rows(values_only=True)
    header = None
    for row in it:
        if row and row[0] == "AEMO Survey ID":
            header = [str(c).strip() if c is not None else "" for c in row]
            break
    if header is None:
        raise RuntimeError("AEMO header row not found")
    sites: dict[tuple, dict] = {}
    for row in it:
        r = dict(zip(header, row))
        if str(r.get("Technology Type") or "").strip() != "Battery Storage":
            continue
        status = AEMO_STATUS.get(str(r.get("Commitment Status") or "").strip())
        mw = num(r.get("Agg Nameplate Capacity (MW AC)"))
        if not status or not mw or mw <= 0:
            continue
        key = (r.get("AEMO Survey ID"), status)
        when = r.get("Full Commercial Use Date")
        year = when.year if isinstance(when, (dt.date, dt.datetime)) else None
        p = sites.get(key)
        if p is None:
            p = sites[key] = {
                "id": f"AU-{r.get('AEMO Survey ID')}-{status[:3]}", "c": "AU",
                "n": str(r.get("Site Name") or "").strip(), "o": str(r.get("Site Owner") or "").strip(),
                "r": AEMO_REGION.get(str(r.get("Region") or "").strip(), str(r.get("Region") or "")),
                "s": status, "mw": 0.0, "mwh": None, "y": year, "lat": None, "lon": None,
            }
        p["mw"] += mw
        mwh = num(r.get("Agg Nameplate Storage Capacity (MWh)"))
        if mwh:
            p["mwh"] = (p["mwh"] or 0) + mwh
        if year and (p["y"] is None or year < p["y"]):
            p["y"] = year
    return list(sites.values())


def validate(projects: list[dict]) -> list[dict]:
    ok = []
    for p in projects:
        if p["mw"] > 5000:  # no single BESS site is this large; treat as a data error
            continue
        if p["y"] and not (2000 <= p["y"] <= THIS_YEAR + 10):
            p["y"] = None
        if p["mwh"] and p["mwh"] > p["mw"] * MAX_HOURS:
            p["mwh"] = None  # implausible energy figure (data-entry error in the source), not shown
        p["mw"] = r1(p["mw"])
        p["mwh"] = r1(p["mwh"])
        ok.append(p)
    return ok


# ---------- 4. aggregates ----------------------------------------------------

STATUSES = ["operational", "construction", "consented", "planning"]
MAX_HOURS = 12        # battery durations above this are treated as source errors
MIN_YEAR_SHARE = 0.8  # a country enters the growth chart only if most operational MW has a start year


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
    growth_countries = []
    for c in countries:
        op = [p for p in projects if p["c"] == c and p["s"] == "operational"]
        total = sum(p["mw"] for p in op)
        if total and sum(p["mw"] for p in op if p["y"]) / total >= MIN_YEAR_SHARE:
            growth_countries.append(c)
    additions: dict[int, dict] = defaultdict(lambda: defaultdict(float))
    for p in projects:
        if p["c"] in growth_countries and p["s"] == "operational" and p["y"] and p["y"] >= 2010:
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
    return {"countries": countries, "growth": growth, "growth_countries": growth_countries, "planned_online": pipeline, "total_mw": total,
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

    small = None
    try:
        de, small, url = fetch_mastr()
        projects += de
        fetched["DE"] = {"file": url, "records": len(de)}
        print(f"MaStR: {len(de)} sites of 1 MW+, {small['units']} smaller operational units from {url}")
    except Exception as e:
        print("MaStR failed:", e, file=sys.stderr)

    try:
        wb, url = fetch_aemo()
        au = aemo_projects(wb)
        projects += au
        fetched["AU"] = {"file": url, "records": len(au)}
        print(f"AEMO: {len(au)} projects from {url}")
    except Exception as e:
        print("AEMO failed:", e, file=sys.stderr)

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

    if small is None and (OUT / "summary.json").exists():
        small = json.loads((OUT / "summary.json").read_text()).get("small_systems", {}).get("DE")

    projects = validate(projects)
    projects.sort(key=lambda p: (-p["mw"], p["n"]))

    # Date of the last successful fetch per source, so the page can say when older data is shown.
    prev_src = {}
    if (OUT / "summary.json").exists():
        prev_src = json.loads((OUT / "summary.json").read_text()).get("meta", {}).get("sources", {})

    def source_status(c):
        if c in fetched:
            return {**fetched[c], "fetched": now}
        return {"file": None, "note": "previous data kept", "fetched": prev_src.get(c, {}).get("fetched")}

    meta = {
        "generated": now,
        "sources": {c: {**SOURCES[c], **source_status(c)} for c in SOURCES},
        "countries": {"US": "United States", "GB": "United Kingdom", "DE": "Germany", "AU": "Australia"},
        "status_labels": {"operational": "Operational", "construction": "Under construction",
                          "consented": "Consented", "planning": "In planning"},
        "notes": [
            "Capacity is nameplate power capacity in MW (AC). Energy capacity (MWh) is reported by EIA for operating US systems only.",
            "US records are EIA generator entries merged to plant level. UK records are REPD sites; superseded ('Revised'), refused, withdrawn, expired and abandoned applications are excluded.",
            "UK REPD covers projects of 150 kW and above that require planning permission; very small systems are not included.",
            "Germany: battery units of 1 MW and above from the Marktstammdatenregister, merged by location. MaStR has no separate construction or consent stages, so all registered planned units are shown as 'In planning'. Smaller units (mostly household batteries) are shown only as national totals.",
            "Australia: AEMO NEM Generation Information covers the National Electricity Market (Queensland, New South Wales, Victoria, South Australia and Tasmania); Western Australia and the Northern Territory are not included. 'Committed' and 'In commissioning' are shown as under construction, 'Anticipated' as consented and 'Publicly announced' as in planning. AEMO reports a start date for only some operating batteries, so Australia is left out of the growth chart.",
            "Energy capacity (MWh) figures implying more than 12 hours of storage are treated as source data errors and not shown.",
            "German planned units are shown as registered; some planned dates have already passed.",
        ],
    }
    (OUT / "projects.json").write_text(json.dumps({"meta": {"generated": now}, "projects": projects},
                                                  ensure_ascii=False, separators=(",", ":")))
    (OUT / "summary.json").write_text(json.dumps({"meta": meta, **summarise(projects),
                                                  "small_systems": {"DE": small} if small else {}},
                                                 ensure_ascii=False, indent=1))
    print(f"Wrote {len(projects)} projects to {OUT}")


if __name__ == "__main__":
    main()
