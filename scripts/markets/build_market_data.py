"""Build open energy-market datasets for the GFI Energy Market Data page.

Sources (U.S. Energy Information Administration - public domain, no API key needed):
  Oil      - WTI (RWTC) and Brent (RBRTE) spot prices, daily and monthly, USD/barrel
  Uranium  - Uranium Marketing Annual Report, Table S1b: weighted-average price of uranium
             purchased by owners/operators of U.S. civilian nuclear reactors, USD/lb U3O8e

Eurostat (re-use authorised, also commercially, with source acknowledgement; Commission Decision 2011/833/EU):
  Energy import dependency (nrg_ind_id), % by fuel, EU-27 countries, annual
  Crude oil import prices (nrg_ti_coifpm), CIF average USD/barrel, monthly

  Uranium  - Uranium Marketing Annual Report, Table 3: U.S. purchases by origin country
Euratom Supply Agency (ESA), Market Observatory (European Commission site, CC BY 4.0):
  EU natural uranium price indices and origin of uranium delivered to EU utilities

European Central Bank (free use with the ECB cited as source; modifications must be stated):
  USD/EUR reference rates, daily, monthly and annual averages - used to show prices in euros

Writes data/markets/oil.json, data/markets/uranium.json, data/markets/eurostat.json, data/markets/power_mix.json and data/markets/fx.json.
Run: python scripts/markets/build_market_data.py   (needs openpyxl)
"""
from __future__ import annotations

import datetime as dt
import io
import json
import pathlib
import re
import sys
import urllib.request

import openpyxl

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "markets"
UA = {"User-Agent": "Mozilla/5.0 (GFI Energy Market Data; open-data pipeline)"}
LEAF = "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s={s}&f={f}"
MONTHS = {m: i for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], 1)}
EIA_LICENCE = {"licence": "Public domain (U.S. Government work)",
               "licence_url": "https://www.eia.gov/about/copyrights_reuse.php"}


def get(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
        return r.read()


def cells(row_html: str) -> list[str]:
    return [re.sub(r"<[^>]+>|&nbsp;", " ", c).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", row_html, re.S)]


def oil_daily(series: str) -> list[list]:
    """Rows look like: '2026 Dec- 7 to Dec-11' followed by five weekday values."""
    html = get(LEAF.format(s=series, f="D")).decode("utf-8", "replace")
    out = []
    for row in re.findall(r"<tr>(.*?)</tr>", html, re.S):
        c = cells(row)
        if not c:
            continue
        m = re.match(r"(\d{4})\s+([A-Z][a-z]{2})-\s*(\d{1,2})\s+to", c[0])
        if not m:
            continue
        start = dt.date(int(m.group(1)), MONTHS[m.group(2)], int(m.group(3)))
        for i, v in enumerate(c[1:6]):
            if v:
                try:
                    out.append([(start + dt.timedelta(days=i)).isoformat(), round(float(v), 2)])
                except ValueError:
                    pass
    out.sort()
    return out


def oil_monthly(series: str) -> list[list]:
    html = get(LEAF.format(s=series, f="M")).decode("utf-8", "replace")
    out = []
    for row in re.findall(r"<tr>(.*?)</tr>", html, re.S):
        c = cells(row)
        if not c or not re.fullmatch(r"\d{4}", c[0]):
            continue
        for i, v in enumerate(c[1:13], 1):
            if v:
                try:
                    out.append([f"{c[0]}-{i:02d}", round(float(v), 2)])
                except ValueError:
                    pass
    return out


def uranium() -> dict:
    url = "https://www.eia.gov/uranium/marketing/xls/umartableS1bfigureS2.xlsx"
    wb = openpyxl.load_workbook(io.BytesIO(get(url)), read_only=True, data_only=True)
    ws = wb.worksheets[0]
    rows, release = [], None
    for r in ws.iter_rows(values_only=True):
        vals = [x for x in r if x not in (None, "")]
        if not vals:
            continue
        if isinstance(vals[0], str) and vals[0].startswith("Release Date"):
            release = vals[0].split(":", 1)[1].strip()
        if isinstance(r[0], (int, float)) and 1990 < r[0] < 2100 and isinstance(r[1], (int, float)):
            num = lambda x: round(float(x), 2) if isinstance(x, (int, float)) else None
            rows.append({"year": int(r[0]), "total": num(r[1]), "us_origin": num(r[6]), "foreign_origin": num(r[7])})
    if not rows:
        raise RuntimeError("Uranium table had no rows")
    return {
        "series": rows,
        "unit": "USD per pound U3O8 equivalent",
        "release": release,
        "source": {"name": "U.S. Energy Information Administration, Uranium Marketing Annual Report, Table S1b",
                   "url": "https://www.eia.gov/uranium/marketing/", "file": url, **EIA_LICENCE},
        "note": "Annual weighted-average price paid by owners and operators of U.S. civilian nuclear power reactors, "
                "covering spot and long-term contract deliveries. Not a spot price. Nominal dollars.",
    }


UMAR_T3 = "https://www.eia.gov/uranium/marketing/xls/umartable3figure5.xlsx"
ESA_PAGE = "https://euratom-supply.ec.europa.eu/activities/market-observatory_en"
ESA_SOURCE = {"name": "Euratom Supply Agency (ESA), Market Observatory", "url": ESA_PAGE,
              "licence": "CC BY 4.0 (European Commission reuse policy)",
              "licence_url": "https://commission.europa.eu/legal-notice_en",
              "acknowledgement": "Source: Euratom Supply Agency. © European Union. Reformatted by GFI."}


def us_origin() -> dict:
    """EIA UMAR Table 3: purchases (thousand lb U3O8e) and price by origin country, latest two delivery years."""
    wb = openpyxl.load_workbook(io.BytesIO(get(UMAR_T3)), read_only=True, data_only=True)
    rows = list(wb.worksheets[0].iter_rows(values_only=True))
    years = None
    out: dict[str, dict] = {}
    for r in rows:
        vals = [x for x in r if x not in (None, "")]
        if vals and all(isinstance(v, str) and v.startswith("Deliveries in") for v in vals):
            years = [int(v.split()[-1]) for v in vals]
            continue
        if years and r and isinstance(r[0], str) and r[0].strip() not in ("Origin country",) and len(r) >= 1 + 2 * len(years):
            name = r[0].strip()
            if name.lower().startswith(("data source", "note", "figure", "w =")):
                break
            q = lambda i: r[1 + 2 * i]
            pr = lambda i: r[2 + 2 * i]
            num_or = lambda v: round(float(v), 2) if isinstance(v, (int, float)) else ("W" if v == "W" else None)
            out[name] = {str(y): {"klb": num_or(q(i)), "price": num_or(pr(i))} for i, y in enumerate(years)}
    if not years or len(out) < 5:
        raise RuntimeError("UMAR Table 3 not parsed")
    return {"years": years, "countries": out, "unit": "thousand pounds U3O8 equivalent; USD per pound",
            "source": {"name": "U.S. Energy Information Administration, Uranium Marketing Annual Report, Table 3",
                       "url": "https://www.eia.gov/uranium/marketing/", "file": UMAR_T3, **EIA_LICENCE},
            "note": "W = withheld by EIA to avoid disclosing individual company data."}


def esa() -> dict:
    page = get(ESA_PAGE).decode("utf-8", "replace")
    import html as h
    text = lambda x: re.sub(r"\s+", " ", h.unescape(re.sub(r"<[^>]+>", " ", x))).strip()
    tables = re.findall(r"<table.*?</table>", page, re.S)
    def rows(t):
        return [[text(c) for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", r, re.S)] for r in re.findall(r"<tr.*?</tr>", t, re.S)]
    flat = lambda v: float(v.replace("\u202f", "").replace("\xa0", "").replace(" ", "").replace("%", "").replace(",", "."))
    # 1. annual price indices (latest year row) and the previous year from the text
    idx = None
    for t in tables:
        rs = rows(t)
        if rs and rs[0] and rs[0][0] == "Year" and "Spot contracts" in " ".join(rs[0]):
            for r in rs[2:]:
                if r and r[0].isdigit() and len(r) >= 7:
                    y = int(r[0])
                    if idx is None or y > idx["year"]:
                        idx = {"year": y, "multiannual": {"eur_kgu": flat(r[1]), "usd_lb": flat(r[2])},
                               "spot": {"eur_kgu": flat(r[3]), "usd_lb": flat(r[4])},
                               "new_multiannual": {"eur_kgu": flat(r[5]), "usd_lb": flat(r[6])},
                               "eur_usd": flat(r[7]) if len(r) > 7 and r[7] else None}
    if not idx:
        raise RuntimeError("ESA price table not found")
    body = text(page)
    prev = str(idx["year"] - 1)
    for key, label in (("spot", "ESA spot U"), ("multiannual", "ESA multiannual U"), ("new_multiannual", "MAC-3")):
        i = body.find(label)
        seg = body[i:i + 600] if i >= 0 else ""
        m1 = re.search(r"from EUR ([\d.,]+)\s*/kgU[^)]*" + prev, seg)
        m2 = re.search(r"from USD ([\d.,]+)\s*/lb[^)]*" + prev, seg)
        idx[key]["prev_eur_kgu"] = flat(m1.group(1)) if m1 else None
        idx[key]["prev_usd_lb"] = flat(m2.group(1)) if m2 else None
    # 2. origin of natural uranium delivered to EU utilities
    origin = None
    for t in tables:
        rs = rows(t)
        if rs and rs[0] and rs[0][0] == "Origin" and "Share" in " ".join(rs[0]):
            origin = []
            for r in rs[1:]:
                if len(r) < 3 or not r[1]:
                    continue
                name = re.sub(r"\s*\(\d+\)$", "", r[0])
                try:
                    origin.append({"origin": name, "tu": flat(r[1]), "share": flat(r[2]),
                                   "change": flat(r[3]) if len(r) > 3 and r[3] not in ("", "-") else None})
                except ValueError:
                    continue
    if not origin:
        raise RuntimeError("ESA origin table not found")
    m = re.search(r"Origins of uranium.{0,400}?In (\d{4})", body)
    return {"prices": idx, "origin": origin, "origin_year": int(m.group(1)) if m else idx["year"],
            "source": ESA_SOURCE,
            "note": "Weighted-average prices paid by EU utilities for natural uranium delivered in the year; "
                    "spot, multiannual and new (last three years) multiannual contracts. Origin in tonnes of uranium (tU)."}


ES_API = "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/{ds}?format=JSON&lang=EN&{q}"
ES_LICENCE = {"licence": "Eurostat re-use policy: free re-use, including commercial, with source acknowledgement",
              "licence_url": "https://ec.europa.eu/eurostat/web/main/help/copyright-notice"}
EU27 = ["BE", "BG", "CZ", "DK", "DE", "EE", "IE", "EL", "ES", "FR", "HR", "IT", "CY", "LV", "LT", "LU",
        "HU", "MT", "NL", "AT", "PL", "PT", "RO", "SI", "SK", "FI", "SE"]


def jsonstat(ds: str, q: str):
    d = json.loads(get(ES_API.format(ds=ds, q=q)))
    if "error" in d:
        raise RuntimeError(f"{ds}: {d['error']}")
    dims, size = d["id"], d["size"]
    cats = [d["dimension"][k]["category"] for k in dims]
    keys = [sorted(c["index"], key=c["index"].get) for c in cats]
    def lookup(**kw):
        pos = 0
        for k, n, c in zip(dims, size, cats):
            pos = pos * n + (c["index"][kw[k]] if k in kw else 0)
        v = d["value"].get(str(pos))
        return None if v is None else round(float(v), 2)
    return d, dict(zip(dims, keys)), lookup


def eurostat() -> dict:
    fuels = {"TOTAL": "All energy", "O4100_TOT": "Crude oil", "G3000": "Natural gas", "C0000X0350-0370": "Solid fossil fuels"}
    q = "&".join(f"siec={f}" for f in fuels) + "&sinceTimePeriod=2000"
    d, keys, val = jsonstat("nrg_ind_id", q)
    names = d["dimension"]["geo"]["category"]["label"]
    years = keys["time"]
    geos = ["EU27_2020"] + [g for g in EU27 if g in names]
    dep = {"dataset": "nrg_ind_id", "updated": d.get("updated"), "years": [int(y) for y in years],
           "fuels": fuels, "names": {g: ("EU-27" if g == "EU27_2020" else names[g]) for g in geos},
           "values": {f: {g: [val(siec=f, geo=g, time=y, freq="A", unit="PC") for y in years] for g in geos} for f in fuels}}
    if not any(v is not None for v in dep["values"]["TOTAL"]["EU27_2020"]):
        raise RuntimeError("no EU dependency values")

    d, keys, val = jsonstat("nrg_ti_coifpm", "crudeoil=TOTAL&indic_nrg=AVGPRC_USD_BBL&indic_nrg=VOL_THS_BBL&sinceTimePeriod=2005-01")
    names = d["dimension"]["geo"]["category"]["label"]
    months = keys["time"]
    pv = lambda g, t, i: val(freq="M", crudeoil="TOTAL", indic_nrg=i, geo=g, time=t) if g in names else None
    eu = [[m, pv("EU_V", m, "AVGPRC_USD_BBL")] for m in months]
    eu = [x for x in eu if x[1] is not None]
    if len(eu) < 24:
        raise RuntimeError("too few EU import price values")
    latest = eu[-1][0]
    year_ago = f"{int(latest[:4]) - 1}{latest[4:]}"
    countries = {}
    for g in EU27:
        p = pv(g, latest, "AVGPRC_USD_BBL")
        if p is None:
            continue
        countries[g] = {"name": names[g], "price": p, "volume_kbbl": pv(g, latest, "VOL_THS_BBL"),
                        "price_year_ago": pv(g, year_ago, "AVGPRC_USD_BBL")}
    imp = {"dataset": "nrg_ti_coifpm", "updated": d.get("updated"), "unit": "USD per barrel (CIF)",
           "eu": eu, "latest": latest, "countries": countries,
           "note": "Average CIF cost of crude oil imported into the EU, all origins. Countries with no published value "
                   "for the month (confidential or not reported) are not shown."}
    return {"dependency": dep, "import_prices": imp,
            "source": {"name": "Eurostat", "url": "https://ec.europa.eu/eurostat/data/database", **ES_LICENCE,
                       "acknowledgement": "Source: Eurostat"}}


POWER_GEOS = {"FI": "Finland", "DE": "Germany", "FR": "France", "IT": "Italy", "ES": "Spain", "PL": "Poland"}
# Stack order = categorical colour slots 1-8 on the page. "other" is the remainder of the total.
POWER_GROUPS = [("nuclear", "Nuclear", ["N9000"]), ("gas", "Natural gas", ["G3000"]), ("wind", "Wind", ["RA300"]),
                ("solar", "Solar", ["RA400"]), ("other", "Oil and other", None), ("bio", "Bioenergy", ["CF_R"]),
                ("hydro", "Hydro", ["RA100"]), ("coal", "Coal", ["C0000"])]
POWER_DETAIL = ["N9000", "G3000", "RA300", "RA400", "CF_R", "RA100", "C0000", "O4000XBIO", "CF_NR_OTH",
                "RA200", "RA500_5160", "X9900"]


def power_mix() -> dict:
    """Monthly net electricity generation by fuel (Eurostat nrg_cb_pem), GWh."""
    q = "unit=GWH&" + "&".join(f"geo={g}" for g in POWER_GEOS) + "&sinceTimePeriod=2017-01"
    d, keys, val = jsonstat("nrg_cb_pem", q)
    months = keys["time"]
    out = {}
    for g, name in POWER_GEOS.items():
        v = lambda s, t: val(freq="M", siec=s, unit="GWH", geo=g, time=t)
        tot = {t: v("TOTAL", t) for t in months}
        have = [t for t in months if tot[t]]
        if not have:
            continue
        # The fuel breakdown is complete from a country-specific month (e.g. Italy 2022); earlier months are left out.
        full = [t for t in have if sum(v(k, t) or 0 for k in POWER_DETAIL) >= 0.97 * tot[t]]
        if not full:
            continue
        span = [t for t in months if full[0] <= t <= have[-1]]
        series = {k: [] for k, _, _ in POWER_GROUPS}
        for t in span:
            known = 0.0
            for k, _, codes in POWER_GROUPS:
                if codes:
                    x = sum(v(c, t) or 0 for c in codes) if tot[t] else None
                    series[k].append(None if x is None else round(x, 1))
                    known += x or 0
            series["other"].append(round(max(tot[t] - known, 0), 1) if tot[t] else None)
        out[g] = {"name": name, "from": span[0], "to": span[-1], "months": span,
                  "total": [tot[t] for t in span], "groups": series}
    if len(out) < 4:
        raise RuntimeError("too few countries with generation data")
    return {"dataset": "nrg_cb_pem", "updated": d.get("updated"), "unit": "GWh",
            "groups": [[k, n] for k, n, _ in POWER_GROUPS], "countries": out,
            "note": "Net electricity generation by fuel, monthly. Recent months are provisional. 'Oil and other' is the "
                    "remainder of total generation: oil, non-renewable waste, geothermal and other fuels. Hydro includes "
                    "pumped storage. Months before a country's complete fuel breakdown is published are left out.",
            "source": {"name": "Eurostat, Net electricity generation by type of fuel - monthly data (nrg_cb_pem)",
                       "url": "https://ec.europa.eu/eurostat/databrowser/view/nrg_cb_pem/default/table", **ES_LICENCE,
                       "acknowledgement": "Source: Eurostat",
                       "changes": "Fuels grouped into eight categories and shares calculated by GFI."}}


ECB_API = "https://data-api.ecb.europa.eu/service/data/EXR/{f}.USD.EUR.SP00.A?format=csvdata&detail=dataonly&startPeriod={start}"


def ecb_fx() -> dict:
    import csv
    out = {}
    start_daily = (dt.date.today() - dt.timedelta(days=6 * 366)).isoformat()
    for f, key, start in (("D", "daily", start_daily), ("M", "monthly", "1999-01"), ("A", "annual", "1999")):
        rows = csv.DictReader(io.StringIO(get(ECB_API.format(f=f, start=start)).decode("utf-8")))
        vals = [[r["TIME_PERIOD"], round(float(r["OBS_VALUE"]), 5)] for r in rows if r.get("OBS_VALUE")]
        if len(vals) < 5:
            raise RuntimeError(f"too few ECB {key} values")
        out[key] = vals
    return {"pair": "USD per EUR", **out,
            "source": {"name": "European Central Bank, euro foreign exchange reference rates (EXR)",
                       "url": "https://data.ecb.europa.eu/data/datasets/EXR",
                       "licence": "ECB terms of use: free use, ECB cited as source, modifications stated",
                       "licence_url": "https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html",
                       "acknowledgement": "Source: European Central Bank",
                       "changes": "Euro prices are calculated by GFI by dividing U.S. dollar prices by the ECB USD/EUR reference rate of the same day, month or year."}}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    ok = True
    try:
        oil = {"generated": now, "unit": "USD per barrel", "series": {}}
        for key, code, name in (("wti", "RWTC", "WTI (Cushing, Oklahoma)"), ("brent", "RBRTE", "Brent (Europe)")):
            daily, monthly = oil_daily(code), oil_monthly(code)
            if len(daily) < 100:
                raise RuntimeError(f"too few daily values for {code}")
            cutoff = (dt.date.fromisoformat(daily[-1][0]) - dt.timedelta(days=5 * 366)).isoformat()
            oil["series"][key] = {"name": name, "code": code,
                                  "daily": [d for d in daily if d[0] >= cutoff],  # last 5 years daily
                                  "monthly": monthly}
            print(f"{code}: {len(daily)} daily, {len(monthly)} monthly, latest {daily[-1]}")
        oil["source"] = {"name": "U.S. Energy Information Administration, Spot Prices for Crude Oil",
                         "url": "https://www.eia.gov/dnav/pet/pet_pri_spt_s1_d.htm", **EIA_LICENCE}
        (OUT / "oil.json").write_text(json.dumps(oil, separators=(",", ":")))
    except Exception as e:
        ok = False
        print("Oil failed, keeping previous file:", e, file=sys.stderr)
    try:
        u = uranium()
        u["generated"] = now
        prev_u = json.loads((OUT / "uranium.json").read_text()) if (OUT / "uranium.json").exists() else {}
        for key, fn in (("us_origin", us_origin), ("esa", esa)):
            try:
                u[key] = fn()
            except Exception as ex:  # keep the previous values for this part
                print(f"Uranium {key} failed, keeping previous:", ex, file=sys.stderr)
                if key in prev_u:
                    u[key] = prev_u[key]
        (OUT / "uranium.json").write_text(json.dumps(u, indent=1))
        print(f"Uranium: {len(u['series'])} years, latest {u['series'][-1]}")
    except Exception as e:
        ok = False
        print("Uranium failed, keeping previous file:", e, file=sys.stderr)
    try:
        e = eurostat()
        e["generated"] = now
        (OUT / "eurostat.json").write_text(json.dumps(e, separators=(",", ":")))
        print(f"Eurostat: dependency to {e['dependency']['years'][-1]}, import prices to {e['import_prices']['latest']}, "
              f"{len(e['import_prices']['countries'])} countries")
    except Exception as e:
        ok = False
        print("Eurostat failed, keeping previous file:", e, file=sys.stderr)
    try:
        pm = power_mix()
        pm["generated"] = now
        (OUT / "power_mix.json").write_text(json.dumps(pm, separators=(",", ":")))
        print("Power mix: " + ", ".join(f"{g} {c['from']}..{c['to']}" for g, c in pm["countries"].items()))
    except Exception as e:
        ok = False
        print("Power mix failed, keeping previous file:", e, file=sys.stderr)
    try:
        fx = ecb_fx()
        fx["generated"] = now
        (OUT / "fx.json").write_text(json.dumps(fx, separators=(",", ":")))
        print(f"ECB FX: daily to {fx['daily'][-1]}, monthly to {fx['monthly'][-1]}, annual to {fx['annual'][-1]}")
    except Exception as e:
        ok = False
        print("ECB exchange rates failed, keeping previous file:", e, file=sys.stderr)
    if not ok and not any(OUT.glob("*.json")):
        sys.exit(1)


if __name__ == "__main__":
    main()
