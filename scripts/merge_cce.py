import os

import geopandas as gpd
import numpy as np
import pandas as pd
import pyreadr

# ==============================================================================
# 1. FILE PATHS  
# ==============================================================================

BASE = "H:/CCEs"
UTCI_PATH = f"{BASE}/UTCI_WBGT_2000_2024.csv"
TC_PATH = f"{BASE}/TCs_CONUS.csv"
SMOKE_PATH = f"{BASE}/smoke_pm25_county_day_2006_2024.csv"
HISTORICAL_PATH = f"{BASE}/Historical_filtered_2000_2024_CONUS.csv"
DROUGHT_PATH = f"{BASE}/CCEs/USDM_CONUS_2000_2024/usdm_county_day_conus_2000_2024.rds"
TORNADO_PATH = f"{BASE}/Tornadoes_CONUS_2000_2024.rds"
COVARIATE_PATH = f"{BASE}/Census/County_Covariates_CONUS.rds"
COUNTY_SHAPEFILE = f"{BASE}/Shapefiles/US_Counties_2020/US_Counties_2020_CONUS.shp"
OUTPUT_PARQUET = f"{BASE}/CCE_merged_county_day.parquet"

START_DATE = pd.Timestamp("2000-01-01")
END_DATE = pd.Timestamp("2024-12-31")


# ==============================================================================
# 2. HELPER FUNCTIONS
# ==============================================================================

def standardize_fips(x):
    """Any FIPS spelling (1001, "1001", " 1001", "01001") -> "01001".
    Same as R's sprintf("%05d", as.integer(trimws(as.character(x))))."""
    as_int = pd.to_numeric(pd.Series(x).astype(str).str.strip(), errors="coerce").astype("Int64")
    return as_int.map(lambda v: f"{v:05d}" if pd.notna(v) else None)


POSSIBLE_FIPS = ["fips", "FIPS", "GEOID", "geoid", "county_fips", "COUNTYFP"]
POSSIBLE_DATE = ["Date", "date", "day_specific", "day", "DATE"]


def standardize_county_day(df, name="dataset"):
    """Rename the FIPS-like and date-like columns to 'fips' and 'Date' and clean them."""
    fips_col = next((c for c in POSSIBLE_FIPS if c in df.columns), None)
    if fips_col is None:
        raise ValueError(f"No FIPS-like column found in {name}")
    date_col = next((c for c in POSSIBLE_DATE if c in df.columns), None)
    if date_col is None:
        raise ValueError(f"No Date-like column found in {name}")
    df = df.rename(columns={fips_col: "fips", date_col: "Date"})
    df["fips"] = standardize_fips(df["fips"]).to_numpy()
    df["Date"] = pd.to_datetime(df["Date"]).dt.normalize()
    return df


def read_rds(path):
    """Read a data frame saved with saveRDS (whole file; fine for small/medium files)."""
    return next(iter(pyreadr.read_r(path).values()))


def restrict(df, conus_fips):
    """Keep CONUS counties and 2000–2024 only."""
    keep = df["fips"].isin(conus_fips) & df["Date"].between(START_DATE, END_DATE)
    return df.loc[keep].reset_index(drop=True)


def main():
    # ==========================================================================
    # 3. LOAD 2020 CONUS COUNTY GEOGRAPHY
    # ==========================================================================
    counties = gpd.read_file(COUNTY_SHAPEFILE, ignore_geometry=True)
    counties["GEOID"] = standardize_fips(counties["GEOID"]).to_numpy()
    conus_fips = set(counties["GEOID"].dropna().unique())
    print("2020 CONUS counties:", len(conus_fips))

    # ==========================================================================
    # 4. LOAD ENVIRONMENTAL EXPOSURE DATA
    # 5. STANDARDIZE COUNTY-DAY IDENTIFIERS
    # 6. RESTRICT ALL EXPOSURES TO CONUS + 2000-2024
    # ==========================================================================
    # FIPS is read as text so leading zeros survive ("01001", not 1001).
    as_text = {c: str for c in POSSIBLE_FIPS}
    sources = {
        "UTCI_WBGT": pd.read_csv(UTCI_PATH, dtype=as_text),
        "TCs": pd.read_csv(TC_PATH, dtype=as_text),
        "Smoke_PM25": pd.read_csv(SMOKE_PATH, dtype=as_text),
        "Historical": pd.read_csv(HISTORICAL_PATH, dtype=as_text),
        "Drought": read_rds(DROUGHT_PATH),
        "Tornadoes": read_rds(TORNADO_PATH),
    }
    for name in sources:
        sources[name] = restrict(standardize_county_day(sources[name], name), conus_fips)
        print(f"  {name}: {len(sources[name]):,} rows")

    # ==========================================================================
    # 7. CLEAN DROUGHT DATA
    # ==========================================================================
    sources["Drought"] = sources["Drought"].drop(columns=["usdm_week"], errors="ignore")

    # ==========================================================================
    # 8. COLLAPSE TROPICAL CYCLONES TO ONE ROW PER COUNTY-DAY
    #    A county-day can have several storm rows; a flag is 1 if ANY row has it.
    #    Note: as in the R script, tc_any is built from within_500km.
    # ==========================================================================
    tc_flags = ["within_hurr_force", "within_ts_force",
                "within_25mi", "within_50mi", "within_100mi", "within_250mi", "within_500mi",
                "within_25km", "within_50km", "within_100km", "within_250km", "within_500km"]
    tcs = sources["TCs"]
    is_one = tcs[tc_flags].eq(1)                      # True where the flag is 1 (NA -> False)
    is_one["tc_any"] = tcs["within_500km"].eq(1)
    is_one[["fips", "Date"]] = tcs[["fips", "Date"]]
    grouped = is_one.groupby(["fips", "Date"])
    collapsed = grouped[["tc_any"] + tc_flags].any().astype("int32")
    collapsed["n_tc_rows"] = grouped.size().astype("int32")
    sources["TCs"] = collapsed.reset_index()

    # ==========================================================================
    # 9. CHECK EXPOSURE DATA FOR DUPLICATE COUNTY-DAYS
    # ==========================================================================
    print("\n=== DUPLICATE COUNTY-DAY QC ===")
    for name, df in sources.items():
        dups = df.duplicated(["fips", "Date"], keep=False).sum()
        print(f"  {name:12s} duplicate county-day rows: {dups}")

    # ==========================================================================
    # 10. MERGE ENVIRONMENTAL EXPOSURES (full outer join, like merge(all = TRUE))
    # ==========================================================================
    order = ["UTCI_WBGT", "TCs", "Smoke_PM25", "Historical", "Drought", "Tornadoes"]
    merged = sources[order[0]]
    for name in order[1:]:
        merged = merged.merge(sources[name], on=["fips", "Date"], how="outer")
        sources[name] = None                          # free memory as we go
    merged = merged.sort_values(["fips", "Date"]).reset_index(drop=True)

    # ==========================================================================
    # 11. SET ABSENT SPARSE EVENT EXPOSURES TO ZERO
    #     TC and tornado files only have rows when an event happened, so a
    #     missing value after the merge means "no event", not "no data".
    # ==========================================================================
    for col in ["tc_any"] + tc_flags + ["n_tc_rows"]:
        merged[col] = merged[col].fillna(0).astype("int32")
    if "tornadoes_per_km2" in merged:
        merged["tornadoes_per_km2"] = merged["tornadoes_per_km2"].fillna(0.0)

    # ==========================================================================
    # 12–14. LOAD, STANDARDIZE AND CHECK COUNTY COVARIATES
    #        (2024 ACS county covariates + 2023 LACE air-conditioning)
    # ==========================================================================
    cov = read_rds(COVARIATE_PATH)
    cov["fips"] = standardize_fips(cov["fips"]).to_numpy()
    cov = cov[cov["fips"].isin(conus_fips)]
    print("\n=== COUNTY COVARIATE QC ===")
    print("  Counties:", cov["fips"].nunique())
    print("  Duplicate FIPS:", int(cov["fips"].duplicated().sum()))
    if "ac_pct" in cov:
        print("  Counties missing AC percent:", int(cov["ac_pct"].isna().sum()))
    if "total_population" in cov:
        print("  Counties missing ACS population:", int(cov["total_population"].isna().sum()))

    # ==========================================================================
    # 15. MERGE COUNTY COVARIATES ONTO THE COUNTY-DAY PANEL (left join)
    # 16. RESTRICT FINAL DATASET TO 2020 CONUS FIPS + 2000-2024
    # ==========================================================================
    merged = merged.merge(cov, on="fips", how="left")
    merged = restrict(merged, conus_fips)

    # ==========================================================================
    # 19. ORDER FINAL VARIABLES: identifiers, exposures, then covariates
    # ==========================================================================
    exposure_vars = [
        "wbgt_meanC", "utci_meanC",
        "tc_any", "within_hurr_force", "within_ts_force",
        "within_25mi", "within_50mi", "within_100mi", "within_250mi", "within_500mi",
        "within_25km", "within_50km", "within_100km", "within_250km", "within_500km",
        "n_tc_rows",
        "smoke_pm25",
        "historical_heatday_90th", "historical_heatwave_90th_2day", "historical_heatwave_90th_3day",
        "historical_heatday_95th", "historical_heatwave_95th_2day", "historical_heatwave_95th_3day",
        "historical_heatday_99th", "historical_heatwave_99th_2day", "historical_heatwave_99th_3day",
        "historical_coldday_1th", "historical_coldwave_1th_2day", "historical_coldwave_1th_3day",
        "historical_coldday_5th", "historical_coldwave_5th_2day", "historical_coldwave_5th_3day",
        "historical_coldday_10th", "historical_coldwave_10th_2day", "historical_coldwave_10th_3day",
        "max_drought_level", "drought_any_d0plus", "drought_any_d1plus", "drought_severe_d2plus",
        "drought_extreme_d3plus", "drought_exceptional_d4",
        "any_drought_binary", "severe_drought_binary", "extreme_drought_binary",
        "tornadoes_per_km2",
    ]
    exposure_vars = [c for c in exposure_vars if c in merged.columns]
    covariate_vars = [c for c in merged.columns if c not in ["fips", "Date"] + exposure_vars]
    merged = merged[["fips", "Date"] + exposure_vars + covariate_vars]

    # ==========================================================================
    # 20. FINAL QC
    # ==========================================================================
    print("\n============================================")
    print("FINAL MASTER DATASET QC")
    print("============================================")
    print("Rows:", f"{len(merged):,}")
    print("Unique counties:", merged["fips"].nunique())
    print("Date range:", merged["Date"].min().date(), "to", merged["Date"].max().date())
    print("Invalid FIPS:", int((~merged["fips"].astype(str).str.fullmatch(r"\d{5}")).sum()))
    print("Duplicate county-days:", int(merged.duplicated(["fips", "Date"]).sum()))
    if "ac_pct" in merged:
        print("County-days missing AC:", int(merged["ac_pct"].isna().sum()))
    if "total_population" in merged:
        print("County-days missing ACS population:", int(merged["total_population"].isna().sum()))
    print("\n=== FINAL VARIABLES ===")
    print(list(merged.columns))

    # ==========================================================================
    # 22. SAVE MASTER DATASET (Parquet; dates stay dates, FIPS stays text)
    # ==========================================================================
    merged["Date"] = merged["Date"].dt.date
    merged.to_parquet(OUTPUT_PARQUET, index=False)
    print("\nMASTER CCE DATASET SAVED:", OUTPUT_PARQUET)


if __name__ == "__main__":
    main()
