"""
export_for_web.py — build the CCE Exposure Explorer's data files from the
merged county-day dataset.

    CCE_merged_county_day.parquet (or .rds)     28.4M rows, one per county per day
            │
            ▼   this script: group and summarize with pandas
    site/data/cce_data.js        single-exposure maps and charts   (~2.7 MB)
    site/data/cce_compound.js    compound (overlap) maps           (~1.9 MB)

Run it from a terminal (or VS Code / PyCharm "Run"):

    python scripts/export_for_web.py --input "C:/path/CCE_merged_county_day.parquet"

By default the files go into this repo's data/ folder (next to index.html).
You can also edit INPUT_PATH below and just run `python scripts/export_for_web.py`.

Needs:  pip install pandas numpy pyarrow
(.rds input uses rds_reader.py, which sits next to this file.)
"""

import argparse
import itertools
import json
import os
import sys
import time

import numpy as np
import pandas as pd

# ------------------------------------------------------------------------------
# SETTINGS: edit these or pass --input / --out on the command line
# ------------------------------------------------------------------------------

HERE = os.path.dirname(os.path.abspath(__file__))
INPUT_PATH = "/Users/e_senvisky/Desktop/Exposure_Dataset/CCE_merged_county_day.parquet"
OUT_DIR = os.path.join(HERE, "..", "data")                      # the site's data/ folder

YEARS = list(range(2000, 2025))          # 2000..2024

# Exposures for the single-exposure view.
#   kind "days": the column is a 0/1 flag per day -> count days per year
#   kind "mean": the column is a measurement      -> average it
# To add one to the site: add a line here, re-run, then add matching entries to
# BUTTON_LABELS, RAMPS and NOTES at the top of main() in js/app.js.
VARS = [
    # key       dataset column                    kind    label                         unit     decimals
    ("heat",    "historical_heatwave_95th_2day",  "days", "Heatwave days",              "days",  0),
    ("cold",    "historical_coldwave_5th_2day",   "days", "Cold-wave days",             "days",  0),
    ("tc",      "within_250km",                   "days", "Tropical cyclone ≤250 km",   "days",  0),
    ("drought", "severe_drought_binary",          "days", "Severe drought (D2+) days",  "days",  0),
    ("wbgt",    "wbgt_meanC",                     "mean", "Mean WBGT",                  "°C",    1),
    ("utci",    "utci_meanC",                     "mean", "Mean UTCI",                  "°C",    1),
    ("smoke",   "smoke_pm25",                     "mean", "Mean smoke PM2.5",           "µg/m³", 2),
]

# Hazards for the compound view. Each gets a "bit" (1, 2, 4, 8, 16) so any
# combination of hazards on a day can be stored as one number (see section 4).
HAZARDS = [
    # key       dataset column                    label
    ("heat",    "historical_heatwave_95th_2day",  "Heatwave"),
    ("cold",    "historical_coldwave_5th_2day",   "Cold wave"),
    ("tc",      "within_250km",                   "Tropical cyclone"),
    ("drought", "severe_drought_binary",          "Severe drought"),
    ("smoke",   "smoke_pm25",                     "Smoke day"),
]
SMOKE_DAY_THRESHOLD = 10.0   # µg/m³ that counts as a "smoke day" — PLACEHOLDER, confirm with Caleb

COUNTY_INFO = ["NAME", "total_population", "ac_pct", "poverty_pct"]


# ------------------------------------------------------------------------------
# 1. LOAD only the columns we need
# ------------------------------------------------------------------------------

def load(path):
    columns = ["fips", "Date"]
    for c in [v[1] for v in VARS] + [h[1] for h in HAZARDS] + COUNTY_INFO:
        if c not in columns:
            columns.append(c)

    print(f"Reading {len(columns)} of the dataset's columns from {path}")
    if path.lower().endswith(".parquet"):
        import pyarrow.parquet as pq
        # read_dictionary stores repeated text (fips, county names) compactly
        table = pq.read_table(path, columns=columns, read_dictionary=["fips", "NAME"])
        # self_destruct frees each Arrow column as it's converted, so the data
        # isn't held twice (once by Arrow, once by pandas) at the peak.
        df = table.to_pandas(self_destruct=True, split_blocks=True)
        del table
    elif path.lower().endswith(".rds"):
        sys.path.insert(0, HERE)
        from rds_reader import read_rds_columns
        df = read_rds_columns(path, columns)
    else:
        raise ValueError("Input must be a .parquet or .rds file.")

    # Make the identifiers consistent no matter how they were stored:
    # FIPS as 5-character text ("01001", never 1001) and Date as a real date.
    df["fips"] = clean_fips(df["fips"])
    dates = pd.to_datetime(df.pop("Date"))
    df["year"] = dates.dt.year.astype("int16")
    df["month"] = dates.dt.month.astype("int8")
    del dates

    outside = ~df["year"].between(YEARS[0], YEARS[-1])
    if outside.any():                     # only copy the table if there's something to drop
        df = df[~outside].reset_index(drop=True)
    print(f"  {len(df):,} rows, {df['fips'].nunique():,} counties")
    return df


def clean_fips(fips):
    """Standardize FIPS codes to 5-character text, e.g. 1001 or " 1001" -> "01001".

    Memory matters here: there are 28 million rows but only ~3,100 distinct codes.
    So we store FIPS as a pandas "category" (each row holds a small number pointing
    into a list of unique codes) and clean only that short list, never 28M strings.
    """
    cat = fips if isinstance(fips.dtype, pd.CategoricalDtype) else fips.astype("category")
    cleaned = [str(c).strip().split(".")[0].zfill(5) for c in cat.cat.categories]
    # Two spellings of one code (" 1001" and "01001") must become one category.
    unique, new_code = np.unique(cleaned, return_inverse=True)
    codes = cat.cat.codes.to_numpy()
    return pd.Series(pd.Categorical.from_codes(np.where(codes >= 0, new_code[codes], -1), categories=unique),
                     index=fips.index)


# ------------------------------------------------------------------------------
# Helping Hands
# ------------------------------------------------------------------------------

def to_float(series):
    """Any numeric column (including pandas' nullable Int types) -> float64, NaN = missing."""
    return pd.to_numeric(series, errors="coerce").astype("float64")


def clean(values, decimals):
    """Round, and turn NaN into None so it becomes `null` in JSON."""
    out = []
    for v in values:
        if v is None or (isinstance(v, float) and np.isnan(v)):
            out.append(None)
        else:
            r = round(float(v), decimals)
            out.append(int(r) if decimals == 0 else r)
    return out


def write_js(path, variable, obj, note):
    # A .js file that sets one global variable. The page loads it with a
    # <script> tag, which works even when index.html is opened from disk.
    text = json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"// Generated by export_for_web.py ({note})\n")
        f.write(f"window.{variable} = {text};\n")
    print(f"Wrote {path} ({os.path.getsize(path) / 1e6:.1f} MB)")


# ------------------------------------------------------------------------------
# 2. SINGLE-EXPOSURE DATA  ->  cce_data.js
# ------------------------------------------------------------------------------

def build_single(df, fips_list):
    county, national, monthly = {}, {}, {}

    for key, col, kind, label, unit, decimals in VARS:
        print(f"Summarising {key}")
        x = to_float(df[col])
        groups = pd.DataFrame({"fips": df["fips"], "year": df["year"], "month": df["month"], "x": x})

        # County x year. "count" = days with data, so a county-year with no
        # data at all becomes NaN (null) instead of a misleading 0.
        cy = groups.groupby(["fips", "year"], observed=True)["x"]
        if kind == "days":
            stats = cy.agg(["sum", "count"])
            values = stats["sum"].where(stats["count"] > 0)
        else:
            values = cy.mean()

        # Long (one row per county-year) -> wide (one row per county, a column per year)
        wide = values.unstack("year").reindex(index=fips_list, columns=YEARS)
        county[key] = [clean(row, decimals) for row in wide.to_numpy()]

        # National, by year and by month. For day flags the mean of 0/1 values
        # x 100 is the percent of county-days with the hazard.
        scale = 100 if kind == "days" else 1
        by_year = groups.groupby("year")["x"].mean().reindex(YEARS) * scale
        by_month = groups.groupby("month")["x"].mean().reindex(range(1, 13)) * scale
        national[key] = clean(by_year, 3)
        monthly[key] = clean(by_month, 3)

    # County facts are the same on every row, so take the first value per county.
    info = df.groupby("fips", observed=True)[COUNTY_INFO].first().reindex(fips_list)

    return {
        "years": YEARS,
        "vars": [{"key": k, "col": c, "kind": kd, "label": l, "unit": u} for k, c, kd, l, u, _ in VARS],
        "county": county,
        "national": national,
        "monthly": monthly,
        "fips": fips_list,
        "name": [None if pd.isna(n) else str(n) for n in info["NAME"]],
        "pop": clean(to_float(info["total_population"]), 0),
        "ac": clean(to_float(info["ac_pct"]), 1),
        "pov": clean(to_float(info["poverty_pct"]), 1),
    }


# ------------------------------------------------------------------------------
# 3. COMPOUND DATA  ->  cce_compound.js
#
#    Each hazard has a bit: heat 1, cold 2, tc 4, drought 8, smoke 16.
#    For every county-day, add up the bits of the hazards that happened. The
#    total (the "mask") records the whole combination: 5 = heat (1) + tc (4).
#    Then count days per county, year and mask. The website answers any
#    selection from those counts:
#      same day  -> days whose mask contains ALL selected bits
#      same year -> each selected hazard has at least one day that year
# ------------------------------------------------------------------------------

def build_compound(df, fips_list):
    print("Building compound data")
    n = len(df)
    mask = np.zeros(n, np.int16)       # which hazards happened that day
    avail = np.zeros(n, np.int16)      # which hazards have data that day (not missing)

    for i, (key, col, label) in enumerate(HAZARDS):
        bit = 1 << i                    # 1, 2, 4, 8, 16
        x = to_float(df[col]).to_numpy()
        has_data = ~np.isnan(x)
        if key == "smoke":
            happened = has_data & (x >= SMOKE_DAY_THRESHOLD)
        else:
            happened = has_data & (x == 1)
        mask += bit * happened
        avail += bit * has_data

    days = pd.DataFrame({"fips": df["fips"].to_numpy(), "year": df["year"].to_numpy(),
                         "month": df["month"].to_numpy(), "mask": mask, "avail": avail})

    # Days per county, year and mask (mask 0 = no hazard; left out to save space)
    counts = (days[days["mask"] > 0]
              .groupby(["fips", "year", "mask"], observed=True).size()
              .reset_index(name="n"))
    row_of = {f: i for i, f in enumerate(fips_list)}
    county = [[[] for _ in YEARS] for _ in fips_list]
    for (f, y), grp in counts.groupby(["fips", "year"], observed=True):
        flat = np.column_stack([grp["mask"], grp["n"]]).ravel()   # mask, days, mask, days, ...
        county[row_of[f]][y - YEARS[0]] = [int(v) for v in flat]

    # Which hazards have any data in each county-year (one bit per hazard)
    avail_bits = np.zeros((len(fips_list), len(YEARS)), np.int64)
    for i in range(len(HAZARDS)):
        bit_set = pd.Series((avail >> i) & 1)          # numpy does the bit math; pandas can't
        has = bit_set.groupby([days["fips"], days["year"]], observed=True).max()
        grid = has.unstack("year").reindex(index=fips_list, columns=YEARS).fillna(0).to_numpy()
        avail_bits += (grid.astype(np.int64) << i)

    # National counts by month (0 = Jan), availability and mask, for the seasonality chart
    mon = (days.assign(m=days["month"] - 1)
           .groupby(["m", "avail", "mask"]).size().reset_index(name="n"))

    return {
        "hazards": [{"key": k, "bit": 1 << i, "label": l} for i, (k, c, l) in enumerate(HAZARDS)],
        "smokeThreshold": SMOKE_DAY_THRESHOLD,
        "county": county,
        "avail": avail_bits.tolist(),
        "monthly": mon[["m", "avail", "mask", "n"]].astype(int).values.tolist(),
    }


# ------------------------------------------------------------------------------
# 4. RUN
# ------------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(description="Build the CCE Explorer's data files.")
    parser.add_argument("--input", default=INPUT_PATH, help="merged dataset (.parquet or .rds)")
    parser.add_argument("--out", default=OUT_DIR, help="the site's data/ folder")
    args = parser.parse_args()

    if not os.path.exists(args.input):
        sys.exit(f"Input file not found: {args.input}\nEdit INPUT_PATH or pass --input.")
    os.makedirs(args.out, exist_ok=True)
    start = time.time()

    df = load(args.input)
    fips_list = sorted(df["fips"].astype(str).unique())    # the fixed county order used everywhere

    write_js(os.path.join(args.out, "cce_data.js"), "CCE_DATA",
             build_single(df, fips_list), "single-exposure data")
    write_js(os.path.join(args.out, "cce_compound.js"), "CCE_COMPOUND",
             build_compound(df, fips_list), "Phase 1 compound data")

    print(f"Done in {time.time() - start:.0f} s")


if __name__ == "__main__":
    main()
