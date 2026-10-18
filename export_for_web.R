library(data.table)
library(jsonlite)

CCE <- readRDS("H:/CCEs/CCE_merged_county_day.rds")
setDT(CCE)

dir.create("H:/CCEs/web", showWarnings = FALSE)

# Only the columns the site needs. Dropping the rest first saves a lot of RAM.
keep <- c("fips", "Date",
          "historical_heatwave_95th_2day", "historical_coldwave_5th_2day",
          "within_250km", "severe_drought_binary",
          "wbgt_meanC", "utci_meanC", "smoke_pm25")
CCE <- CCE[, ..keep]
CCE[, `:=`(year = year(Date), month = month(Date))]


# 1. County x year  (drives the map and the per-county trend line)
#    Binary flags -> number of days.  Continuous -> mean.

county_year <- CCE[, .(
  heat    = sum(historical_heatwave_95th_2day, na.rm = TRUE),
  cold    = sum(historical_coldwave_5th_2day,  na.rm = TRUE),
  tc      = sum(within_250km,                  na.rm = TRUE),
  drought = sum(severe_drought_binary,         na.rm = TRUE),
  wbgt    = round(mean(wbgt_meanC, na.rm = TRUE), 1),
  utci    = round(mean(utci_meanC, na.rm = TRUE), 1),
  smoke   = round(mean(smoke_pm25, na.rm = TRUE), 2)
), by = .(fips, year)]

# mean() of all-NA gives NaN; JSON needs null
for (v in c("wbgt", "utci", "smoke")) county_year[is.nan(get(v)), (v) := NA]

setorder(county_year, fips, year)

# "Long" JSON is the simplest thing for JavaScript to read:
#   [{"fips":"01001","year":2000,"heat":4,...}, ...]
write_json(county_year, "H:/CCEs/web/cce_county_year.json",
           na = "null", digits = NA)

# Same data as a .js file, so the page also works when opened from disk.
# (Browsers block fetch() of .json on file:// pages, but allow <script src>.)
writeLines(
  paste0("window.CCE_COUNTY_YEAR = ",
         toJSON(county_year, na = "null", digits = NA), ";"),
  "H:/CCEs/web/cce_county_year.js"
)

# 2. National by year and by month  (the two lower charts)
#    Binary flags -> percent of county-days.  Continuous -> mean.

summarise_nat <- function(dt, by) {
  dt[, .(
    heat    = 100 * mean(historical_heatwave_95th_2day, na.rm = TRUE),
    cold    = 100 * mean(historical_coldwave_5th_2day,  na.rm = TRUE),
    tc      = 100 * mean(within_250km,                  na.rm = TRUE),
    drought = 100 * mean(severe_drought_binary,         na.rm = TRUE),
    wbgt    = mean(wbgt_meanC, na.rm = TRUE),
    utci    = mean(utci_meanC, na.rm = TRUE),
    smoke   = mean(smoke_pm25, na.rm = TRUE)
  ), by = by][order(get(by))]
}

write_json(
  list(by_year  = summarise_nat(CCE, "year"),
       by_month = summarise_nat(CCE, "month")),
  "H:/CCEs/web/cce_national.json",
  na = "null", digits = 4, auto_unbox = TRUE
)

cat("Wrote:\n"); print(file.info(list.files("H:/CCEs/web", full.names = TRUE))[, "size", drop = FALSE])


# ==============================================================================
# OPTIONAL QUICK WIN: turn an existing ggplot into an interactive HTML file
# with zero JavaScript. Good for a first demo; harder to style to match a site.
#
#   install.packages(c("plotly", "htmlwidgets"))
#   library(plotly)
#   p <- ggplotly(p_annual)          # any ggplot from Visuals_CCEs.R
#   htmlwidgets::saveWidget(p, "H:/CCEs/web/annual_trend.html",
#                           selfcontained = TRUE)
#   # then on the website: <iframe src="annual_trend.html"></iframe>
#
# Avoid ggplotly() on the county maps: 3,108 polygons makes a very heavy file.
# For maps, use the JSON route above (or the leaflet R package).
# ==============================================================================
