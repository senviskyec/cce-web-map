"""
visuals_cce.py — Python version of the lab's Visuals_CCEs.R (the
"CCE CONUS DESCRIPTIVE FIGURES" part, sections 0–12, plus the individual maps).

Reads the merged county-day dataset, runs the same QC checks and summaries,
and saves the same figures as PNG files with matplotlib and geopandas.

    python visuals_cce.py --input "C:/path/CCE_merged_county_day.parquet" --out figures

Needs: pip install pandas numpy pyarrow matplotlib geopandas
Input can be the Parquet or the .rds version (.rds uses rds_reader.py).

County boundaries: by default the 2020 Census cartographic county file is read
straight from the Census website (the same file R's tigris::counties(cb = TRUE,
year = 2020) downloads). Pass --counties with a local .shp or .zip to skip the
download, for example the lab's US_Counties_2020_CONUS.shp.
"""

import argparse
import os
import sys

import geopandas as gpd
import matplotlib

matplotlib.use("Agg")                    # draw to files; works without a screen
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
CENSUS_COUNTIES_2020 = "https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_county_500k.zip"
NOT_CONUS = ["02", "15", "60", "66", "69", "72", "78"]   # AK, HI, territories
COLUMNS = ["fips", "Date", "within_250km", "historical_heatwave_95th_2day",
           "historical_coldwave_5th_2day", "wbgt_meanC", "utci_meanC", "smoke_pm25"]


# ------------------------------------------------------------------------------
# Loading and small helpers
# ------------------------------------------------------------------------------

def load(path):
    if path.lower().endswith(".parquet"):
        df = pd.read_parquet(path, columns=COLUMNS)
    else:
        sys.path.insert(0, HERE)
        from rds_reader import read_rds_columns
        df = read_rds_columns(path, COLUMNS)
    return df


def flag(series):
    """0/1 column with missing values kept as <NA> (pandas nullable integer)."""
    return pd.to_numeric(series, errors="coerce").astype("Int8")


def pct(series):
    """100 * mean(x == 1, na.rm = TRUE): percent of non-missing rows equal to 1."""
    s = series.dropna()
    return 100 * s.eq(1).mean() if len(s) else np.nan


def days(series):
    """sum(x == 1, na.rm = TRUE): number of rows equal to 1."""
    return int(series.eq(1).sum())


def save(fig, out, name, dpi):
    path = os.path.join(out, name)
    fig.savefig(path, dpi=dpi, bbox_inches="tight")
    plt.close(fig)
    print("  saved", path)


def line_chart(data, title, subtitle, ylabel, xticks=None, xlabels=None, xlabel="Year"):
    """data: DataFrame whose index is the x axis and whose columns are the series."""
    fig, ax = plt.subplots(figsize=(9, 5.5))
    for col in data.columns:
        ax.plot(data.index, data[col], marker="o", markersize=3.5, linewidth=2, label=col)
    ax.set_title(f"{title}\n", loc="left", fontweight="bold")
    ax.text(0, 1.02, subtitle, transform=ax.transAxes, fontsize=10, color="0.35")
    ax.set_xlabel(xlabel)
    ax.set_ylabel(ylabel)
    if xticks is not None:
        ax.set_xticks(xticks, xlabels)
    ax.grid(alpha=0.3)
    ax.spines[["top", "right"]].set_visible(False)
    if len(data.columns) > 1:
        ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.14), ncol=len(data.columns), frameon=False)
    return fig


def county_map(ax, gdf, column, cmap, title=None, vmin=None, vmax=None):
    """Choropleth of the lower 48, like geom_sf + coord_sf(xlim, ylim) in R."""
    gdf.plot(column=column, ax=ax, cmap=cmap, vmin=vmin, vmax=vmax, linewidth=0,
             missing_kwds={"color": "0.9"})
    ax.set_xlim(-125, -66)
    ax.set_ylim(24, 50)
    ax.set_axis_off()
    if title:
        ax.set_title(title, fontweight="bold")


def single_map(gdf, column, cmap, legend, title, subtitle):
    fig, ax = plt.subplots(figsize=(11, 7))
    county_map(ax, gdf, column, cmap)
    ax.set_title(f"{title}\n{subtitle}", fontsize=13)
    values = gdf[column].dropna()
    sm = plt.cm.ScalarMappable(cmap=cmap, norm=plt.Normalize(values.min(), values.max()))
    fig.colorbar(sm, ax=ax, shrink=0.6, label=legend)
    return fig


def main():
    parser = argparse.ArgumentParser(description="CCE CONUS descriptive figures")
    parser.add_argument("--input", required=True, help="merged dataset (.parquet or .rds)")
    parser.add_argument("--counties", default=CENSUS_COUNTIES_2020, help="county boundaries (.shp/.zip/URL)")
    parser.add_argument("--out", default="figures", help="folder for the PNG files")
    parser.add_argument("--dpi", type=int, default=300)
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)

    df = load(args.input)

    # ==========================================================================
    # 0. FIX AND QC COUNTY FIPS  ("1001" or " 1001" -> "01001")
    #    Done on the ~3,100 unique codes, not 28M rows, to save memory.
    # ==========================================================================
    codes = df["fips"].astype("category")
    fixed = [f"{int(float(str(c).strip())):05d}" for c in codes.cat.categories]
    unique, new_code = np.unique(fixed, return_inverse=True)       # merge duplicate spellings
    old = codes.cat.codes.to_numpy()
    df["fips"] = pd.Categorical.from_codes(np.where(old >= 0, new_code[old], -1), categories=unique)
    cats = pd.Series(df["fips"].cat.categories)
    print("\n=== FIPS QC ===")
    print("Unique counties:", len(cats))
    print("FIPS values not exactly 5 characters:", int((cats.str.len() != 5).sum()))
    print("FIPS values containing non-numeric characters:", int((~cats.str.fullmatch(r"\d{5}")).sum()))
    print(list(cats[:30]))
    # County-days per county (fast on a category), then rolled up by state code
    per_county = df["fips"].value_counts()
    state_qc = per_county.groupby(per_county.index.astype(str).str[:2]).agg(counties="size", county_days="sum")
    print(state_qc.sort_index().to_string())

    # ==========================================================================
    # 1. CREATE ANALYSIS DATASET
    #    TC rows only existed on storm dates, so a missing TC value means "no
    #    storm" and becomes 0. Heat and cold keep their missing values.
    # ==========================================================================
    df["Date"] = pd.to_datetime(df["Date"])
    df["year"] = df["Date"].dt.year.astype("int16")
    df["month"] = df["Date"].dt.month.astype("int8")
    df["tc"] = flag(df.pop("within_250km")).fillna(0)
    df["heatwave"] = flag(df.pop("historical_heatwave_95th_2day"))
    df["coldwave"] = flag(df.pop("historical_coldwave_5th_2day"))
    outside = ~df["year"].between(2000, 2024)
    climate = df[~outside].reset_index(drop=True) if outside.any() else df   # copy only if needed

    # ==========================================================================
    # 2. QUICK DATASET QC
    # ==========================================================================
    print("\n=== DATASET QC ===")
    qc = {
        "rows": len(climate), "counties": climate["fips"].nunique(),
        "start_date": climate["Date"].min().date(), "end_date": climate["Date"].max().date(),
        "missing_fips": int(climate["fips"].isna().sum()), "missing_date": int(climate["Date"].isna().sum()),
    }
    for col, label in [("tc", "tc"), ("heatwave", "heatwave"), ("coldwave", "coldwave"),
                       ("wbgt_meanC", "wbgt"), ("utci_meanC", "utci"), ("smoke_pm25", "smoke")]:
        qc[f"missing_{label}"] = int(climate[col].isna().sum())
    print(pd.Series(qc).to_string())
    n_dup = int(climate.duplicated(["fips", "Date"]).sum())
    print("Duplicate county-days:", n_dup)

    # ==========================================================================
    # 3. OVERALL SUMMARY TABLE
    # ==========================================================================
    overall = {
        "county_days": len(climate), "counties": climate["fips"].nunique(),
        "tc_days": days(climate["tc"]), "heatwave_days": days(climate["heatwave"]),
        "coldwave_days": days(climate["coldwave"]),
        "tc_pct": pct(climate["tc"]), "heatwave_pct": pct(climate["heatwave"]), "coldwave_pct": pct(climate["coldwave"]),
        "mean_wbgt": climate["wbgt_meanC"].mean(), "mean_utci": climate["utci_meanC"].mean(),
        "mean_smoke_pm25": climate["smoke_pm25"].mean(),
    }
    print("\n=== OVERALL SUMMARY ===")
    for k, v in overall.items():
        print(f"  {k:16s} {v:,.3f}" if isinstance(v, float) else f"  {k:16s} {v:,}")

    # ==========================================================================
    # 4. FIGURE 1: COUNTY-LEVEL CUMULATIVE EXPOSURE MAPS
    # ==========================================================================
    by_county = climate.groupby("fips", observed=True)
    county_exposure = pd.DataFrame({
        "TC": by_county["tc"].apply(days),
        "Heatwave": by_county["heatwave"].apply(days),
        "Cold Wave": by_county["coldwave"].apply(days),
        "mean_wbgt": by_county["wbgt_meanC"].mean(),
        "mean_utci": by_county["utci_meanC"].mean(),
        "mean_smoke_pm25": by_county["smoke_pm25"].mean(),   # all-NaN county -> NaN, like R's NaN -> NA fix
    })
    county_exposure.index = county_exposure.index.astype(str)

    print("\nLoading county boundaries from", args.counties)
    counties = gpd.read_file(args.counties)
    counties = counties[~counties["STATEFP"].isin(NOT_CONUS)].copy()
    counties["GEOID"] = counties["GEOID"].astype(str).str.zfill(5)

    print("\n=== MAP JOIN QC ===")
    print("Counties in exposure dataset:", len(county_exposure))
    print("Counties in Census CONUS shapefile:", len(counties))
    unmatched_exposure = sorted(set(county_exposure.index) - set(counties["GEOID"]))
    unmatched_census = counties[~counties["GEOID"].isin(county_exposure.index)]
    print("Exposure FIPS not matched to Census counties:", len(unmatched_exposure), unmatched_exposure[:20])
    print("Census counties not matched to exposure dataset:", len(unmatched_census))
    if len(unmatched_census):
        print(unmatched_census[["GEOID", "NAME", "STATEFP"]].to_string(index=False))

    county_map_wide = counties.merge(county_exposure, left_on="GEOID", right_index=True, how="left")
    print("Missing after join:", county_map_wide[["TC", "Heatwave", "Cold Wave"]].isna().sum().to_dict())

    # Three stacked maps sharing one color scale (like facet_wrap(~ Exposure, ncol = 1))
    panels = ["Cold Wave", "Heatwave", "TC"]                 # alphabetical, as ggplot orders facets
    vmax = county_map_wide[panels].max().max()
    fig, axes = plt.subplots(3, 1, figsize=(9, 14))
    for ax, col in zip(axes, panels):
        county_map(ax, county_map_wide, col, "plasma", title=col, vmin=0, vmax=vmax)
    sm = plt.cm.ScalarMappable(cmap="plasma", norm=plt.Normalize(0, vmax))
    fig.colorbar(sm, ax=axes, shrink=0.4, label="Exposure days")
    fig.suptitle("Cumulative Extreme Climate Exposure Across CONUS\nCounty-level exposure days, 2000–2024",
                 fontweight="bold")
    save(fig, args.out, "fig1_cumulative_exposure_maps.png", args.dpi)

    # ==========================================================================
    # 5. FIGURE 2: ANNUAL EXTREME-EVENT TRENDS
    # ==========================================================================
    by_year = climate.groupby("year")
    annual_binary = pd.DataFrame({
        "Tropical Cyclone ≤250 km": by_year["tc"].apply(pct),
        "Heatwave ≥95th Percentile": by_year["heatwave"].apply(pct),
        "Cold Wave ≤5th Percentile": by_year["coldwave"].apply(pct),
    })
    save(line_chart(annual_binary, "Annual Extreme Climate Exposure Across CONUS", "2000–2024",
                    "Percent of County-Days", xticks=range(2000, 2025, 4)),
         args.out, "fig2_annual_extremes.png", args.dpi)

    # ==========================================================================
    # 6. FIGURE 3: MONTHLY SEASONALITY
    # ==========================================================================
    by_month = climate.groupby("month")
    monthly_binary = pd.DataFrame({
        "Tropical Cyclone ≤250 km": by_month["tc"].apply(pct),
        "Heatwave ≥95th Percentile": by_month["heatwave"].apply(pct),
        "Cold Wave ≤5th Percentile": by_month["coldwave"].apply(pct),
    })
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    save(line_chart(monthly_binary, "Seasonality of Extreme Climate Exposure Across CONUS",
                    "Average monthly county-day exposure, 2000–2024", "Percent of County-Days",
                    xticks=range(1, 13), xlabels=months, xlabel=""),
         args.out, "fig3_monthly_seasonality.png", args.dpi)

    # ==========================================================================
    # 7. FIGURE 4A: WBGT AND UTCI ANNUAL TRENDS
    # 8. FIGURE 4B: WILDFIRE SMOKE PM2.5 TREND
    # 9. COMBINED THERMAL + SMOKE FIGURE
    # ==========================================================================
    annual_thermal = pd.DataFrame({"WBGT": by_year["wbgt_meanC"].mean(), "UTCI": by_year["utci_meanC"].mean()})
    save(line_chart(annual_thermal, "Annual Thermal Conditions Across CONUS",
                    "County-day mean WBGT and UTCI, 2000–2024", "Mean Index (°C)", xticks=range(2000, 2025, 4)),
         args.out, "fig4a_thermal_trends.png", args.dpi)

    smoke = climate.dropna(subset=["smoke_pm25"]).groupby("year")["smoke_pm25"]
    annual_smoke = pd.DataFrame({"Mean smoke PM2.5": smoke.mean()})
    print("\nAnnual smoke PM2.5 (mean, median):")
    print(pd.DataFrame({"mean": smoke.mean(), "median": smoke.median()}).round(3).to_string())
    save(line_chart(annual_smoke, "Annual Wildfire Smoke PM2.5 Across CONUS", "Available smoke data, 2006–2024",
                    "Mean Smoke PM2.5", xticks=range(2006, 2025, 3)),
         args.out, "fig4b_smoke_trend.png", args.dpi)

    fig, (a1, a2) = plt.subplots(2, 1, figsize=(9, 10))         # thermal over smoke, like p_thermal / p_smoke
    for col in annual_thermal:
        a1.plot(annual_thermal.index, annual_thermal[col], marker="o", markersize=3.5, linewidth=2, label=col)
    a1.set_title("Annual Thermal Conditions Across CONUS", loc="left", fontweight="bold")
    a1.set_ylabel("Mean Index (°C)"); a1.legend(frameon=False); a1.grid(alpha=0.3)
    a2.plot(annual_smoke.index, annual_smoke.iloc[:, 0], marker="o", markersize=3.5, linewidth=2, color="0.2")
    a2.set_title("Annual Wildfire Smoke PM2.5 Across CONUS", loc="left", fontweight="bold")
    a2.set_ylabel("Mean Smoke PM2.5"); a2.set_xlabel("Year"); a2.grid(alpha=0.3)
    save(fig, args.out, "fig4_combined_thermal_smoke.png", args.dpi)

    # ==========================================================================
    # 10. FIGURE 5: COMPOUND / MULTI-HAZARD EXPOSURE
    #     n_extremes = how many of TC, heatwave, cold wave happened that day
    #     (missing counts as 0, as in the R script)
    # ==========================================================================
    n_extremes = (climate["tc"].fillna(0) + climate["heatwave"].fillna(0)
                  + climate["coldwave"].fillna(0)).astype("int8")
    annual_compound = pd.DataFrame({
        "Any Extreme": (n_extremes >= 1).groupby(climate["year"]).mean() * 100,
        "Compound Extreme": (n_extremes >= 2).groupby(climate["year"]).mean() * 100,
    })
    save(line_chart(annual_compound, "Annual Single and Compound Extreme Exposure Across CONUS",
                    "Compound = two or more extremes on the same county-day", "Percent of County-Days",
                    xticks=range(2000, 2025, 4)),
         args.out, "fig5_compound_trends.png", args.dpi)

    # ==========================================================================
    # 11. TABLE: COMPOUND EVENT COMBINATIONS
    #     pandas' nullable booleans follow the same rules as R here: a row where
    #     a needed value is missing is not counted (like sum(..., na.rm = TRUE)).
    # ==========================================================================
    tc1, hw1, cw1 = climate["tc"].eq(1), climate["heatwave"].eq(1), climate["coldwave"].eq(1)
    tc0, hw0, cw0 = climate["tc"].eq(0), climate["heatwave"].eq(0), climate["coldwave"].eq(0)
    compound_table = {
        "TC_only": (tc1 & hw0 & cw0).sum(), "Heatwave_only": (tc0 & hw1 & cw0).sum(),
        "Coldwave_only": (tc0 & hw0 & cw1).sum(), "TC_Heatwave": (tc1 & hw1 & cw0).sum(),
        "TC_Coldwave": (tc1 & hw0 & cw1).sum(), "Heatwave_Coldwave": (tc0 & hw1 & cw1).sum(),
        "All_three": (tc1 & hw1 & cw1).sum(),
    }
    print("\n=== COMPOUND EVENT COMBINATIONS (county-days) ===")
    print(pd.Series(compound_table).astype(int).to_string())

    # ==========================================================================
    # 12. FINAL QC SUMMARY
    # ==========================================================================
    print("\n============================================")
    print("FINAL QC SUMMARY")
    print("============================================")
    print("Rows:", f"{len(climate):,}")
    print("Unique counties:", climate["fips"].nunique())
    print("Duplicate county-days:", n_dup)
    print("Exposure FIPS unmatched to Census:", len(unmatched_exposure))
    print("Census counties unmatched to exposure data:", len(unmatched_census))

    # ==========================================================================
    # INDIVIDUAL COUNTY-LEVEL EXPOSURE MAPS (11 x 7 inches, like the ggsave calls)
    # ==========================================================================
    print("\nIndividual maps")
    maps = [
        ("TC", "plasma", "TC Exposure Days", "Tropical Cyclone Exposure Across CONUS",
         "Number of county-days within 250 km of a tropical cyclone, 2000–2024", "map_TC_250km_CONUS_2000_2024.png"),
        ("Heatwave", "inferno", "Heatwave Days", "Heatwave Exposure Across CONUS",
         "95th-percentile, ≥2-day heatwave exposure, 2000–2024", "map_heatwave_95th_2day_CONUS_2000_2024.png"),
        ("Cold Wave", "magma", "Cold-Wave Days", "Cold-Wave Exposure Across CONUS",
         "5th-percentile, ≥2-day cold-wave exposure, 2000–2024", "map_coldwave_5th_2day_CONUS_2000_2024.png"),
        ("mean_wbgt", "inferno", "Mean WBGT (°C)", "Mean Wet Bulb Globe Temperature Across CONUS",
         "County-day mean WBGT, 2000–2024", "map_WBGT_CONUS_2000_2024.png"),
        ("mean_utci", "plasma", "Mean UTCI (°C)", "Mean Universal Thermal Climate Index Across CONUS",
         "County-day mean UTCI, 2000–2024", "map_UTCI_CONUS_2000_2024.png"),
        ("mean_smoke_pm25", "magma", "Mean Smoke PM2.5", "Mean Wildfire Smoke PM2.5 Across CONUS",
         "County-day mean smoke PM2.5, 2006–2024", "map_smoke_PM25_CONUS_2006_2024.png"),
    ]
    for column, cmap, legend, title, subtitle, filename in maps:
        save(single_map(county_map_wide, column, cmap, legend, title, subtitle), args.out, filename, args.dpi)


if __name__ == "__main__":
    main()
