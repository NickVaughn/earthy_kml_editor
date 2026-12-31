# Earthy - a KML/KMZ viewer and editor

A lean, cross-platform desktop **KML/KMZ viewer and editor** — a small,
self-hostable alternative for looking at and editing placemarks, paths, and
polygons on a 3D globe.

> ⚠️ **Work in progress.** This is early software (currently `v0.12.0`). Editing
> is functional, but expect rough edges, missing features, and breaking changes.
> There are no stability or data-safety guarantees yet — keep backups of any KML
> you care about.

## About this project (please read)

This project is **100% "vibe-coded."** The human author does **not** speak
JavaScript/TypeScript fluently and drove the whole thing conversationally with an
AI coding assistant (Claude Opus and Fable). That means:

- The code may not follow idiomatic JS/TS conventions in places.
- Architectural decisions were made pragmatically, not always from deep
  ecosystem expertise.
- Review it with that context in mind before relying on it, and please be kind
  (but specific!) in any feedback or issues.

It works and it's tested, but it's a hobby/learning artifact first.

## What it does (so far)

- Open and view KML/KMZ files (round-trip faithful save — it tries hard not to
  drop anything it doesn't understand).
- Draw and edit points, lines, and polygons directly on the globe, including
  freehand **Shift-drag** sketching and square vertex handles.
- **Add features from coordinates** (**XY** in the toolbar, or **File ▸ Add
  Coordinates or WKT…**). Type or paste one point per line, as
  `latitude, longitude` or as WGS84 UTM `zone, northing, easting`, or any WKT
  geometry: points, lines, polygons with holes, and their multi-part types.
  WKT is lon/lat, or UTM with an `SRID=326xx;` / `SRID=327xx;` prefix. A preview
  shows how each entry was read before it is added.
- A layer tree with multi-select, drag-to-reorder, folders, visibility toggles,
  and right-click menus. Drag whole files to set draw order: files lower in the
  list paint over the ones above them.
- Restyle features or whole folders — a single uniform style, or colour-by-field
  categorization (like the import flow).
- Save a colour-by-field mapping (per-value colours, labels and opacities) as a
  named **style preset**, from either the import or the restyle dialog, and
  apply it to another layer or import. Values are matched by field value;
  ones the preset doesn't know are styled from its ramp. Presets travel as
  small JSON files for sharing — **File ▸ Export / Import Style Presets…**, or
  **Export…** beside a picked preset for just that one.
- Edit names and descriptions; per-feature balloons.
- A **ruler** like Google Earth's (📏 in the toolbar, or **M**), with Line,
  Path, Polygon, Circle, 3D path and 3D polygon tabs. It reads map length,
  ground length along the terrain, heading, perimeter, area, radius and
  circumference, in metric or imperial units. Distances are ellipsoidal
  geodesics and areas are exact on WGS84; the 3D tabs measure straight-line
  distances through points picked on terrain or 3D buildings. Points can be
  dragged afterwards, and **Save** adds the measurement to the file as a
  feature.
- **Place-name search** (the box in the toolbar, or **Ctrl/Cmd+F**): type a
  town, park, peak or address, press Enter, and the globe flies there, with
  the other matches listed to pick from. OpenStreetMap's Nominatim is the
  keyless default; with an ion token the Cesium ion geocoder is offered too
  (Search menu), and OpenStreetMap misses fall through to it.
- Import other vector formats (via GDAL) with categorized styling.
- **Import rasters** (GeoTIFF and friends). Small ones drape as a single image
  embedded in the file; large ones can be tiled into a zoom pyramid instead of
  being scaled down — saved as a KML super-overlay, so a tiled raster stays
  portable and opens in Google Earth at full detail. Long imports show progress
  and can be cancelled.
- **Web tile layers** (File ▸ Add Tile Layer…). Point at an XYZ tile URL
  (`{z}`/`{x}`/`{y}`, or `{-y}` for TMS) or at a WMTS or WMS service and the
  layer streams into the list, stacked in list order like any other overlay.
  Only the URL is stored, so it saves in plain KML and reloads next time.
  Tilesets must be Web Mercator (a WMS may also be plain lon/lat); past a
  tileset's zoom range the nearest level is stretched to fit.
  A layer can be told not to load at wide views, for servers too slow to
  draw them.
- **Optional 3D terrain** — real relief toggled live from the Terrain menu.
  AWS Terrarium tiles are built in and keyless, with decode-time repair of the
  source's coastal defects and optional sea-floor rendering; with a free
  [Cesium ion](https://ion.cesium.com) token, Cesium World Terrain (with its
  water mask) and Cesium World Bathymetry stream instead. Vector features
  drape onto the relief, and the cursor readout reports elevation both as
  height above mean sea level and above the ellipsoid, using a bundled EGM96
  geoid grid.
- **Optional coastline mask** — download GSHHG coastline polygons once (Terrain
  menu) and the ocean is clipped to sea level even where the elevation data
  disagrees with the real coast.
- Undo/redo throughout, keyboard shortcuts, and a stack of basemaps: Esri and
  OpenStreetMap keyless; ion satellite (Google), Sentinel-2, NASA's Earth at
  Night, and Google Photorealistic 3D with an ion token; Google Hybrid /
  Roadmap / Terrain with a Google Maps key.
- **Place labels over any basemap** — **View ▸ Show Place Labels** draws
  place names (cities, water bodies, and so on) above the imagery and any
  ground overlays. **View ▸ Label Source** picks Google labels and roads via
  Cesium ion (the default, with an ion token) or Esri Boundaries and Places
  (keyless, and the fallback without a token). Photorealistic 3D meshes hide
  them, as they hide the basemap.

## API keys (all optional)

Everything works keyless (Esri imagery + AWS terrain). Two keys unlock more:

- `EARTHY_ION_TOKEN` — a [Cesium ion](https://ion.cesium.com) access token
  (free Community tier). Unlocks Cesium World Terrain, World Bathymetry (add it
  to your ion assets from the Asset Depot first), the ion basemaps, the
  Google place labels, and the Cesium ion place-name search.
- `EARTHY_GOOGLE_MAPS_API_KEY` — a Google Maps Platform key with the Map Tiles
  API enabled. Unlocks the Google Hybrid / Roadmap / Terrain basemaps.

Set them either as environment variables (a shell export or an `.envrc`, which
is what `npm run dev` picks up) or in Earthy's own keys file — **File ▸ API
Keys…** opens it, with the names commented in place. The file matters for an
installed app: launched from Finder, the Dock or the Start menu it inherits no
shell environment, so `.envrc` never reaches it. Environment variables win over
the file, and both are read at launch, so restart after changing either.

The keys file is `~/Library/Application Support/Earthy/keys.env` on macOS and
`%APPDATA%\Earthy\keys.env` on Windows. Keys stay on the machine; they are never
built into the app.

## Installing on Windows

Each new version is published as a
[release](https://github.com/NickVaughn/earthy_kml_editor/releases) with the
Windows installer attached. Between releases, the
[Windows workflow](https://github.com/NickVaughn/earthy_kml_editor/actions/workflows/windows.yml)
tests every push to `master` on Windows and builds an installer: open the
latest run and download **Earthy-Windows-installer** under Artifacts.

The installer is per-user and needs no administrator rights. It is not
code-signed, so SmartScreen warns on first run: **More info ▸ Run anyway**. It
associates `.kml` and `.kmz` with Earthy.

## Built with

Earthy stands entirely on the shoulders of these projects — huge thanks to their
authors and communities:

- **[CesiumJS](https://cesium.com/cesiumjs/)** — the 3D globe and geospatial
  rendering engine.
- **[GDAL](https://gdal.org/) via [gdal3.js](https://gdal3.js.org)** — vector
  format reading/conversion (GDAL + [PROJ](https://proj.org) +
  [GEOS](https://libgeos.org), compiled to WebAssembly).
- **[Electron](https://www.electronjs.org)** — the cross-platform desktop shell.
- **[React](https://react.dev)** — the user interface.
- **[react-arborist](https://github.com/brimdata/react-arborist)** — the layer
  tree.
- **[Zustand](https://github.com/pmndrs/zustand)** — state management.
- **[@xmldom/xmldom](https://github.com/xmldom/xmldom)** — KML/XML parsing and
  serialization.
- **[JSZip](https://stuk.github.io/jszip/)** — reading/writing KMZ archives.
- **[electron-store](https://github.com/sindresorhus/electron-store)** —
  persistent settings.
- **[DOMPurify](https://github.com/cure53/DOMPurify)** — HTML sanitization (via
  CesiumJS).

Tooling: **[Vite](https://vite.dev)** / **[electron-vite](https://electron-vite.org)**,
**[Vitest](https://vitest.dev)**, **[TypeScript](https://www.typescriptlang.org)**,
and **[ESLint](https://eslint.org)**.

## Development

```bash
npm install
npm run dev        # launch the app in dev mode
npm test           # run the test suite
npm run build      # build for production
npm run make       # build a distributable (macOS dmg, see electron-builder.yml)
npm run make:win   # build the Windows installer (on Windows; elsewhere needs Wine)
```

To use Earthy as an installed app while working on it:

```bash
npm run install-local   # macOS: build and replace /Applications/Earthy.app (~8 s)
```

It quits a running copy first, so re-run it whenever you want the installed
app to catch up with the code. `npm run make` is the other path — it writes a
`.dmg` to `release/` for handing to someone else, and takes considerably
longer because of the compression.

An installed app reads its keys from the keys file above, not from your shell.

## License

Earthy's own source code is licensed under the **PolyForm Noncommercial License
1.0.0** — free for noncommercial use. See [LICENSE](./LICENSE).

Note: this is a _source-available, noncommercial_ license, **not** an
OSI-approved "open source" license (open source licenses can't restrict
commercial use).

Earthy bundles third-party components that remain under their own licenses (MIT,
Apache-2.0, and LGPL-2.1 for the GDAL/GEOS stack). Those licenses are **not**
changed by Earthy's license. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

_Not legal advice — if you plan to redistribute, review the licensing yourself._
