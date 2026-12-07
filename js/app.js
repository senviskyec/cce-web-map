// =============================================================================
// CCE Exposure Explorer — app.js
//
// What this file does, top to bottom:
//   1. Check the data files loaded, then call main().
//   2. Set up lookup tables and the page "state" (view, exposure/hazards,
//      overlap rule, year, county).
//   3. Build the controls (view toggle, exposure buttons, hazard chips,
//      overlap toggle, year slider, Play).
//   4. Draw the county map once.
//   5. render() recolors the map and redraws the charts from the state.
//      Every control just changes the state and calls render() again.
//
// Two views share the same map and charts:
//   Single exposure  one hazard at a time (data/cce_data.js), shown for one
//                    year, as a 25-year average, or as the change between the
//                    first and last five years ("Change")
//   Compound         where two or more hazards overlap (data/cce_compound.js)
//
// Below the charts, a Hurricane Helene panel (section 6) shows what this data
// records for western North Carolina in 2024.
//
// Libraries (loaded in index.html before this file):
//   d3        — scales, colors, axes, drawing SVG from data
//   topojson  — unpacks the compressed county shapes in counties.js
// =============================================================================


// -----------------------------------------------------------------------------
// 1. START-UP
// index.html loads the data files before this one. Each sets a global on
// `window`. The compound file is optional: without it, compound view is hidden.
// -----------------------------------------------------------------------------

// Embed mode: add ?embed to the URL to hide the page's own header and footer
// (used when the page sits inside another site through an iframe).
if (/[?&#]embed\b/.test(location.search + location.hash)) {
  document.documentElement.classList.add('embed');
}

if (window.CCE_DATA && window.CCE_COUNTIES) {
  document.getElementById('loading').hidden = true;
  main(window.CCE_DATA, window.CCE_COUNTIES, window.CCE_COMPOUND || null);
} else {
  document.getElementById('loading').textContent =
    'Data files did not load. Check that the files in data/ sit next to index.html.';
}


function main(D, TOPO, CMP) {
  // D    = single-exposure data made in R (county x year values per exposure)
  // TOPO = the county shapes (TopoJSON)
  // CMP  = compound data: for each county-year, how many days had each
  //        combination of hazards (see the "COMPOUND DATA" section below)


  // ---------------------------------------------------------------------------
  // 2. LOOKUP TABLES AND STATE
  // ---------------------------------------------------------------------------

  // Button text for each exposure key.
  const BUTTON_LABELS = {
    heat: 'Heatwave', cold: 'Cold wave', tc: 'Tropical cyclone',
    drought: 'Severe drought', wbgt: 'WBGT', utci: 'UTCI', smoke: 'Smoke days',
    smoke_extreme: 'Extreme smoke', tornado: 'Tornadoes'
  };

  // Color ramp for each exposure. Each is a function: 0 → lightest, 1 → darkest.
  const RAMPS = {
    heat: d3.interpolateOranges, cold: d3.interpolateBlues, tc: d3.interpolatePurples,
    drought: d3.interpolateYlOrBr, wbgt: d3.interpolateReds, utci: d3.interpolateOrRd,
    smoke: d3.interpolateBuPu, smoke_extreme: d3.interpolatePuRd,  // not grey: grey means 0 days / no data
    tornado: d3.interpolateGreens
  };
  const COMPOUND_RAMP = d3.interpolateRdPu;

  // Change view: a diverging palette per exposure. The "more" end uses the
  // same hue as the exposure's normal map (heat = orange, cold = blue, ...),
  // so blue never means "more heat". All six are ColorBrewer palettes rated
  // safe for colorblind viewers, and both ends get darker away from the
  // near-white middle, so they still read by lightness alone.
  //   ramp:   d3 diverging interpolator (0 → one end, 1 → the other)
  //   moreAt: which end (0 or 1) of the ramp means "more"
  //   more/less: color names used in the map subtitle
  //   moreWord/lessWord: words at the two ends of the legend
  const CHANGE_RAMPS = {
    heat:          { ramp: d3.interpolatePuOr,   moreAt: 1, more: 'orange', less: 'purple', moreWord: 'more', lessWord: 'fewer', what: 'heatwave days' },
    cold:          { ramp: d3.interpolateRdBu,   moreAt: 1, more: 'blue',   less: 'red',    moreWord: 'more', lessWord: 'fewer', what: 'cold-wave days' },
    tc:            { ramp: d3.interpolatePRGn,   moreAt: 0, more: 'purple', less: 'green',  moreWord: 'more', lessWord: 'fewer', what: 'tropical-cyclone days' },
    drought:       { ramp: d3.interpolateBrBG,   moreAt: 0, more: 'brown',  less: 'teal',   moreWord: 'more', lessWord: 'fewer', what: 'severe-drought days' },
    wbgt:          { ramp: d3.interpolateRdBu,   moreAt: 0, more: 'red',    less: 'blue',   moreWord: 'warmer', lessWord: 'cooler', what: null },
    utci:          { ramp: d3.interpolateRdYlBu, moreAt: 0, more: 'red',    less: 'blue',   moreWord: 'warmer', lessWord: 'cooler', what: null },
    smoke:         { ramp: d3.interpolatePiYG,   moreAt: 0, more: 'pink',   less: 'green',  moreWord: 'more', lessWord: 'fewer', what: 'smoke days' },
    smoke_extreme: { ramp: d3.interpolatePiYG,   moreAt: 0, more: 'pink',   less: 'green',  moreWord: 'more', lessWord: 'fewer', what: 'extreme smoke days' },
    tornado:       { ramp: d3.interpolatePRGn,   moreAt: 1, more: 'green',  less: 'purple', moreWord: 'more', lessWord: 'fewer', what: 'tornadoes' }
  };
  const DEFAULT_CHANGE = { ramp: d3.interpolateRdBu, moreAt: 0, more: 'red', less: 'blue', moreWord: 'higher', lessWord: 'lower', what: null };
  const changeSpec = key => CHANGE_RAMPS[key] ?? DEFAULT_CHANGE;

  // One-line explanation shown under the map title.
  // Heat/cold definitions are from Caleb Blackburn (Oct 19, 2026); smoke-day
  // cutoffs from Caleb (Nov 6, 2026). The cutoffs themselves live in
  // scripts/export_for_web.py and arrive here in D.vars[].threshold.
  const NOTES = {
    heat: 'Days in a heatwave: daily mean temperature above the county’s 95th percentile for that time of year for 2+ consecutive days (1995–2024 baseline, 31-day window).',
    cold: 'Days in a cold wave: daily mean temperature below the county’s 5th percentile for that time of year for 2+ consecutive days (1995–2024 baseline, 31-day window).',
    tc: 'Days with a tropical-cyclone track within 250 km of the county. Counties with 0 days are shown in grey.',
    drought: 'Days the county was flagged in severe drought (USDM D2 or worse).',
    wbgt: 'Daily mean wet-bulb globe temperature, averaged over the period.',
    utci: 'Daily mean Universal Thermal Climate Index, averaged over the period.',
    smoke: 'Days with smoke-attributable PM2.5 of at least 5 µg/m³ (wildfire smoke above background). Available 2006 onward.',
    smoke_extreme: 'Days with smoke-attributable PM2.5 of at least 20 µg/m³. Available 2006 onward.',
    tornado: 'Tornadoes per 1,000 km² of county area, added up over the year (from tornadoes_per_km2). Small counties and independent cities can show high rates from a single tornado.'
  };

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const YEARS = D.years;              // [2000, 2001, ..., 2024]
  const FIRST_YEAR = YEARS[0];

  // FIPS code -> row number in the data arrays.
  const rowOf = new Map(D.fips.map((fips, i) => [fips, i]));

  // Everything the user can change lives here. render() reads only this.
  const state = {
    mode: 'single',                    // 'single' or 'compound'
    exposure: 'heat',                  // single view: which exposure
    hazards: new Set(['heat', 'tc']),  // compound view: which hazards are selected
    overlap: 'sameYear',               // compound view: 'sameYear' or 'sameDay'
    year: 2024,                        // slider position
    allYears: false,                   // true when "25-yr average" is on
    change: false,                     // true when "Change" is on (single view only)
    county: rowOf.get('48201') ?? 0    // selected county row (Harris County, TX)
  };

  const tip = document.getElementById('tip');
  const formatThousands = d3.format(',');

  // Small helpers
  const varInfo = key => D.vars.find(v => v.key === key);        // {key, kind, label, unit}
  const cssColor = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const isMissing = x => x == null || Number.isNaN(x);
  const yearIndex = () => state.year - FIRST_YEAR;


  // ---------------------------------------------------------------------------
  // VALUE HELPERS (single view)
  // ---------------------------------------------------------------------------

  // Turn a number into display text, e.g. "12 days" or "16.4 °C".
  function formatValue(key, x) {
    if (isMissing(x)) return '—';
    const info = varInfo(key);
    if (info.kind === 'days') return formatDays(x);
    if (info.kind === 'sum') return x.toFixed(2) + ' ' + info.unit;
    return x.toFixed(1) + ' ' + info.unit;
  }

  function formatDays(x) {
    if (isMissing(x)) return '—';
    const text = (Math.abs(x) < 10 && x % 1 !== 0) ? x.toFixed(1) : formatThousands(Math.round(x));
    return text + (text === '1' ? ' day' : ' days');
  }

  // The value a county shows on the map for the current state:
  // either one year, or the average over all years that have data.
  function countyValue(key, row) {
    if (state.change) return changeValue(key, row);
    const values = D.county[key][row];               // 25 numbers (or nulls)
    if (!state.allYears) return values[yearIndex()];
    const present = values.filter(x => x != null);
    return present.length ? d3.mean(present) : null;
  }

  // ---- Change view --------------------------------------------------------
  // "Change" = average of the last 5 years minus average of the first 5 years
  // with data. Most exposures compare 2000–04 with 2020–24; smoke starts in
  // 2006, so it compares 2006–10 with 2020–24. A county needs at least 3 years
  // with data in each window, otherwise it shows as No data.
  const WINDOW = 5;
  function changeWindows(key) {
    const first = D.national[key].findIndex(v => v != null);
    const last = YEARS.length - WINDOW;
    const label = i => `${YEARS[i]}–${String(YEARS[i + WINDOW - 1]).slice(2)}`;
    return { early: [first, first + WINDOW], late: [last, YEARS.length],
             earlyLabel: label(first), lateLabel: label(last) };
  }

  // Average of one county's values in a window, or null if too few years.
  function windowMean(values, [from, to]) {
    const present = values.slice(from, to).filter(x => x != null);
    return present.length >= 3 ? d3.mean(present) : null;
  }

  function changeParts(key, row) {
    const w = changeWindows(key), values = D.county[key][row];
    const before = windowMean(values, w.early), after = windowMean(values, w.late);
    return { before, after, diff: before == null || after == null ? null : after - before };
  }
  const changeValue = (key, row) => changeParts(key, row).diff;

  // A window average: "10.8 days/yr" for day counts, otherwise as formatValue.
  const perYear = (key, x) => varInfo(key).kind === 'days' ? x.toFixed(1) + ' days/yr' : formatValue(key, x);

  // "+3.4 days", "−0.66 °C", "+0.05 per 1,000 km²"
  function formatChange(key, x) {
    if (isMissing(x)) return '—';
    const info = varInfo(key);
    const digits = info.kind === 'sum' ? 2 : info.kind === 'mean' ? 2 : 1;
    const text = d3.format(`+.${digits}f`)(x).replace('-', '−');
    return text + ' ' + (info.kind === 'days' ? 'days/yr' : info.unit);
  }

  // Average across all counties for each year (dashed line on the county chart).
  function averageByYear(matrix) {
    return YEARS.map((_, y) => {
      const values = matrix.map(row => row[y]).filter(x => x != null);
      return values.length ? d3.mean(values) : null;
    });
  }


  // ---------------------------------------------------------------------------
  // COMPOUND DATA
  //
  // Each hazard has a bit: heat 1, cold 2, tc 4, drought 8, smoke 16,
  // extreme smoke 32, tornado 64.
  // For every county and year, CMP.county[row][year] is a flat list of
  // [mask, days, mask, days, ...]: how many days had exactly that combination
  // of hazards. Example: [5, 3] means 3 days with heat (1) + tc (4) together.
  // CMP.avail[row][year] has a bit set for each hazard that has data.
  //
  // From those counts we can answer, for any selection of hazards:
  //   same day  → days where ALL selected hazards happened together
  //   same year → whether EVERY selected hazard happened at least once
  // ---------------------------------------------------------------------------

  const hazardBit = key => CMP.hazards.find(h => h.key === key).bit;
  const hazardLabel = key => CMP.hazards.find(h => h.key === key).label;
  const selectedKeys = () => CMP.hazards.map(h => h.key).filter(k => state.hazards.has(k));
  const selectedBits = () => selectedKeys().reduce((bits, k) => bits | hazardBit(k), 0);

  // Days in one county-year where every bit in `bits` is present.
  function daysWithAll(row, y, bits) {
    const list = CMP.county[row][y];
    let total = 0;
    for (let i = 0; i < list.length; i += 2) {
      if ((list[i] & bits) === bits) total += list[i + 1];
    }
    return total;
  }

  const hasData = (row, y, bits) => (CMP.avail[row][y] & bits) === bits;

  // For the current selection, build two county x year tables once:
  //   sameDay[row][y]  = days with all selected hazards together (null = no data)
  //   sameYear[row][y] = 1 if every selected hazard occurred that year, else 0
  // They are cached and rebuilt only when the selection changes.
  let cache = { bits: -1 };
  function compoundTables() {
    const bits = selectedBits();
    if (cache.bits === bits) return cache;
    const keys = selectedKeys();
    const sameDay = [], sameYear = [];
    for (let row = 0; row < D.fips.length; row++) {
      const dayRow = [], yearRow = [];
      for (let y = 0; y < YEARS.length; y++) {
        if (!hasData(row, y, bits)) { dayRow.push(null); yearRow.push(null); continue; }
        dayRow.push(daysWithAll(row, y, bits));
        yearRow.push(keys.every(k => daysWithAll(row, y, hazardBit(k)) > 0) ? 1 : 0);
      }
      sameDay.push(dayRow);
      sameYear.push(yearRow);
    }
    cache = { bits, sameDay, sameYear };
    return cache;
  }

  // The table that drives the map for the current overlap rule.
  const overlapTable = () => compoundTables()[state.overlap];

  // Map value for one county in compound view.
  //   single year: same-day → days; same-year → 1 or 0
  //   25-yr view:  same-day → average days per year; same-year → number of years
  function compoundValue(row) {
    const series = overlapTable()[row];
    if (!state.allYears) return series[yearIndex()];
    const present = series.filter(x => x != null);
    if (!present.length) return null;
    return state.overlap === 'sameDay' ? d3.mean(present) : d3.sum(present);
  }

  // Percent of county-days in each month with all selected hazards on the
  // same day, using only county-days where every selected hazard has data.
  function compoundMonthly(bits) {
    const hit = new Array(12).fill(0), all = new Array(12).fill(0);
    for (const [month, avail, mask, n] of CMP.monthly) {
      if ((avail & bits) !== bits) continue;
      all[month] += n;
      if ((mask & bits) === bits) hit[month] += n;
    }
    return hit.map((h, m) => all[m] ? 100 * h / all[m] : null);
  }

  const selectionName = () => selectedKeys().map(hazardLabel).join(' + ');


  // ---------------------------------------------------------------------------
  // 3. CONTROLS
  // ---------------------------------------------------------------------------

  // View toggle: Single exposure / Compound
  const modeGroup = d3.select('#mode');
  if (!CMP) modeGroup.select('[data-mode="compound"]').remove();
  function setMode(mode) {
    state.mode = mode;
    modeGroup.selectAll('button').attr('aria-pressed', function () { return this.dataset.mode === state.mode; });
    document.getElementById('singleCtl').hidden = state.mode !== 'single';
    document.getElementById('compoundCtl').hidden = state.mode !== 'compound';
    document.getElementById('overlapCtl').hidden = state.mode !== 'compound';
    changeButton.hidden = state.mode !== 'single';            // Change is single view only
    if (state.mode !== 'single') setPeriod('year');
  }
  modeGroup.selectAll('button').on('click', function () { setMode(this.dataset.mode); render(); });

  // Exposure buttons: one <button> per entry in D.vars (a D3 "data join").
  const buttonGroup = d3.select('#vars');
  buttonGroup.selectAll('button')
    .data(D.vars)
    .join('button')
      .text(v => BUTTON_LABELS[v.key])
      .attr('aria-pressed', v => v.key === state.exposure)
      .on('click', (event, v) => {
        state.exposure = v.key;
        buttonGroup.selectAll('button').attr('aria-pressed', b => b.key === state.exposure);
        render();
      });

  // Hazard chips (compound view): toggle on/off, at least one stays on.
  if (CMP) {
    const chipGroup = d3.select('#hazards');
    chipGroup.selectAll('button')
      .data(CMP.hazards)
      .join('button')
        .text(h => h.threshold != null ? `${h.label} (≥${h.threshold} µg/m³)` : h.label)
        .attr('aria-pressed', h => state.hazards.has(h.key))
        .on('click', (event, h) => {
          if (state.hazards.has(h.key)) {
            if (state.hazards.size === 1) return;      // keep at least one selected
            state.hazards.delete(h.key);
          } else {
            state.hazards.add(h.key);
          }
          chipGroup.selectAll('button').attr('aria-pressed', c => state.hazards.has(c.key));
          render();
        });

    // Overlap toggle: Same year / Same day
    const overlapGroup = d3.select('#overlap');
    overlapGroup.selectAll('button').on('click', function () {
      state.overlap = this.dataset.overlap;
      overlapGroup.selectAll('button').attr('aria-pressed', function () { return this.dataset.overlap === state.overlap; });
      render();
    });
  }

  const slider = document.getElementById('year');
  const averageButton = document.getElementById('allyrs');
  const changeButton = document.getElementById('change');
  const playButton = document.getElementById('play');

  // What the map covers: 'year' (the slider), 'all' (25-yr average) or 'change'.
  function setPeriod(period) {
    state.allYears = period === 'all';
    state.change = period === 'change';
    averageButton.setAttribute('aria-pressed', String(state.allYears));
    changeButton.setAttribute('aria-pressed', String(state.change));
  }

  slider.addEventListener('input', () => {
    state.year = Number(slider.value);
    setPeriod('year');
    render();
  });

  averageButton.addEventListener('click', () => {
    setPeriod(state.allYears ? 'year' : 'all');
    stopPlaying();
    render();
  });

  changeButton.addEventListener('click', () => {
    setPeriod(state.change ? 'year' : 'change');
    stopPlaying();
    render();
  });

  // Play: step the year forward every 650 ms until 2024.
  let playTimer = null;

  function stopPlaying() {
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = null;
      playButton.textContent = 'Play';
    }
  }

  playButton.addEventListener('click', () => {
    if (playTimer) { stopPlaying(); return; }       // second click = pause
    setPeriod('year');
    if (state.year >= 2024) state.year = FIRST_YEAR - 1;  // restart from 2000
    playButton.textContent = 'Pause';
    playTimer = setInterval(() => {
      state.year += 1;
      slider.value = state.year;
      render();
      if (state.year >= 2024) stopPlaying();
    }, 650);
  });


  // ---------------------------------------------------------------------------
  // TOOLTIP (the small box that follows the mouse)
  // ---------------------------------------------------------------------------

  function showTip(event, html) {
    tip.innerHTML = html;
    tip.hidden = false;
    const box = tip.getBoundingClientRect();
    let x = event.clientX + 14, y = event.clientY + 14;
    if (x + box.width > innerWidth - 8) x = event.clientX - box.width - 14;   // flip left near the edge
    if (y + box.height > innerHeight - 8) y = event.clientY - box.height - 14; // flip up near the bottom
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  function hideTip() { tip.hidden = true; }

  function singleTipHTML(row) {
    if (state.change) {
      const key = state.exposure, w = changeWindows(key), p = changeParts(key, row);
      if (p.diff == null) return '<span class="m">No data for this comparison</span>';
      const fmt = x => perYear(key, x);
      return `<span class="v">${formatChange(key, p.diff)}</span><br>` +
        `<span class="m">${w.earlyLabel}: ${fmt(p.before)} → ${w.lateLabel}: ${fmt(p.after)}</span>`;
    }
    const value = formatValue(state.exposure, countyValue(state.exposure, row));
    const when = state.allYears ? 'per-year avg' : state.year;
    return `<span class="v">${value}</span> <span class="m">${when}</span>`;
  }

  // Compound tooltip: each selected hazard's days, then the overlap result.
  function compoundTipHTML(row) {
    const y = yearIndex();
    const lines = selectedKeys().map(k => {
      const bit = hazardBit(k);
      let days;
      if (!state.allYears) {
        days = hasData(row, y, bit) ? formatDays(daysWithAll(row, y, bit)) : 'no data';
      } else {
        const per = YEARS.map((_, yy) => hasData(row, yy, bit) ? daysWithAll(row, yy, bit) : null).filter(v => v != null);
        days = per.length ? formatDays(d3.mean(per)) + '/yr' : 'no data';
      }
      return `<div class="h"><span class="m">${hazardLabel(k)}</span><span class="v">${days}</span></div>`;
    });

    const value = compoundValue(row);
    let result;
    if (value == null) result = 'No data for this selection';
    else if (state.overlap === 'sameDay') {
      result = `Same-day overlap: <b>${formatDays(value)}${state.allYears ? '/yr' : ''}</b>`;
    } else if (!state.allYears) {
      result = value ? '<b>All selected hazards occurred</b>' : 'Not all selected hazards occurred';
    } else {
      const years = overlapTable()[row].filter(v => v != null).length;
      result = `All occurred in <b>${value} of ${years} years</b>`;
    }
    const when = state.allYears ? '2000–2024' : state.year;
    return `<span class="m">${when}</span>${lines.join('')}<div style="margin:4px 0">${result}</div>`;
  }


  // ---------------------------------------------------------------------------
  // 4. THE MAP (drawn once; render() only changes the fill colors)
  // ---------------------------------------------------------------------------

  // Keep the lower 48 only (drop Alaska, Hawaii and territories by state FIPS).
  const NOT_CONUS = ['02', '15', '72', '60', '66', '69', '78'];
  const isConus = geometry => !NOT_CONUS.includes(geometry.id.slice(0, 2));

  // TopoJSON -> GeoJSON features (one per county).
  const counties = topojson.feature(TOPO, {
    type: 'GeometryCollection',
    geometries: TOPO.objects.counties.geometries.filter(isConus)
  }).features;

  // State borders: a single line through every edge shared by two states.
  const stateBorders = topojson.mesh(TOPO, {
    type: 'GeometryCollection',
    geometries: TOPO.objects.states.geometries.filter(isConus)
  }, (a, b) => a !== b);

  // The shapes are already projected to screen coordinates, so geoPath()
  // needs no projection. It turns a shape into an SVG path string ("M10,20L...").
  const path = d3.geoPath();

  // Size the SVG to fit the lower 48 exactly.
  const [[x0, y0], [x1, y1]] = path.bounds({ type: 'FeatureCollection', features: counties });
  const pad = 4;
  const mapSvg = d3.select('#map').append('svg')
    .attr('viewBox', [x0 - pad, y0 - pad, (x1 - x0) + pad * 2, (y1 - y0) + pad * 2])
    .attr('role', 'img');

  // One <path> per county.
  const countyPaths = mapSvg.append('g')
    .selectAll('path')
    .data(counties)
    .join('path')
      .attr('class', 'c')
      .attr('d', path)
      .on('mousemove', (event, county) => {
        const row = rowOf.get(county.id);
        if (row == null) return;
        const pop = D.pop[row] != null ? formatThousands(D.pop[row]) : '—';
        const body = state.mode === 'compound' ? compoundTipHTML(row) : singleTipHTML(row) + '<br>';
        showTip(event,
          `<b>${D.name[row] ?? county.id}</b><br>${body}` +
          `<span class="m">Pop ${pop} · AC ${D.ac[row] ?? '—'}%</span>`);
      })
      .on('mouseleave', hideTip)
      .on('click', (event, county) => {
        const row = rowOf.get(county.id);
        if (row == null) return;
        state.county = row;
        renderCountyPanel();
        renderHelene();
        drawSelectedOutline();
      });

  mapSvg.append('path').attr('class', 'states').attr('d', path(stateBorders));

  // Thick outline around the selected county (drawn on top).
  const selectedLayer = mapSvg.append('g');
  function drawSelectedOutline() {
    const feature = counties.find(c => c.id === D.fips[state.county]);
    selectedLayer.selectAll('path')
      .data(feature ? [feature] : [])
      .join('path')
        .attr('class', 'sel')
        .attr('d', path);
  }


  // ---------------------------------------------------------------------------
  // COLOR SCALE
  // Split the sorted values into up to 7 groups of about equal size
  // (quantiles) and give each group one step of a color ramp.
  //
  // For day counts, 0 means "no exposure". Those counties get a neutral color
  // and are left out of the quantiles, so sparse hazards (tropical cyclones,
  // drought) don't collapse every cut point to 0. (Suggested by Caleb, Oct 22.)
  // ---------------------------------------------------------------------------

  function makeColorScale(sortedValues, ramp, decimals) {
    const cuts = [1, 2, 3, 4, 5, 6].map(i => d3.quantileSorted(sortedValues, i / 7));

    // Round them, drop duplicates, and drop any cut at or below the minimum.
    const thresholds = [...new Set(cuts.map(c => +c.toFixed(decimals)))]
      .filter(c => c > sortedValues[0]);

    const groups = thresholds.length + 1;
    // Start at 0.35 so the lightest group stays clearly different from the grey used for 0.
    const colors = d3.range(groups).map(i => ramp(groups === 1 ? 0.75 : 0.35 + 0.6 * i / (groups - 1)));

    // scaleThreshold: value below thresholds[0] -> colors[0], and so on.
    return d3.scaleThreshold().domain(thresholds).range(colors);
  }

  // Change view: a diverging scale centred on 0, colored with the exposure's
  // palette from CHANGE_RAMPS (near-white = little change). The step is a "nice" number
  // (1, 2, 5, 10 ...) so that 3 steps cover about 80% of counties; the rest
  // fall in the darkest end colors.
  function makeDivergingScale(values, spec) {
    const sizes = values.map(Math.abs).sort(d3.ascending);
    const reach = d3.quantileSorted(sizes, 0.8) || d3.max(sizes) || 1;
    const step = d3.tickStep(0, reach, 3);
    const cuts = [-3, -2, -1, 1, 2, 3].map(k => +(k * step).toPrecision(6));
    // i = 0 is the biggest decrease, i = 6 the biggest increase.
    const colors = d3.range(7).map(i => {
      const towardMore = 0.08 + 0.84 * i / 6;         // 0.08 … 0.92: skip the very darkest ends
      return spec.ramp(spec.moreAt === 1 ? towardMore : 1 - towardMore);
    });
    return { scale: d3.scaleThreshold().domain(cuts).range(colors), step };
  }

  // What the map shows right now: one value per county, plus how to color it.
  function mapLayer() {
    if (state.mode === 'compound') {
      const binary = state.overlap === 'sameYear' && !state.allYears;
      return {
        values: D.fips.map((_, row) => compoundValue(row)),
        ramp: COMPOUND_RAMP,
        zeroIsNone: true,
        binary,
        zeroLabel: binary ? 'Not all occurred' : (state.overlap === 'sameYear' ? '0 years' : '0 days'),
        decimals: state.overlap === 'sameDay' && state.allYears ? 1 : 0
      };
    }
    const key = state.exposure, info = varInfo(key);
    const values = D.fips.map((_, row) => countyValue(key, row));
    if (state.change) return { values, diverging: true };
    const max = d3.max(values) ?? 0;
    return {
      values,
      ramp: RAMPS[key],
      zeroIsNone: info.kind === 'days' || info.kind === 'sum',   // 0 = none, shown grey
      binary: false,
      zeroLabel: info.kind === 'sum' ? 'None' : '0 days',
      decimals: info.kind === 'sum' ? 2 : (info.kind === 'days' && state.allYears && max < 20 ? 1 : 0)
    };
  }

  function renderMap() {
    const layer = mapLayer();
    const { values } = layer;
    const noDataColor = cssColor('--na'), zeroColor = cssColor('--zero');

    if (layer.diverging) {
      const present = values.filter(v => v != null);
      const spec = changeSpec(state.exposure);
      const { scale, step } = makeDivergingScale(present.length ? present : [1], spec);
      countyPaths.attr('fill', county => {
        const row = rowOf.get(county.id);
        const v = row == null ? null : values[row];
        return v == null ? noDataColor : scale(v);
      });
      const fmt = d3.format(`.${d3.precisionFixed(step)}f`);
      const signed = x => (x > 0 ? '+' : x < 0 ? '−' : '') + fmt(Math.abs(x));
      const cuts = scale.domain();
      const items = scale.range().map((c, i) => ({ color: c, label:
        i === 0 ? '< ' + signed(cuts[0])
        : i === cuts.length ? '≥ ' + signed(cuts[i - 1])
        : i === 3 ? '±' + fmt(step)
        : signed(cuts[i - 1]) + ' to ' + signed(cuts[i]) }));
      // Words at each end ("fewer" … "more") so the direction doesn't depend on color.
      items.unshift({ word: spec.lessWord });
      items.push({ word: spec.moreWord });
      d3.select('#ramp').selectAll('div')
        .data(items)
        .join('div')
          .html(item => item.word
            ? `<i class="end"></i><span class="w">${item.word}</span>`
            : `<i style="background:${item.color}"></i>${item.label}`);
      return;
    }

    const isZero = v => layer.zeroIsNone && v === 0;
    const colored = values.filter(v => v != null && !isZero(v)).sort(d3.ascending);


    const color = colored.length ? makeColorScale(colored, layer.ramp, layer.decimals) : null;
    countyPaths.attr('fill', county => {
      const row = rowOf.get(county.id);
      const v = row == null ? null : values[row];
      if (v == null) return noDataColor;
      if (isZero(v)) return zeroColor;
      return color ? color(v) : zeroColor;
    });

    // Legend: an optional zero swatch, then one swatch + label per color group.
    const items = [];
    if (layer.zeroIsNone && values.some(v => v === 0)) items.push({ zero: true, label: layer.zeroLabel });
    if (color && layer.binary) {
      items.push({ color: color.range()[0], label: 'All occurred' });
    } else if (color) {
      const cuts = color.domain(), min = colored[0], max = colored[colored.length - 1];
      const fmt = d3.format(`,.${layer.decimals}f`);
      // Whole-number counts (days in one year, number of years) read better as
      // "1", "2–3", "≥ 4" than as "< 2.0", so label each group by the integers it holds.
      const integers = colored.every(Number.isInteger) && cuts.every(Number.isInteger);
      const range = (lo, hi) => lo >= hi ? fmt(lo) : `${fmt(lo)}–${fmt(hi)}`;
      color.range().forEach((c, i) => {
        let label;
        if (cuts.length === 0) label = range(min, max);
        else if (integers) {
          const lo = i === 0 ? min : cuts[i - 1];
          const hi = i === cuts.length ? max : cuts[i] - 1;
          label = i === cuts.length && hi > lo ? '≥ ' + fmt(lo) : range(lo, hi);
        }
        else if (i === 0) label = '< ' + fmt(cuts[0]);
        else if (i === cuts.length) label = '≥ ' + fmt(cuts[i - 1]);
        else label = fmt(cuts[i - 1]) + '–' + fmt(cuts[i]);
        items.push({ color: c, label });
      });
    }
    if (!items.length) items.push({ text: 'No data for this selection in ' + state.year });
    d3.select('#ramp').selectAll('div')
      .data(items)
      .join('div')
        .html(item => item.text ? `<span class="m">${item.text}</span>`
          : item.zero ? `<i class="z"></i>${item.label}`
          : `<i style="background:${item.color}"></i>${item.label}`);
  }


  // ---------------------------------------------------------------------------
  // CHART HELPERS
  // ---------------------------------------------------------------------------

  // Clear a container and add an SVG with an inner <g> shifted by the margins.
  function makeChartFrame(selector, width, height, margin) {
    const container = d3.select(selector);
    container.selectAll('svg').remove();
    return container.append('svg')
        .attr('viewBox', [0, 0, width, height])
        .attr('width', '100%')
        .style('display', 'block')
      .append('g')
        .attr('transform', `translate(${margin.left},${margin.top})`);
  }

  // Line chart over the 25 years. `series` is a list of
  // {name, values (25 numbers), color, dashed?, endDot?}.
  function lineChart(selector, series, { width = 520, height = 230, format }) {
    const margin = { left: 46, right: 14, top: 10, bottom: 26 };
    const innerW = width - margin.left - margin.right;
    const innerH = height - margin.top - margin.bottom;
    const g = makeChartFrame(selector, width, height, margin);

    // Scales turn data values into pixel positions.
    const allValues = series.flatMap(s => s.values).filter(v => v != null);
    const x = d3.scaleLinear().domain([2000, 2024]).range([0, innerW]);
    const highest = d3.max(allValues);
    const y = d3.scaleLinear()
      .domain([Math.min(0, d3.min(allValues) ?? 0), highest > 0 ? highest : 1])
      .nice()
      .range([innerH, 0]);                           // SVG y grows downward, so flip

    // Grid lines and axes.
    g.append('g').attr('class', 'grid')
      .selectAll('line').data(y.ticks(4)).join('line')
        .attr('x1', 0).attr('x2', innerW).attr('y1', y).attr('y2', y);
    g.append('g').attr('class', 'axis')
      .attr('transform', `translate(0,${innerH})`)
      .call(d3.axisBottom(x).tickValues([2000, 2006, 2012, 2018, 2024]).tickFormat(d3.format('d')).tickSizeOuter(0));
    g.append('g')
      .call(d3.axisLeft(y).ticks(4).tickSize(0).tickFormat(d3.format(y.domain()[1] >= 1000 ? '~s' : '~g')))   // '~s' would print 0.12 as "120m"
      .call(axis => axis.select('.domain').remove())
      .selectAll('text').attr('x', -6);

    // d3.line() turns an array of numbers into an SVG path; nulls make gaps.
    const line = d3.line()
      .defined(v => v != null)
      .x((v, i) => x(YEARS[i]))
      .y(v => y(v));

    for (const s of series) {
      g.append('path')
        .attr('d', line(s.values))
        .attr('fill', 'none')
        .attr('stroke', s.color)
        .attr('stroke-width', 2)
        .attr('stroke-dasharray', s.dashed ? '5,4' : null)
        .attr('stroke-linejoin', 'round');

      if (s.endDot) {                                // dot on the last real value
        const last = s.values.map((v, i) => v != null ? i : -1).filter(i => i >= 0).pop();
        if (last != null) {
          g.append('circle')
            .attr('cx', x(YEARS[last])).attr('cy', y(s.values[last])).attr('r', 4)
            .attr('fill', s.color).attr('stroke', cssColor('--surface')).attr('stroke-width', 2);
        }
      }
    }

    // Hover: a dashed vertical line, a dot per series, and a tooltip.
    const crosshair = g.append('line')
      .attr('y1', 0).attr('y2', innerH)
      .attr('stroke', cssColor('--ink-3')).attr('stroke-dasharray', '2,3')
      .style('opacity', 0);
    const hoverDots = g.append('g');

    g.append('rect')                                 // invisible box that catches the mouse
      .attr('width', innerW).attr('height', innerH).attr('fill', 'transparent')
      .on('mousemove', event => {
        const [mouseX] = d3.pointer(event);
        const year = Math.round(x.invert(mouseX));   // pixel -> year
        const i = year - FIRST_YEAR;
        if (i < 0 || i >= YEARS.length) return;
        crosshair.attr('x1', x(year)).attr('x2', x(year)).style('opacity', 1);
        hoverDots.selectAll('circle')
          .data(series.filter(s => s.values[i] != null))
          .join('circle')
            .attr('cx', x(year)).attr('cy', s => y(s.values[i])).attr('r', 4)
            .attr('fill', s => s.color).attr('stroke', cssColor('--surface')).attr('stroke-width', 2);
        showTip(event, `<b>${year}</b>` + series.map(s =>
          `<br><span class="m">${s.name}</span> <span class="v">${format(s.values[i])}</span>`).join(''));
      })
      .on('mouseleave', () => {
        crosshair.style('opacity', 0);
        hoverDots.selectAll('*').remove();
        hideTip();
      });
  }

  // Bar chart of 12 monthly values with slightly rounded tops.
  function barChart(selector, values, { width = 520, height = 230, format, color }) {
    const margin = { left: 46, right: 10, top: 10, bottom: 26 };
    const innerW = width - margin.left - margin.right;
    const innerH = height - margin.top - margin.bottom;
    const g = makeChartFrame(selector, width, height, margin);
    const safe = values.map(v => v ?? 0);

    const x = d3.scaleBand().domain(MONTHS).range([0, innerW]).paddingInner(0.22).paddingOuter(0.1);
    const y = d3.scaleLinear()
      .domain([Math.min(0, d3.min(safe)), d3.max(safe) || 1])
      .nice()
      .range([innerH, 0]);

    g.append('g').attr('class', 'grid')
      .selectAll('line').data(y.ticks(4)).join('line')
        .attr('x1', 0).attr('x2', innerW).attr('y1', y).attr('y2', y);
    g.append('g').attr('class', 'axis')
      .attr('transform', `translate(0,${y(0)})`)
      .call(d3.axisBottom(x).tickSizeOuter(0).tickSize(0))
      .selectAll('text').attr('dy', '1.1em');
    g.append('g')
      .call(d3.axisLeft(y).ticks(4).tickSize(0).tickFormat(d3.format('~g')))
      .call(axis => axis.select('.domain').remove())
      .selectAll('text').attr('x', -6);

    // Each bar is a path so the end away from zero can be rounded (radius 3).
    const radius = 3;
    function barPath(value, i) {
      const left = x(MONTHS[i]), w = x.bandwidth();
      const base = y(0), end = y(value);
      const top = Math.min(base, end), h = Math.abs(end - base), r = Math.min(radius, h);
      return value >= 0
        ? `M${left},${base}V${top + r}Q${left},${top} ${left + r},${top}H${left + w - r}Q${left + w},${top} ${left + w},${top + r}V${base}Z`
        : `M${left},${base}V${top + h - r}Q${left},${top + h} ${left + r},${top + h}H${left + w - r}Q${left + w},${top + h} ${left + w},${top + h - r}V${base}Z`;
    }
    g.append('g').selectAll('path').data(safe).join('path')
      .attr('fill', color)
      .attr('d', barPath);

    // Invisible full-height hover targets, wider than the bars.
    g.append('g').selectAll('rect').data(values).join('rect')
      .attr('x', (v, i) => x(MONTHS[i]) - x.step() * x.paddingInner() / 2)
      .attr('width', x.step()).attr('y', 0).attr('height', innerH)
      .attr('fill', 'transparent')
      .on('mousemove', (event, v) => {
        const i = values.indexOf(v);
        showTip(event, `<b>${MONTHS[i]}</b><br><span class="v">${format(v)}</span>`);
      })
      .on('mouseleave', hideTip);
  }


  // ---------------------------------------------------------------------------
  // 5. RENDER — redraw everything from `state`
  // ---------------------------------------------------------------------------

  function setText(id, text) { document.getElementById(id).textContent = text; }
  function setHTML(id, html) { document.getElementById(id).innerHTML = html; }

  function renderCountyFacts(row) {
    setText('cname', D.name[row] ?? ('County ' + D.fips[row]));
    setText('cfips', 'FIPS ' + D.fips[row]);
    setHTML('fpop', D.pop[row] != null ? d3.format('.3~s')(D.pop[row]).replace('G', 'B') : '—');
    setHTML('fac',  D.ac[row]  != null ? D.ac[row]  + '<small>%</small>' : '—');
    setHTML('fpov', D.pov[row] != null ? D.pov[row] + '<small>%</small>' : '—');
  }

  function renderCountyPanel() {
    const row = state.county;
    renderCountyFacts(row);
    const note = document.getElementById('cnote');

    if (state.mode === 'compound') {
      // Trend: same-day overlap days per year, this county vs the CONUS average.
      const { sameDay, sameYear } = compoundTables();
      setText('trendTitle', `Same-day overlap days per year`);
      lineChart('#trend', [
        { name: 'This county', values: sameDay[row], color: cssColor('--accent'), endDot: true },
        { name: 'CONUS avg', values: averageByYear(sameDay), color: cssColor('--ink-3'), dashed: true }
      ], { width: 420, height: 210, format: formatDays });

      const years = sameYear[row].filter(v => v != null);
      const both = d3.sum(years);
      const total = d3.sum(sameDay[row].filter(v => v != null));
      note.hidden = false;
      note.innerHTML = years.length
        ? `${selectionName()}: all occurred in <b>${both} of ${years.length} years</b>, with <b>${formatDays(total)}</b> of same-day overlap in total.`
        : `No data for ${selectionName()} in this county.`;
      return;
    }

    const key = state.exposure, info = varInfo(key);
    note.hidden = !state.change;
    if (state.change) {
      const w = changeWindows(key), p = changeParts(key, row);
      note.innerHTML = p.diff == null
        ? 'Not enough years with data to compare.'
        : `${w.earlyLabel} average: <b>${perYear(key, p.before)}</b> → ${w.lateLabel}: ` +
          `<b>${perYear(key, p.after)}</b> (change <b>${formatChange(key, p.diff)}</b>)`;
    }
    setText('trendTitle', info.label + (info.kind === 'mean' ? ', annual mean' : ' per year'));
    lineChart('#trend', [
      { name: 'This county', values: D.county[key][row], color: cssColor('--accent'), endDot: true },
      { name: 'CONUS avg', values: averageByYear(D.county[key]), color: cssColor('--ink-3'), dashed: true }
    ], { width: 420, height: 210, format: x => formatValue(key, x) });
  }

  function renderNationalCharts() {
    const color = cssColor('--accent');

    if (state.mode === 'compound') {
      const table = overlapTable();
      const counts = YEARS.map((_, y) => table.filter(r => r[y] > 0).length);
      const fmtCounties = x => x == null ? '—' : formatThousands(x) + ' counties';
      const rule = state.overlap === 'sameDay' ? 'with at least one same-day overlap' : 'where all selected hazards occurred';
      setText('natTitle', `${selectionName()}: counties affected, by year`);
      setText('natSub', `Counties ${rule}, out of ${formatThousands(D.fips.length)}`);
      lineChart('#nat', [{ name: 'Counties', values: counts, color, endDot: true }], { format: fmtCounties });

      setText('monTitle', `${selectionName()}: seasonality`);
      setText('monSub', 'Percent of county-days with all selected hazards on the same day, 2000–2024');
      barChart('#mon', compoundMonthly(selectedBits()), { format: x => x == null ? '—' : x.toFixed(3) + '%', color });
      return;
    }

    const key = state.exposure, info = varInfo(key);
    const isPercent = info.kind === 'days', isSum = info.kind === 'sum';
    const format = x => {
      if (x == null) return '—';
      if (isPercent) return x.toFixed(2) + '%';
      return x.toFixed(isSum ? 3 : 1) + ' ' + info.unit;
    };

    // What the national and monthly numbers mean depends on the kind of exposure:
    //   days: percent of county-days; mean: average of every county-day;
    //   sum:  the average county's total (per year, or per calendar month)
    const text = {
      days: { title: 'share of all county-days, by year', sub: 'Percent of the ~1.1 million county-days in each year',
              series: 'Share of county-days', mon: 'Percent of county-days in each calendar month, 2000–2024' },
      mean: { title: 'CONUS mean, by year', sub: 'Mean of every county-day in the year',
              series: 'CONUS mean', mon: 'Mean by calendar month, 2000–2024' },
      sum:  { title: 'average county, by year', sub: 'The average county’s total for the year',
              series: 'Average county', mon: 'The average county’s total for each calendar month, 2000–2024' },
    }[info.kind];

    setText('natTitle', `${info.label}: ${text.title}`);
    setText('natSub', text.sub);
    lineChart('#nat', [
      { name: text.series, values: D.national[key], color, endDot: true }
    ], { format });

    setText('monTitle', `${info.label}: seasonality`);
    setText('monSub', text.mon);
    barChart('#mon', D.monthly[key], { format, color });
  }

  // "Orange = more heatwave days, purple = fewer." / "Red = warmer, blue = cooler."
  function changeColorNote(key) {
    const s = changeSpec(key), cap = w => w[0].toUpperCase() + w.slice(1);
    return s.what
      ? `${cap(s.more)} = more ${s.what}, ${s.less} = fewer.`
      : `${cap(s.more)} = ${s.moreWord}, ${s.less} = ${s.lessWord}.`;
  }

  function renderTitles() {
    setText('yrlab', state.change ? 'Change' : state.allYears ? '2000–24' : state.year);

    if (state.mode === 'compound') {
      const name = selectionName();
      if (state.overlap === 'sameDay') {
        setText('mapTitle', `${name}: same-day overlap, ` + (state.allYears ? 'average days per year' : state.year));
        setText('mapSub', 'Days when all selected hazards occurred in the county on the same day.');
      } else {
        setText('mapTitle', `${name}: same-year overlap, ` + (state.allYears ? 'number of years, 2000–2024' : state.year));
        setText('mapSub', state.allYears
          ? 'How many years every selected hazard occurred at least once in the county.'
          : 'Counties where every selected hazard occurred at least once during the year.');
      }
      return;
    }

    const info = varInfo(state.exposure);
    if (state.change) {
      const w = changeWindows(state.exposure);
      const diffs = D.fips.map((_, row) => changeValue(state.exposure, row)).filter(v => v != null);
      const up = diffs.filter(v => v > 0).length, down = diffs.filter(v => v < 0).length;
      const same = diffs.length - up - down;
      const pct = n => Math.round(100 * n / diffs.length) + '%';
      setText('mapTitle', `${info.label}: change, ${w.earlyLabel} → ${w.lateLabel}`);
      setText('mapSub', (info.kind === 'mean'
          ? `Average of ${w.lateLabel} minus average of ${w.earlyLabel}. `
          : `Average per year in ${w.lateLabel} minus ${w.earlyLabel}. `) +
        `Higher in ${pct(up)} of counties, lower in ${pct(down)}` +
        (same / diffs.length >= 0.05 ? `, unchanged in ${pct(same)}` : '') +
        `; median change ${formatChange(state.exposure, d3.median(diffs))}. ` +
        changeColorNote(state.exposure));
      return;
    }
    setText('mapTitle', info.label + (state.allYears
      ? (info.kind === 'mean' ? ', 25-year mean' : ', average per year')
      : ', ' + state.year));
    setText('mapSub', NOTES[state.exposure]);
  }

  function render() {
    renderTitles();
    renderMap();
    renderCountyPanel();
    renderNationalCharts();
    renderHelene();
    reportHeight();
  }


  // ---------------------------------------------------------------------------
  // IFRAME HEIGHT
  // When this page is inside an iframe (e.g. the ADRN Squarespace page), tell
  // the parent page how tall we are, so it can size the iframe with no
  // scrollbar. The parent needs the small listener script from the guide.
  // ---------------------------------------------------------------------------

  // Measure the content itself: document.scrollHeight can't be used, because it
  // is never smaller than the iframe, so the frame could grow but never shrink.
  const content = document.querySelector('.wrap');
  function reportHeight() {
    if (window.parent === window) return;
    const height = Math.ceil(content.getBoundingClientRect().height);
    window.parent.postMessage({ type: 'cce-explorer-height', height }, '*');
  }
  if (window.parent !== window && 'ResizeObserver' in window) {
    new ResizeObserver(reportHeight).observe(content);
  }


  // ---------------------------------------------------------------------------
  // 6. HURRICANE HELENE CASE STUDY
  // A table of western North Carolina counties in the Helene disaster area,
  // filled from the tropical-cyclone data, plus a button that shows 2024 on
  // the map. The numbers update by themselves when the data files change.
  // ---------------------------------------------------------------------------

  const HELENE_COUNTIES = [
    '37021', // Buncombe
    '37089', // Henderson
    '37087', // Haywood
    '37199', // Yancey
    '37121', // Mitchell
    '37011', // Avery
    '37189', // Watauga
    '37009', // Ashe
    '37111', // McDowell
    '37161', // Rutherford
    '37115', // Madison
    '37149'  // Polk
  ];
  const HELENE_YEAR = 2024;

  function showOnMap(row, { exposure = 'tc', year = HELENE_YEAR } = {}) {
    stopPlaying();
    setMode('single');
    setPeriod('year');
    state.exposure = exposure;
    buttonGroup.selectAll('button').attr('aria-pressed', b => b.key === state.exposure);
    state.year = year;
    slider.value = year;
    state.county = row;
    render();
    drawSelectedOutline();
    document.getElementById('mapTitle').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderHelene() {
    const panel = document.getElementById('helene');
    const tc = D.county.tc;
    if (!tc) { panel.hidden = true; return; }
    const y = HELENE_YEAR - FIRST_YEAR;
    const rows = HELENE_COUNTIES.map(f => rowOf.get(f)).filter(r => r != null);

    // Summary sentence, e.g. "11 of the 12 counties below record 1 tropical-cyclone
    // day in 2024, and Ashe records none".
    const shortName = r => (D.name[r] ?? D.fips[r]).replace(/ County, North Carolina$/, '');
    const withData = rows.filter(r => tc[r][y] != null);
    if (withData.length) {
      const common = d3.greatest(d3.rollups(withData, v => v.length, r => tc[r][y]), d => d[1])[0];
      const others = withData.filter(r => tc[r][y] !== common);
      const dayText = n => n === 0 ? 'no tropical-cyclone days' : `${n} tropical-cyclone day${n === 1 ? '' : 's'}`;
      let text = (others.length ? `${withData.length - others.length} of the ${withData.length}` : `all ${withData.length}`) +
        ` counties in the table record ${dayText(common)} in ${HELENE_YEAR}`;
      if (others.length) {
        text += ', and ' + others.map(r => `${shortName(r)} records ${tc[r][y] === 0 ? 'none' : dayText(tc[r][y])}`).join(', ');
      }
      document.getElementById('heleneSummary').textContent = text;
    }

    d3.select('#heleneRows').selectAll('tr')
      .data(rows)
      .join('tr')
        .attr('tabindex', 0)
        .attr('aria-selected', r => r === state.county)
        .html(r => {
          const series = tc[r].filter(v => v != null);
          return `<td>${shortName(r)}</td><td>${tc[r][y] ?? '—'}</td>` +
            `<td>${series.length ? d3.mean(series).toFixed(1) : '—'}</td>` +
            `<td>${series.filter(v => v > 0).length} of ${series.length}</td>`;
        })
        .on('click', (event, r) => showOnMap(r))
        .on('keydown', (event, r) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); showOnMap(r); } });
  }

  document.getElementById('heleneShow').addEventListener('click', () =>
    showOnMap(rowOf.get(HELENE_COUNTIES[0]) ?? state.county));


  // First draw, then redraw if the viewer switches light/dark theme
  // (chart colors are read from the CSS variables at draw time).
  render();
  drawSelectedOutline();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}