library(data.table)
library(jsonlite)

in_path  <- "H:/CCEs/CCE_merged_county_day.rds"
out_path <- "H:/CCEs/site/data/cce_data.js"


# ------------------------------------------------------------------------------
# 0. Which exposures go on the website
#    kind = "days": a 0/1 flag per day  -> count days per year
#    kind = "mean": a measurement       -> average it
#    To add an exposure to the site, add a row here (and a button label and
#    color ramp in app.js).
# ------------------------------------------------------------------------------

# (The column is called "id" because data.table() reserves the argument name
#  "key". It's renamed to "key" when written out, which is what app.js expects.)
vars <- data.table(
  id     = c("heat", "cold", "tc", "drought", "wbgt", "utci", "smoke"),
  col    = c("historical_heatwave_95th_2day", "historical_coldwave_5th_2day",
             "within_250km", "severe_drought_binary",
             "wbgt_meanC", "utci_meanC", "smoke_pm25"),
  kind   = c("days", "days", "days", "days", "mean", "mean", "mean"),
  label  = c("Heatwave days", "Cold-wave days", "Tropical cyclone \u2264250 km",
             "Severe drought (D2+) days", "Mean WBGT", "Mean UTCI", "Mean smoke PM2.5"),
  unit   = c("days", "days", "days", "days", "\u00b0C", "\u00b0C", "\u00b5g/m\u00b3"),
  digits = c(0, 0, 0, 0, 1, 1, 2)
)

years <- 2000:2024


# ------------------------------------------------------------------------------
# 1. Load, keep only what we need, add year and month
# ------------------------------------------------------------------------------

CCE <- readRDS(in_path)
setDT(CCE)                                   # make sure it's a data.table

keep <- c("fips", "Date", vars$col,
          "NAME", "total_population", "ac_pct", "poverty_pct")
CCE <- CCE[, ..keep]                         # ..keep = "the columns named in keep"

CCE[, year  := year(Date)]                   # := adds a column in place
CCE[, month := month(Date)]

fips_list <- sort(unique(CCE$fips))          # the fixed county order used everywhere


# ------------------------------------------------------------------------------
# 2. County facts (same on every row, so take the first value per county)
# ------------------------------------------------------------------------------

county_info <- CCE[, .(name = NAME[1],
                       pop  = total_population[1],
                       ac   = ac_pct[1],
                       pov  = poverty_pct[1]),
                   by = fips]
county_info <- county_info[match(fips_list, fips)]   # put rows in fips_list order


# ------------------------------------------------------------------------------
# 3. Helper: summarise one column for one grouping
#    days -> sum (per county-year) or percent (nationally); mean -> mean
# ------------------------------------------------------------------------------

summarise_col <- function(x, kind, as_percent = FALSE) {
  if (kind == "days") {
    if (all(is.na(x))) return(NA_real_)     # no data at all -> null, not "0 days"
    if (as_percent) 100 * mean(x, na.rm = TRUE) else sum(x, na.rm = TRUE)
  } else {
    m <- mean(x, na.rm = TRUE)
    if (is.nan(m)) NA_real_ else m          # all-NA group gives NaN; JSON wants null
  }
}


# ------------------------------------------------------------------------------
# 4. Build the three tables for every exposure
# ------------------------------------------------------------------------------

county  <- list()   # county[[key]] = matrix, one row per county, one column per year
national <- list()  # national[[key]] = 25 numbers (one per year)
monthly  <- list()  # monthly[[key]]  = 12 numbers (one per month)

for (i in seq_len(nrow(vars))) {
  v <- vars[i]                               # one row of the vars table
  cat("Summarising", v$id, "\n")
  
  # county x year, long:  fips | year | value
  cy <- CCE[, .(value = summarise_col(get(v$col), v$kind)), by = .(fips, year)]
  
  # long -> wide:  one row per county, one column per year
  wide <- dcast(cy, fips ~ year, value.var = "value")
  wide <- wide[match(fips_list, fips)]
  m <- as.matrix(wide[, as.character(years), with = FALSE])
  county[[v$id]] <- round(m, v$digits)
  
  national[[v$id]] <- round(
    CCE[, .(value = summarise_col(get(v$col), v$kind, as_percent = TRUE)), by = year][order(year)]$value, 3)
  monthly[[v$id]] <- round(
    CCE[, .(value = summarise_col(get(v$col), v$kind, as_percent = TRUE)), by = month][order(month)]$value, 3)
}


# ------------------------------------------------------------------------------
# 5. Assemble one object and write it as a JavaScript file
#    (a .js file loads with <script src>, which works even from file://)
# ------------------------------------------------------------------------------

out <- list(
  years    = years,
  vars     = vars[, .(key = id, col, kind, label, unit)],
  county   = county,
  national = national,
  monthly  = monthly,
  fips     = fips_list,
  name     = county_info$name,
  pop      = round(county_info$pop),
  ac       = round(county_info$ac, 1),
  pov      = round(county_info$pov, 1)
)

json <- toJSON(out, na = "null", digits = NA, auto_unbox = FALSE)
writeLines(c("// Generated by export_for_web.R",
             paste0("window.CCE_DATA = ", json, ";")),
           out_path, useBytes = TRUE)

cat("Wrote", out_path, "-", round(file.size(out_path) / 1e6, 1), "MB\n")


# ------------------------------------------------------------------------------
# 6. COMPOUND DATA (Phase 1)  ->  site/data/cce_compound.js
#
#    Each hazard gets a "bit": heat 1, cold 2, tc 4, drought 8, smoke 16.
#    For each county-day, add up the bits of the hazards that happened. That
#    single number (the "mask") says which combination occurred that day:
#    e.g. 5 = heat (1) + tc (4). Then count days per county, year and mask.
#    The website can answer any combination from those counts:
#      same day  -> days whose mask contains ALL selected bits
#      same year -> each selected hazard has at least one day in the year
# ------------------------------------------------------------------------------

compound_path <- sub("cce_data\\.js$", "cce_compound.js", out_path)
smoke_day_threshold <- 10      # ug/m3 counted as a "smoke day" -- PLACEHOLDER, confirm with Caleb

hazards <- data.table(
  id    = c("heat", "cold", "tc", "drought", "smoke"),
  col   = c("historical_heatwave_95th_2day", "historical_coldwave_5th_2day",
            "within_250km", "severe_drought_binary", "smoke_pm25"),
  label = c("Heatwave", "Cold wave", "Tropical cyclone", "Severe drought", "Smoke day"),
  bit   = c(1L, 2L, 4L, 8L, 16L)
)

CCE[, mask  := 0L]     # which hazards happened that day
CCE[, avail := 0L]     # which hazards have data that day (not NA)

for (i in seq_len(nrow(hazards))) {
  h <- hazards[i]
  x <- CCE[[h$col]]                                  # the whole column as a vector
  hit <- if (h$id == "smoke") !is.na(x) & x >= smoke_day_threshold else !is.na(x) & x == 1
  CCE[, mask  := mask  + h$bit * as.integer(hit)]
  CCE[, avail := avail + h$bit * as.integer(!is.na(x))]
}

# Days per county, year and mask (mask 0 = no hazard, left out to save space)
cm <- CCE[mask > 0, .N, by = .(fips, year, mask)]
setorder(cm, fips, year, mask)
cm[, ci := match(fips, fips_list)]                   # county row number
cm[, yi := year - min(years) + 1L]                   # year position, 1..25

# Flatten each county-year to c(mask, days, mask, days, ...)
flat <- cm[, .(v = list(as.integer(rbind(mask, N)))), by = .(ci, yi)]
compound_county <- rep(list(rep(list(integer(0)), length(years))), length(fips_list))
for (k in seq_len(nrow(flat))) {
  compound_county[[flat$ci[k]]][[flat$yi[k]]] <- flat$v[[k]]
}

# Which hazards have any data in each county-year (bits OR-ed together)
av <- CCE[, .(a = Reduce(bitwOr, unique(avail))), by = .(fips, year)]
av_wide <- dcast(av, fips ~ year, value.var = "a", fill = 0L)
av_wide <- av_wide[match(fips_list, fips)]
avail_matrix <- as.matrix(av_wide[, as.character(years), with = FALSE])

# National counts by month, availability and mask (for the seasonality chart)
mon <- CCE[, .N, by = .(m = month - 1L, avail, mask)][order(m, avail, mask)]

compound_out <- list(
  hazards        = hazards[, .(key = id, bit, label)],
  smokeThreshold = unbox(smoke_day_threshold),
  county         = compound_county,
  avail          = avail_matrix,
  monthly        = as.matrix(mon)
)
writeLines(c("// Generated by export_for_web.R (Phase 1 compound data)",
             paste0("window.CCE_COMPOUND = ",
                    toJSON(compound_out, digits = NA, auto_unbox = FALSE), ";")),
           compound_path, useBytes = TRUE)

cat("Wrote", compound_path, "-", round(file.size(compound_path) / 1e6, 1), "MB\n")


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
# ==============================================================================