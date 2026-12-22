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
# WTI and Brent spot prices are credited to a private data provider. Keep False until the EIA confirms they may be redistributed.
PUBLISH_OIL = False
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


# Bio-waste and packaging page. Eurostat allows commercial re-use only for EU, EFTA and official candidate countries,
# so the country lists are limited to those (e.g. Kosovo and the UK are left out).
WASTE_GEOS = EU27 + ["IS", "LI", "NO", "CH", "AL", "BA", "GE", "MD", "ME", "MK", "RS", "TR", "UA"]
WASTE_OPS = {"GEN": "generated", "RCY_M": "recycling", "RCY_C_D": "compost", "DSP_I_RCV_E": "incineration",
             "DSP_L_OTH": "landfill"}
FOOD_SECTORS = [("HH", "Households"), ("I55_I56_N-S_FOOD", "Restaurants and food services"),
                ("G46_G47_FOOD", "Retail and distribution"), ("C10_C11", "Food manufacturing"),
                ("A01_A03_FOOD", "Primary production")]
COMEXT = "https://ec.europa.eu/eurostat/api/comext/dissemination/statistics/1.0/data/DS-045409?format=JSON&lang=EN&{q}"
BAG_CODES = {"392321": "Polyethylene sacks and bags", "392329": "Sacks and bags of other plastics"}


def _series(d, keys, val, geos, **fix):
    names = d["dimension"]["geo"]["category"]["label"]
    years = keys["time"]
    out = {}
    for g in geos:
        if g not in names:
            continue
        v = [val(geo=g, time=y, **fix) for y in years]
        if any(x is not None for x in v):
            out[g] = v
    return [int(y) for y in years], out, names


def _comext(q: str):
    d = json.loads(get(COMEXT.format(q=q)))
    if "error" in d and d["error"]:
        raise RuntimeError(f"Comext: {d['error']}")
    return d


def waste() -> dict:
    geos = ["EU27_2020"] + WASTE_GEOS
    gq = "&".join(f"geo={g}" for g in geos)
    names = {}

    # municipal waste by treatment, kg per person
    q = gq + "&unit=KG_HAB&" + "&".join(f"wst_oper={o}" for o in WASTE_OPS) + "&sinceTimePeriod=2000"
    d, keys, val = jsonstat("env_wasmun", q)
    mun = {}
    for code, key in WASTE_OPS.items():
        years, ser, nm = _series(d, keys, val, geos, freq="A", unit="KG_HAB", wst_oper=code)
        mun[key] = ser
        names.update(nm)
    if "EU27_2020" not in mun["compost"]:
        raise RuntimeError("no EU composting values")
    municipal = {"dataset": "env_wasmun", "updated": d.get("updated"), "years": years, "kg_per_person": mun}

    # food waste by sector, kg per person
    q = gq + "&unit=KG_HAB&" + "&".join(f"nace_r2={s}" for s, _ in FOOD_SECTORS + [("TOT", "")])
    d, keys, val = jsonstat("env_wasfw", q)
    fw = {}
    for code, _ in FOOD_SECTORS + [("TOT", "Total")]:
        fyears, ser, nm = _series(d, keys, val, geos, freq="A", unit="KG_HAB", nace_r2=code,
                                  wst_oper="COL", waste="W091_092_101_FD")
        fw[code] = ser
        names.update(nm)
    food = {"dataset": "env_wasfw", "updated": d.get("updated"), "years": fyears, "sectors": FOOD_SECTORS,
            "kg_per_person": fw}

    # lightweight plastic carrier bags (< 50 microns), bags per person
    d, keys, val = jsonstat("env_waspcb", gq + "&unit=NR_HAB&thickness=MCM_LT50")
    byears, bser, nm = _series(d, keys, val, geos, freq="A", unit="NR_HAB", thickness="MCM_LT50")
    names.update(nm)
    bags = {"dataset": "env_waspcb", "updated": d.get("updated"), "years": byears, "per_person": bser, "target": 40,
            "target_note": "Directive (EU) 2015/720: no more than 40 lightweight bags per person a year by the end of 2025."}

    # plastic packaging: recycling rate and waste generated
    d, keys, val = jsonstat("env_waspac", gq + "&waste=W150102&wst_oper=RCY&wst_oper=GEN&unit=PC&unit=KG_HAB&sinceTimePeriod=2005")
    pyears, rate, nm = _series(d, keys, val, geos, freq="A", waste="W150102", wst_oper="RCY", unit="PC")
    _, gen, _ = _series(d, keys, val, geos, freq="A", waste="W150102", wst_oper="GEN", unit="KG_HAB")
    _, rkg, _ = _series(d, keys, val, geos, freq="A", waste="W150102", wst_oper="RCY", unit="KG_HAB")
    names.update(nm)
    pack = {"dataset": "env_waspac", "updated": d.get("updated"), "years": pyears, "recycling_rate": rate,
            "generated_kg": gen, "recycled_kg": rkg, "target": 50,
            "target_note": "Directive (EU) 2018/852: at least 50 % of plastic packaging waste recycled by the end of 2025, 55 % by 2030."}

    # all plastic waste (every sector and households): treatment in the country, and waste generated per person
    fate_ops = {"RCV_R": "recycled", "RCV_E": "energy", "DSP_I": "incinerated", "DSP_L_OTH": "landfill", "RCV_B": "backfill"}
    d, keys, val = jsonstat("env_wastrt", gq + "&waste=W074&unit=T&hazard=HAZ_NHAZ")
    fyrs = [int(y) for y in keys["time"]]
    fate = {}
    for code in ["TRT"] + list(fate_ops):
        _, ser, nm = _series(d, keys, val, geos, freq="A", waste="W074", unit="T", hazard="HAZ_NHAZ", wst_oper=code)
        fate[fate_ops.get(code, "treated")] = ser
        names.update(nm)
    d2, keys2, val2 = jsonstat("env_wasgen", gq + "&waste=W074&unit=KG_HAB&unit=T&hazard=HAZ_NHAZ&nace_r2=TOTAL_HH")
    gyrs, gser, nm = _series(d2, keys2, val2, geos, freq="A", waste="W074", unit="KG_HAB", hazard="HAZ_NHAZ", nace_r2="TOTAL_HH")
    _, gton, _ = _series(d2, keys2, val2, geos, freq="A", waste="W074", unit="T", hazard="HAZ_NHAZ", nace_r2="TOTAL_HH")
    names.update(nm)
    if "EU27_2020" not in fate["treated"]:
        raise RuntimeError("no EU plastic waste treatment values")
    plastic = {"datasets": ["env_wastrt", "env_wasgen"], "updated": d.get("updated"), "years": fyrs, "tonnes": fate,
               "gen_years": gyrs, "generated_kg": gser, "generated_t": gton,
               "note": "Separately collected plastic waste from all sectors and households (waste category W074). Plastic "
                       "in mixed household waste is counted in other categories. Treatment covers waste treated in the "
                       "country, including imported waste; waste exported for treatment is not included."}

    # EU imports of plastic sacks and bags from outside the EU (EU as declaring area, HS 6-digit)
    this_year = dt.date.today().year
    pq = "reporter=EU27_2020&flow=1&freq=A&" + "&".join(f"product={c}" for c in BAG_CODES)
    t = _comext(pq + "&partner=EXT_EU27_2020&indicators=VALUE_IN_EUROS&indicators=QUANTITY_IN_100KG&sinceTimePeriod=2012")
    tk = {k: sorted(t["dimension"][k]["category"]["index"], key=t["dimension"][k]["category"]["index"].get) for k in t["id"]}
    def tval(**kw):
        pos = 0
        for k, n in zip(t["id"], t["size"]):
            pos = pos * n + (t["dimension"][k]["category"]["index"][kw[k]] if k in kw else 0)
        return t["value"].get(str(pos))
    tyears = [y for y in tk["time"] if int(y) < this_year]
    total = {c: {"value_eur": [tval(product=c, indicators="VALUE_IN_EUROS", time=y) for y in tyears],
                 "tonnes": [None if (x := tval(product=c, indicators="QUANTITY_IN_100KG", time=y)) is None else round(x / 10)
                            for y in tyears]} for c in BAG_CODES}
    last = tyears[-1]
    partners = {}
    for c in BAG_CODES:
        p = _comext(f"reporter=EU27_2020&flow=1&freq=A&product={c}&indicators=VALUE_IN_EUROS&time={last}")
        cat = p["dimension"]["partner"]["category"]
        inv = {v: k for k, v in cat["index"].items()}
        rows = [(inv[int(k)], v) for k, v in p["value"].items()]
        intra = set(EU27) | {"GR", "EU", "EA"}  # Comext codes Greece as GR
        rows = [(k, v) for k, v in rows if "_" not in k and k not in intra and not k.startswith("Q") and v]
        rows.sort(key=lambda r: -r[1])
        partners[c] = [[k, re.sub(r"\s*\(.*\)$", "", cat["label"][k]), round(v)] for k, v in rows[:40]]
    if not any(total["392321"]["value_eur"]):
        raise RuntimeError("no bag import values")
    trade = {"dataset": "DS-045409", "updated": t.get("updated"), "years": [int(y) for y in tyears], "codes": BAG_CODES,
             "imports": total, "partners_year": int(last), "partners": partners,
             "note": "Imports into the EU from outside the EU, as declared by EU member states. Compostable bags have no "
                     "customs code of their own; most fall under 'other plastics' (HS 3923 29) together with other bags."}

    keep = set(geos)
    names = {g: ("EU-27" if g == "EU27_2020" else re.sub(r"\s*\(.*\)$", "", n)) for g, n in names.items() if g in keep}
    return {"names": names, "municipal": municipal, "food": food, "bags": bags, "packaging": pack, "plastic": plastic, "trade": trade,
            "source": {"name": "Eurostat", "url": "https://ec.europa.eu/eurostat/data/database", **ES_LICENCE,
                       "acknowledgement": "Source: Eurostat",
                       "changes": "Countries selected, values rounded and charted by GFI. Only EU, EFTA and candidate "
                                  "countries are shown, as Eurostat's re-use policy requires for commercial use."}}


WAW_PAGE = "https://datacatalog.worldbank.org/search/dataset/0039597/what-a-waste-global-database"
WAW_FILE = ("https://datacatalogfiles.worldbank.org/ddh-published/0039597/DR0095901/"
            "What_a_Waste_3.0_COUNTRY_Dataset_&_Codebook.xlsx")
WAW_REGIONS = {"E. Asia & Pacific": "East Asia & Pacific", "Eur. & Cent. Asia": "Europe & Central Asia",
               "L. Amer. & the Caribbean": "Latin America & Caribbean", "Mid. East & N. Africa": "Middle East & North Africa",
               "N. Amer.": "North America", "S. Asia": "South Asia", "Sub-Saharan Africa": "Sub-Saharan Africa"}
# composition and treatment groups (fractions of municipal solid waste by weight)
WAW_COMP = [("food", "Food and organic", ["food_organic_waste"]), ("green", "Garden waste", ["yard_garden_green_waste"]),
            ("paper", "Paper and cardboard", ["paper_cardboard"]), ("plastic", "Plastic", ["plastic"]),
            ("glass", "Glass", ["glass"]), ("metal", "Metal", ["metal"])]
WAW_TREAT = [("recycling", "Recycling", ["recycling"]), ("compost", "Composting and digestion", ["compost", "anaerobic_digestion"]),
             ("incineration", "Incineration", ["incineration", "rdf"]),
             ("landfill", "Landfill", ["sanitary_landfill_landfill_gas_system", "controlled_landfill", "landfill_unspecified"]),
             ("dump", "Open dump", ["open_dumpsite"]), ("other", "Other treatment", ["mbt", "other"])]


def global_waste() -> dict:
    """World Bank What a Waste 3.0, country level (CC BY 4.0)."""
    wb = openpyxl.load_workbook(io.BytesIO(get(WAW_FILE)), read_only=True, data_only=True)
    rows = list(wb["Country dataset"].iter_rows(values_only=True))
    keys = [k.strip() if isinstance(k, str) else k for k in rows[1]]  # second row holds the machine names
    col = {k: i for i, k in enumerate(keys) if k}
    years = {}  # (iso3, measurement) -> year of the measurement
    for r in wb["Codebook"].iter_rows(min_row=2, values_only=True):
        if r and r[1] and r[3] and isinstance(r[8], (int, float)):
            years[(r[1], r[3])] = int(r[8])

    def num(r, k):
        v = r[col[k]] if k in col else None
        return float(v) if isinstance(v, (int, float)) else None

    def year_of(iso, prefix, names):
        ys = [years.get((iso, prefix + n + "_percent")) for n in names]
        ys = [y for y in ys if y]
        return max(ys) if ys else None

    countries = {}
    for r in rows[2:]:
        iso = r[col["iso3c"]]
        if not iso or r[col["region_id"]] not in WAW_REGIONS:
            continue
        c = {"name": str(r[col["country_name"]]).strip(), "region": WAW_REGIONS[r[col["region_id"]]]}
        for y in (2022, 2030, 2050):
            t = num(r, f"msw_total_msw_generated_tonnes_year_projected_{y}")
            kg = num(r, f"msw_total_msw_generated_kg_per_cap_per_day_projected_{y}")
            if t is not None:
                c[f"t{y}"] = round(t)
            if kg is not None:
                c[f"kg{y}"] = round(kg * 365, 1)  # kg per person a year
        comp = {g: sum(num(r, f"composition_msw_{n}_percent") or 0 for n in ns) for g, _, ns in WAW_COMP}
        if any(num(r, f"composition_msw_{n}_percent") is not None for _, _, ns in WAW_COMP for n in ns):
            c["comp"] = {g: round(v * 100, 1) for g, v in comp.items()}
            c["comp_year"] = year_of(iso, "composition_msw_", ["food_organic_waste", "plastic", "paper_cardboard"])
        tr = {g: sum(num(r, f"waste_treatment_{n}_percent") or 0 for n in ns) for g, _, ns in WAW_TREAT}
        if any(num(r, f"waste_treatment_{n}_percent") is not None for _, _, ns in WAW_TREAT for n in ns):
            c["treat"] = {g: round(v * 100, 1) for g, v in tr.items()}
            c["treat_year"] = year_of(iso, "waste_treatment_", [n for _, _, ns in WAW_TREAT for n in ns])
        epr = r[col["epr_(1)_packaging"]] if "epr_(1)_packaging" in col else None
        drs = r[col["drs_operational_status"]] if "drs_operational_status" in col else None
        c["epr_packaging"] = epr == "Yes"
        c["drs"] = drs if isinstance(drs, str) else None
        countries[iso] = c
    if len(countries) < 150 or sum(1 for c in countries.values() if "t2022" in c) < 150:
        raise RuntimeError("too few countries in What a Waste data")
    return {"countries": countries, "regions": sorted(set(WAW_REGIONS.values())),
            "composition_groups": [[g, n] for g, n, _ in WAW_COMP], "treatment_groups": [[g, n] for g, n, _ in WAW_TREAT],
            "note": "Waste generated is the World Bank's estimate for 2022 (and projections for 2030 and 2050), so all "
                    "countries share the same year. Composition and treatment shares come from each country's latest "
                    "measurement; the year is shown with each value.",
            "source": {"name": "World Bank, What a Waste 3.0 Global Database (country level)", "url": WAW_PAGE,
                       "licence": "Creative Commons Attribution 4.0 (CC BY 4.0)",
                       "licence_url": "https://creativecommons.org/licenses/by/4.0/",
                       "citation": "Cook, E., Ionkova, K., Bhada-Tata, P., Yadav, S. and Van Woerden, F. 2026. What a Waste 3.0: "
                                   "Global Snapshot of Solid Waste Management Toward Circularity until 2050. Country dataset. "
                                   "Washington, DC: World Bank Group.",
                       "changes": "Categories grouped, units converted to kg per person a year, regional averages calculated by GFI."}}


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


def plain(o):
    """Removes < and > from every text in the data. The waste page puts names into HTML."""
    if isinstance(o, str):
        return o.replace("<", "").replace(">", "")
    if isinstance(o, list):
        return [plain(x) for x in o]
    if isinstance(o, dict):
        return {plain(k): plain(v) for k, v in o.items()}
    return o


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    ok = True
    if PUBLISH_OIL:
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
    else:
        (OUT / "oil.json").unlink(missing_ok=True)  # also removes the copy restored from the previous run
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
        w = plain(waste())
        w["generated"] = now
        (OUT / "waste.json").write_text(json.dumps(w, separators=(",", ":")))
        print(f"Waste: municipal to {w['municipal']['years'][-1]}, bags to {w['bags']['years'][-1]}, "
              f"packaging to {w['packaging']['years'][-1]}, trade to {w['trade']['years'][-1]}")
    except Exception as e:
        ok = False
        print("Waste failed, keeping previous file:", e, file=sys.stderr)
    try:
        gw = plain(global_waste())
        gw["generated"] = now
        (OUT / "global_waste.json").write_text(json.dumps(gw, separators=(",", ":")))
        print(f"Global waste (World Bank): {len(gw['countries'])} countries")
    except Exception as e:
        ok = False
        print("Global waste failed, keeping previous file:", e, file=sys.stderr)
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
