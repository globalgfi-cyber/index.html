"""Build open energy-market datasets for the GFI Energy Market Data page.

Sources (U.S. Energy Information Administration - public domain, no API key needed):
  Oil      - WTI (RWTC) and Brent (RBRTE) spot prices, daily and monthly, USD/barrel
  Uranium  - Uranium Marketing Annual Report, Table S1b: weighted-average price of uranium
             purchased by owners/operators of U.S. civilian nuclear reactors, USD/lb U3O8e

Eurostat (re-use authorised, also commercially, with source acknowledgement; Commission Decision 2011/833/EU):
  Energy import dependency (nrg_ind_id), % by fuel, EU-27 countries, annual
  Crude oil import prices (nrg_ti_coifpm), CIF average USD/barrel, monthly

European Central Bank (free use with the ECB cited as source; modifications must be stated):
  USD/EUR reference rates, daily, monthly and annual averages - used to show prices in euros

Writes data/markets/oil.json, data/markets/uranium.json, data/markets/eurostat.json and data/markets/fx.json.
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
