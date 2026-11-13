"""
screenshot_maps.py — save PNG images of the explorer's maps and charts, for
documentation, slides or reports.

It opens index.html in a hidden browser, sets the controls exactly as a person
would (exposure, year, compound hazards, overlap rule), and screenshots part of
the page. The images match the live site because they ARE the site.

One-time setup:
    pip install playwright
    python -m playwright install chromium

Examples (run from the repo folder):
    python scripts/screenshot_maps.py                                  # every shot in PRESETS below
    python scripts/screenshot_maps.py --exposure smoke --year 2023
    python scripts/screenshot_maps.py --exposure heat --average
    python scripts/screenshot_maps.py --compound heat,tc --overlap sameDay --year 2020
    python scripts/screenshot_maps.py --exposure tc --year 2005 --part page --dark

Exposure keys:  heat, cold, tc, drought, wbgt, utci, smoke, smoke_extreme, tornado
Compound keys:  heat, cold, tc, drought, smoke, smoke_extreme, tornado
Parts:          map (map + legend), county (county panel), charts (national +
                seasonality charts), controls, page (the whole page)

Images go into doc-images/ next to index.html unless you pass --out.
"""

import argparse
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
INDEX = HERE.parent / "index.html"

# Edit this list to choose what a plain `python scripts/screenshot_maps.py` makes.
# Each entry uses the same options as the command line.
PRESETS = [
    {"exposure": "heat", "year": 2023},
    {"exposure": "cold", "year": 2014},
    {"exposure": "tc", "average": True},
    {"exposure": "drought", "year": 2012},
    {"exposure": "wbgt", "average": True},
    {"exposure": "utci", "average": True},
    {"exposure": "smoke", "year": 2023},
    {"exposure": "smoke_extreme", "year": 2020},
    {"exposure": "tornado", "year": 2011},
    {"compound": "heat,tc", "overlap": "sameYear", "year": 2020},
    {"compound": "heat,tc", "overlap": "sameDay", "average": True},
    {"compound": "drought,smoke", "overlap": "sameDay", "year": 2021},
    {"compound": "heat,tornado", "overlap": "sameYear", "average": True},
]

PARTS = {
    "map": "section.panel >> nth=0",
    "county": "aside.county",
    "charts": ".row2",
    "controls": ".controls",
    "page": None,
}


def file_name(shot):
    """A readable name, e.g. smoke_2023.png or compound_heat+tc_sameDay_avg.png."""
    when = "avg" if shot.get("average") else str(shot.get("year", 2024))
    if shot.get("compound"):
        name = f"compound_{shot['compound'].replace(',', '+')}_{shot.get('overlap', 'sameYear')}_{when}"
    else:
        name = f"{shot.get('exposure', 'heat')}_{when}"
    if shot.get("county"):
        name += f"_{shot['county']}"
    part = shot.get("part", "map")
    if part != "map":
        name += f"_{part}"
    return name + ("_dark" if shot.get("dark") else "") + ".png"


def set_controls(page, shot):
    """Click the page's own controls, the same way a visitor would."""
    if shot.get("compound"):
        wanted = [k.strip() for k in shot["compound"].split(",")]
        page.click('#mode button[data-mode="compound"]')
        # Chips can't all be switched off at once (one must stay on), so turn the
        # wanted ones on first, then the unwanted ones off.
        page.evaluate("""wanted => {
            const chips = [...document.querySelectorAll('#hazards button')];
            const key = b => d3.select(b).datum().key;
            const on = b => b.getAttribute('aria-pressed') === 'true';
            chips.filter(b => wanted.includes(key(b)) && !on(b)).forEach(b => b.click());
            chips.filter(b => !wanted.includes(key(b)) && on(b)).forEach(b => b.click());
            const missing = wanted.filter(k => !chips.some(b => key(b) === k));
            if (missing.length) throw new Error('Unknown compound hazard: ' + missing.join(', '));
        }""", wanted)
        page.click(f'#overlap button[data-overlap="{shot.get("overlap", "sameYear")}"]')
    else:
        page.evaluate("""key => {
            const btn = [...document.querySelectorAll('#vars button')].find(b => d3.select(b).datum().key === key);
            if (!btn) throw new Error('Unknown exposure: ' + key);
            btn.click();
        }""", shot.get("exposure", "heat"))

    # Year slider, then the 25-year average toggle if asked for
    page.evaluate("""year => {
        const s = document.getElementById('year');
        s.value = year;
        s.dispatchEvent(new Event('input'));
    }""", int(shot.get("year", 2024)))
    if shot.get("average"):
        page.click("#allyrs")

    # Optional: select a county by FIPS code (fills the county panel, outlines it on the map)
    if shot.get("county"):
        page.evaluate("""fips => {
            const path = [...document.querySelectorAll('#map path.c')].find(p => d3.select(p).datum().id === fips);
            if (!path) throw new Error('No county with FIPS ' + fips);
            path.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        }""", shot["county"])

    page.mouse.move(0, 0)            # keep the hover tooltip out of the picture
    page.wait_for_timeout(300)       # let the charts finish redrawing


def take(browser, shot, out_dir, width, scale):
    page = browser.new_page(viewport={"width": width, "height": 1000}, device_scale_factor=scale,
                            color_scheme="dark" if shot.get("dark") else "light")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(INDEX.as_uri())
    page.wait_for_selector("#map path.c", timeout=30000)   # map drawn = data loaded
    set_controls(page, shot)
    if errors:
        raise RuntimeError(f"The page reported an error: {errors[0]}")

    path = out_dir / file_name(shot)
    selector = PARTS[shot.get("part", "map")]
    if selector is None:
        page.screenshot(path=str(path), full_page=True)
    else:
        page.locator(selector).screenshot(path=str(path))
    page.close()
    print("  saved", path)


def main():
    p = argparse.ArgumentParser(description="Save PNG images of the CCE Exposure Explorer.")
    p.add_argument("--exposure", help="single-exposure map: heat, cold, tc, drought, wbgt, utci, smoke, smoke_extreme, tornado")
    p.add_argument("--compound", help="compound map: comma-separated hazards, e.g. heat,tc")
    p.add_argument("--overlap", choices=["sameYear", "sameDay"], default="sameYear")
    p.add_argument("--year", type=int, default=2024)
    p.add_argument("--average", action="store_true", help="use the 25-year view instead of one year")
    p.add_argument("--county", help="select a county by 5-digit FIPS, e.g. 37189")
    p.add_argument("--part", choices=list(PARTS), default="map")
    p.add_argument("--dark", action="store_true", help="dark theme")
    p.add_argument("--width", type=int, default=1280, help="browser width in pixels (layout)")
    p.add_argument("--scale", type=float, default=2, help="pixel density: 2 = sharp for documents")
    p.add_argument("--out", default=str(HERE.parent / "doc-images"))
    a = p.parse_args()

    if a.exposure or a.compound:
        shots = [{k: v for k, v in vars(a).items() if k in
                  ("exposure", "compound", "overlap", "year", "average", "county", "part", "dark") and v not in (None, False)}]
    else:
        shots = PRESETS

    out_dir = Path(a.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    print(f"Making {len(shots)} image(s) from {INDEX}")
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for shot in shots:
            try:
                take(browser, shot, out_dir, a.width, a.scale)
            except Exception as e:          # e.g. a misspelled exposure or FIPS code
                reason = str(e).split("Error: ")[-1].splitlines()[0]
                print(f"  skipped {file_name(shot)}: {reason}")
        browser.close()


if __name__ == "__main__":
    main()
