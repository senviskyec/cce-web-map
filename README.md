# CCE Exposure Explorer

```
site/
├── index.html                      general page structure
├── css/style.css                   all styling (colors are tokens at the top, light + dark)
├── js/app.js                       loads the data, draws map + charts with D3 (I hated writing every line of this)
└── data/
    ├── cce_data.js                 county × year summaries (made in R, see export_for_web.R)
    └── counties.js                 county shapes, us-atlas 3.0.1 (Census cartographic, pre-projected)
```

D3 7.9.0 and topojson 3.0.2 load from cdnjs in `index.html`.

## Running it locally

Double-click `index.html`. No server needed.

The data files are `.js` files that set a global (`window.CCE_DATA = {...}`)
and load through ordinary `<script>` tags. Browsers block `fetch()` of JSON
on pages opened from disk, but they always allow script tags, so this works
everywhere. On a real web server you could switch back to `fetch('data/x.json')`
if you prefer plain JSON files. 

## Updating the data

Re-run `export_for_web.R` on the lab machine and replace `data/cce_data.js`.
Note: the R script writes "long" rows (`[{fips, year, heat, ...}]`) while this
prototype's `cce_data.js` is "wide" (one 25-value array per county per
exposure, plus names, population, AC %). Either reshape in R to match, or
adapt the top of `main()` in `app.js` to build the same arrays from long rows.
