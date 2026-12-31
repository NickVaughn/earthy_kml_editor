import { useEffect, useRef, useCallback, useState } from 'react';
import { useStore } from '@renderer/state/store';
import { GlobeRenderer } from '@renderer/globe/GlobeRenderer';
import { basemapById, buildLabels } from '@renderer/globe/imagery';
import { effectiveLabelSource, labelSourceLabel } from '@shared/labels';
import { terrainProviderFor } from '@renderer/globe/terrain';
import { loadGeoid, geoidHeight } from '@renderer/model/geoid';
import type { AppSettings } from '@shared/ipc';
import { resolveBalloonHtml } from '@renderer/model/balloon';
import { paddedBounds } from '@renderer/model/coordinateText';
import { rulerGeometry, committedPoints, SAVED_NAMES } from '@renderer/model/ruler';
import { isVectorPath, isRasterPath } from '@shared/gdal';
import { baseName } from '@shared/paths';
import { useKeybindings } from '@renderer/input/useKeybindings';
import { withGdalJob, GdalCancelled, gdalJobActive } from '@renderer/state/gdalJob';
import { tiledOverlayInfo } from '@renderer/model/overlays';
import { FIND_PLACE_EVENT } from './PlaceSearch';
import { TreePanel } from './TreePanel';
import { ImportDialog } from './ImportDialog';
import { HelpOverlay } from './HelpOverlay';
import { CLIPBOARD_EVENT, isTypingTarget } from '@renderer/input/typing';
import { CoordinateDialog } from './CoordinateDialog';
import { TileLayerDialog } from './TileLayerDialog';
import { Toolbar } from './Toolbar';
import { StatusBar } from './StatusBar';
import { Balloon } from './Balloon';
import { FeatureContextMenu } from './FeatureContextMenu';
import { JobProgress } from './JobProgress';
import {
  RasterChoiceDialog,
  type RasterChoice,
  type RasterChoiceInfo,
} from './RasterChoiceDialog';
import { RestyleDialog } from './RestyleDialog';
import { DescriptionDialog } from './DescriptionDialog';
import { RulerPanel } from './RulerPanel';

/** Show a transient message in the status strip. */
function flash(message: string, ms = 5000): void {
  useStore.getState().setImportStatus(message);
  setTimeout(() => {
    if (useStore.getState().importStatus === message) {
      useStore.getState().setImportStatus(null);
    }
  }, ms);
}

/** PNG bytes → data URL, chunked so a large image doesn't blow the call stack. */
function bytesToDataUrl(bytes: Uint8Array, mime = 'image/png'): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

function fmtBytes(n: number): string {
  return n >= 1024 ** 3
    ? `${(n / 1024 ** 3).toFixed(1)} GB`
    : `${Math.round(n / 1024 ** 2)} MB`;
}

/** Temp-disk usage worth surfacing before committing to a decode. */
const BIG_TEMP_DISK = 512 * 1024 * 1024;

const MODE_HINT: Record<string, string> = {
  'draw-point': 'Click on the map to drop a point · Esc to cancel',
  'draw-line':
    'Click to add points · Shift-drag to sketch freehand · Backspace to undo · double-click or Enter to finish · Esc to cancel',
  'draw-polygon':
    'Click to add vertices · Shift-drag to sketch freehand · Backspace to undo · double-click or Enter to finish · Esc to cancel',
  edit: 'Drag handles to move · click a midpoint to add · right-click/Delete to remove · Esc when done',
};

export function App(): JSX.Element {
  const globeContainer = useRef<HTMLDivElement>(null);
  const globeRef = useRef<GlobeRenderer | null>(null);
  const [featureMenu, setFeatureMenu] = useState<{
    nodeId: string;
    x: number;
    y: number;
  } | null>(null);
  const [rasterChoice, setRasterChoice] = useState<RasterChoiceInfo | null>(null);
  const [tileDialogOpen, setTileDialogOpen] = useState(false);
  const [coordDialogOpen, setCoordDialogOpen] = useState(false);
  const openCoordDialog = useCallback(() => {
    // A draw or edit tool would act on Enter and Backspace typed in the dialog.
    useStore.getState().setMode('none');
    setCoordDialogOpen(true);
  }, []);
  const rasterChoiceResolve = useRef<((c: RasterChoice) => void) | null>(null);

  /** Show the tile/resample dialog and wait for the answer. */
  const askRasterChoice = useCallback(
    (info: RasterChoiceInfo) =>
      new Promise<RasterChoice>((resolve) => {
        rasterChoiceResolve.current = resolve;
        setRasterChoice(info);
      }),
    [],
  );

  const store = useStore();
  useKeybindings(globeRef);

  // ---- one-time globe init -------------------------------------------------
  useEffect(() => {
    if (!globeContainer.current || globeRef.current) return;
    const globe = new GlobeRenderer(globeContainer.current, {
      onPick: (id) => {
        setFeatureMenu(null);
        useStore.getState().setSelection(id ? [id] : []);
        useStore.getState().openBalloon(id);
      },
      onCoord: (lon, lat, height) => {
        // Convert the ellipsoidal height Cesium gives us to orthometric MSL via
        // the geoid undulation, and keep both for the readout.
        const n = height != null ? geoidHeight(lon, lat) : null;
        const msl = height != null && n != null ? height - n : null;
        useStore.getState().setCursor(lon, lat, height, msl);
      },
      onSceneBuilt: (stats) => {
        // Say so rather than leaving them to wonder why features sit at sea
        // level and slide when the view tilts.
        if (stats.drapeUnsupported) {
          flash(
            'This GPU cannot drape features on terrain (no classification support) — ' +
              'lines and areas are drawn flat at sea level.',
            20000,
          );
        } else if (stats.drapeSkipped.length > 0) {
          const which = stats.drapeSkipped
            .map((d) => `${d.label} (${d.vertices.toLocaleString()} vertices)`)
            .join(', ');
          flash(
            `Too large to drape on terrain: ${which}. Lines and areas in ` +
              `${stats.drapeSkipped.length === 1 ? 'it' : 'them'} are drawn flat at sea ` +
              'level, so relief will bury them and they will shift as the view tilts.',
            20000,
          );
        }
      },
      onContextMenu: (id, x, y) => {
        if (!id) {
          setFeatureMenu(null);
          return;
        }
        const s = useStore.getState();
        if (!s.selection.includes(id)) s.setSelection([id]);
        setFeatureMenu({ nodeId: id, x, y });
      },
    });
    globeRef.current = globe;
    return () => {
      globe.destroy();
      globeRef.current = null;
    };
  }, []);

  // ---- GDAL progress: feed the worker's reports into the progress bar -----
  useEffect(() => {
    return window.api.onGdalProgress((p) => {
      if (!gdalJobActive()) return;
      useStore.getState().setGdalJob({ message: p.message, fraction: p.fraction });
    });
  }, []);

  // ---- initial settings + key probe ---------------------------------------
  useEffect(() => {
    (async () => {
      // Boot-phase timing: these lines are what "how long until the earth
      // shows up" is diagnosed from — keep them.
      const t0 = performance.now();
      const mark = (what: string) =>
        console.info(`[earthy] boot: ${what} at ${(performance.now() - t0).toFixed(0)}ms`);
      const [settings, hasKey, ionToken] = await Promise.all([
        window.api.getSettings(),
        window.api.hasGoogleKey(),
        window.api.getIonToken(),
      ]);
      mark('settings');
      useStore.getState().setSettings(settings);
      useStore.getState().setHasGoogleKey(hasKey);
      useStore.getState().setHasIonKey(ionToken !== null);
      // The basemap fetch (provider metadata) and the geoid parse are
      // independent — run them together. Terrain still waits for the geoid:
      // tiles bake the undulation in at decode time, so a tile decoded before
      // the grid parses would keep the wrong datum until evicted.
      await Promise.all([
        applyBasemap(settings.basemap).then(() => mark('basemap applied')),
        loadGeoid().then(() => mark('geoid loaded')),
      ]);
      void applyTerrain(settings).then(() => mark('terrain applied'));
      void applyLabels(settings);
    })();
  }, []);

  const applyBasemap = useCallback(async (id: string) => {
    const globe = globeRef.current;
    if (!globe) return;
    const { settings } = useStore.getState();
    const def = basemapById(id);
    try {
      await globe.setBasemap(
        def.build({ customUrl: settings.customXyzUrl, googleMapType: settings.googleMapType }),
      );
      globe.setPhotorealistic(def.buildTileset ? await def.buildTileset() : null);
    } catch (err) {
      console.error('Basemap failed:', err);
      // Fall back to Esri so the user is never left with a blank globe — but say
      // so, otherwise the chosen basemap just looks identical to Esri. A missing
      // key is the expected state on a keyless install (ion-aerial is the
      // fresh-install default), not a failure worth flashing about.
      if (id !== 'esri') {
        const why = err instanceof Error ? err.message : String(err);
        if (!/not configured/i.test(why)) {
          flash(`“${def.label}” failed to load — showing Esri World Imagery instead. ${why}`, 12000);
        }
        await globe.setBasemap(basemapById('esri').build({}));
      }
    }
  }, []);

  // Guards against a slow provider landing after a newer toggle.
  const labelsEpoch = useRef(0);
  const applyLabels = useCallback(async (s: AppSettings) => {
    const globe = globeRef.current;
    if (!globe) return;
    const epoch = ++labelsEpoch.current;
    let provider = null;
    if (s.showLabels) {
      // No ion token means Esri, quietly — as with the basemap, a missing key
      // is an expected state. A real ion failure falls back to Esri too, but
      // says so.
      const source = effectiveLabelSource(s.labelSource, useStore.getState().hasIonKey);
      try {
        provider = await buildLabels(source);
      } catch (err) {
        console.error('Labels failed:', err);
        const why = err instanceof Error ? err.message : String(err);
        if (source !== 'esri') {
          flash(
            `“${labelSourceLabel(source)}” failed to load — showing Esri labels instead. ${why}`,
            12000,
          );
          try {
            provider = await buildLabels('esri');
          } catch (err2) {
            const why2 = err2 instanceof Error ? err2.message : String(err2);
            flash(`Place labels failed to load. ${why2}`, 12000);
          }
        } else {
          flash(`Place labels failed to load. ${why}`, 12000);
        }
      }
    }
    if (epoch !== labelsEpoch.current) return; // superseded by a newer toggle
    globe.setLabels(provider);
  }, []);

  // Guards against a slow ion bootstrap landing after a newer toggle.
  const terrainEpoch = useRef(0);
  const applyTerrain = useCallback(async (s: AppSettings) => {
    const globe = globeRef.current;
    if (!globe) return;
    const epoch = ++terrainEpoch.current;
    let provider = null;
    if (s.render3DTerrain) {
      try {
        const built = await terrainProviderFor(s.activeTerrainId, {
          showBathymetry: s.showBathymetry,
        });
        provider = built.provider;
        if (built.note) flash(built.note, 15000);
        if (provider === null) {
          // The factory returns null for an unknown id or a missing ion key —
          // neither deserves a silent flat globe.
          flash(
            `Terrain source “${s.activeTerrainId}” is unavailable ` +
              '(missing EARTHY_ION_TOKEN?) — showing a flat globe.',
            12000,
          );
        }
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        flash(`Terrain source failed to load — showing a flat globe. ${why}`, 12000);
      }
    }
    if (epoch !== terrainEpoch.current) return; // superseded by a newer toggle
    globe.setTerrain(provider);
    globe.setShowWaterEffect(s.showWaterEffect);
    // Only occlude against real relief; against the flat ellipsoid it would
    // fight the features that sit at height 0.
    globe.setDepthTestAgainstTerrain(s.render3DTerrain && s.depthTestAgainstTerrain);
  }, []);

  // ---- terrain: apply enable / active-source changes from the Terrain menu -
  useEffect(() => {
    return window.api.onTerrainChanged((s) => {
      useStore.getState().setSettings(s);
      void applyTerrain(s);
    });
  }, [applyTerrain]);

  // ---- other settings changed from a native menu (Search, View ▸ labels) ---
  useEffect(() => {
    return window.api.onSettingsChanged((s) => {
      const prev = useStore.getState().settings;
      useStore.getState().setSettings(s);
      if (prev.showLabels !== s.showLabels || prev.labelSource !== s.labelSource) {
        void applyLabels(s);
      }
    });
  }, [applyLabels]);

  // ---- coastline download progress from the Terrain menu -------------------
  useEffect(() => {
    return window.api.onCoastlineStatus((message) => flash(message, 15000));
  }, []);

  // ---- open/close a document: rebuild + frame -----------------------------
  useEffect(() => {
    globeRef.current?.setDocuments(useStore.getState().docs);
    void globeRef.current?.syncGroundOverlays();
  }, [store.docEpoch]);

  // ---- content edit: rebuild, keep the camera -----------------------------
  useEffect(() => {
    if (store.sceneEpoch === 0) return;
    // Pass the docs along: a file reorder changes their order, not the set.
    globeRef.current?.rebuild(useStore.getState().docs);
    void globeRef.current?.syncGroundOverlays();
  }, [store.sceneEpoch]);

  // ---- visibility-only updates (no rebuild) -------------------------------
  useEffect(() => {
    globeRef.current?.refreshVisibility();
    void globeRef.current?.syncGroundOverlays();
  }, [store.visEpoch]);

  // ---- selection highlight -------------------------------------------------
  useEffect(() => {
    globeRef.current?.setSelection(store.selection);
  }, [store.selection]);

  // ---- report dirty state to main (quit guard) ----------------------------
  useEffect(() => {
    window.api.setDirty(store.dirty);
  }, [store.dirty]);

  // ---- ruler: (re)open on the current tab; follow its settings ------------
  const startRuler = useCallback(() => {
    const s = useStore.getState();
    globeRef.current?.startRuler(s.rulerShape, s.settings.rulerMouseNav, {
      onChange: (r) => useStore.getState().setRulerReading(r),
      onExit: () => useStore.getState().setMode('none'),
    });
  }, []);

  // Switching tabs starts a fresh measurement, as in Google Earth.
  useEffect(() => {
    if (useStore.getState().interactionMode === 'measure') startRuler();
  }, [store.rulerShape, startRuler]);

  useEffect(() => {
    globeRef.current?.setRulerMouseNavigation(store.settings.rulerMouseNav);
  }, [store.settings.rulerMouseNav]);

  /** Ruler ▸ Save: add the measurement as a feature and let the user name it. */
  const saveMeasurement = useCallback(() => {
    const s = useStore.getState();
    const r = s.rulerReading;
    if (!r) return;
    // 3D measurements save `absolute` altitudes, which KML takes from sea level.
    const geometry = rulerGeometry(
      r.shape,
      committedPoints(r),
      (p) => (p[2] ?? 0) - (geoidHeight(p[0], p[1]) ?? 0),
    );
    if (!geometry) return;
    const id = s.addPlacemark(geometry, SAVED_NAMES[r.shape]);
    s.requestRename(id);
    globeRef.current?.clearRuler();
  }, []);

  // ---- interaction mode drives the globe draw/edit tools ------------------
  const prevModeRef = useRef<string>('none');
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe) return;
    const mode = store.interactionMode;
    const prev = prevModeRef.current;
    prevModeRef.current = mode;
    const s = () => useStore.getState();

    // Leaving edit mode: rebuild the scene to restore the (hidden) edited feature.
    if (prev === 'edit' && mode !== 'edit') globe.rebuild();

    if (mode === 'none') {
      globe.cancelTool();
      return;
    }
    if (mode === 'draw-point' || mode === 'draw-line' || mode === 'draw-polygon') {
      const kind =
        mode === 'draw-point' ? 'Point' : mode === 'draw-line' ? 'LineString' : 'Polygon';
      globe.startDraw(
        kind,
        (g) => {
          s().addPlacemark(g);
          s().setMode('none');
        },
        () => s().setMode('none'),
      );
    } else if (mode === 'measure') {
      startRuler();
    } else if (mode === 'edit') {
      const sel = s().selection;
      const node = sel.length === 1 ? s().docOf(sel[0])?.nodeById(sel[0]) : undefined;
      if (node?.type === 'Placemark' && node.geometry) {
        globe.startEdit(node.id, (g) => s().updateGeometry(node.id, g));
      } else {
        s().setMode('none');
      }
    }
  }, [store.interactionMode, startRuler]);

  // ---- raster overlays (single image, no tiling) --------------------------
  const loadRaster = useCallback(async (path: string) => {
    const globe = globeRef.current;
    if (!globe) return;
    const name = baseName(path);
    const st = useStore.getState();
    try {
      // Work out the whole cost first — reprojected size, whether the codec
      // forces a decode, and the temp disk that needs — without touching pixels.
      st.setImportStatus(null);
      const plan = await withGdalJob(`Inspecting ${name}…`, () =>
        window.api.planRaster(path),
      );
      if (!plan.bounds) {
        st.setImportStatus(null);
        alert(`${name} has no georeferencing Earthy can read, so it can't be placed.`);
        return;
      }

      // One overlay is one GPU texture, so the GPU's max dimension is a hard
      // ceiling. Downsample to fit rather than failing the upload outright.
      const maxTex = globe.maxTextureSize() || 8192;
      const warpedMax = Math.max(plan.warpedWidth, plan.warpedHeight);
      const willResample = warpedMax > maxTex;
      const scale = willResample ? maxTex / warpedMax : 1;
      const finalW = Math.round(plan.warpedWidth * scale);
      const finalH = Math.round(plan.warpedHeight * scale);

      // Ask how to bring it in when a single overlay would lose detail, or when
      // the decode would cost serious temp disk. Otherwise just drape it.
      let choice: RasterChoice = 'resample';
      if (willResample || plan.tempDiskBytes >= BIG_TEMP_DISK) {
        choice = await askRasterChoice({
          name,
          plan,
          maxTex,
          willResample,
          finalW,
          finalH,
        });
      }
      if (choice === 'cancel') {
        st.setImportStatus(null);
        return;
      }

      if (choice === 'tile') {
        const tiled = await withGdalJob(`Tiling ${name}…`, () => window.api.tileRaster(path));
        st.addTiledOverlay({
          name,
          sourcePath: path,
          box: {
            west: tiled.bounds[0],
            south: tiled.bounds[1],
            east: tiled.bounds[2],
            north: tiled.bounds[3],
          },
          marker: { hash: tiled.hash, minZoom: tiled.minZoom, maxZoom: tiled.maxZoom },
        });
        globe.flyToBounds(tiled.bounds);
        console.info(
          `[earthy] tiled "${name}": ${tiled.tileCount.toLocaleString()} tiles, ` +
            `zoom ${tiled.minZoom}–${tiled.maxZoom}, ` +
            `${(tiled.bytes / 1048576).toFixed(1)} MB on disk, ` +
            `${(tiled.ms / 1000).toFixed(1)} s`,
        );
        flash(
          `${name}: tiled at full resolution · ${tiled.tileCount.toLocaleString()} tiles · ` +
            `zoom ${tiled.minZoom}–${tiled.maxZoom} · ${(tiled.ms / 1000).toFixed(1)} s`,
          8000,
        );
        return;
      }

      const t0 = performance.now();
      const conv = await withGdalJob(
        `Warping ${name} (${plan.sourceWidth.toLocaleString()}×${plan.sourceHeight.toLocaleString()})…`,
        () => window.api.convertRaster(path, maxTex),
      );
      const ipcMs = performance.now() - t0 - conv.gdalMs;

      st.setImportStatus(`Adding ${conv.width.toLocaleString()}×${conv.height.toLocaleString()} overlay…`);
      const t1 = performance.now();
      const href = `overlays/${name.replace(/\.[^.]+$/, '')}-${Date.now()}.png`;
      const nodeId = st.addGroundOverlay({
        name,
        href,
        dataUrl: bytesToDataUrl(conv.png),
        box: {
          west: conv.bounds[0],
          south: conv.bounds[1],
          east: conv.bounds[2],
          north: conv.bounds[3],
        },
      });
      const uploadMs = performance.now() - t1;
      void nodeId;
      globe.flyToBounds(conv.bounds);

      // Console line is the detailed record for the perf experiment.
      console.info(
        `[earthy] raster "${name}": source ${plan.sourceWidth}×${plan.sourceHeight}, ` +
          `drawn ${conv.width}×${conv.height} (${((conv.width * conv.height) / 1e6).toFixed(1)} MP), ` +
          `png ${(conv.png.byteLength / 1048576).toFixed(1)} MB, ` +
          `~${((conv.width * conv.height * 4) / 1048576).toFixed(1)} MB vram, ` +
          `gdal ${Math.round(conv.gdalMs)} ms, ipc ${Math.round(ipcMs)} ms, ` +
          `upload ${Math.round(uploadMs)} ms` +
          (conv.downsampled ? ` (downsampled to fit MAX_TEXTURE_SIZE ${maxTex})` : ''),
      );
      flash(
        `${name}: ${conv.width.toLocaleString()}×${conv.height.toLocaleString()} · ` +
          `warp ${Math.round(conv.gdalMs)} ms · upload ${Math.round(uploadMs)} ms` +
          (conv.downsampled ? ' · ⚠ resampled to fit GPU limit' : ''),
        8000,
      );
    } catch (err) {
      st.setImportStatus(null);
      if (err instanceof GdalCancelled) {
        flash(`Cancelled loading ${name}.`);
        return;
      }
      alert(`Could not load ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  /**
   * Drop the local tile pyramids. Safe for documents already saved as KMZ —
   * those embed their tiles and restore them on open — so the warning is about
   * rasters that have only been tiled in this session.
   */
  const clearTiles = useCallback(async () => {
    const { bytes, pyramids } = await window.api.tileCacheUsage();
    if (!pyramids) {
      flash('No cached raster tiles to clear.');
      return;
    }
    const unsaved = useStore
      .getState()
      .docs.filter((d) => d.tiledOverlays().length > 0 && (d.dirty || !d.wasKmz));
    const caveat = unsaved.length
      ? `\n\n${unsaved.length} open file${unsaved.length === 1 ? '' : 's'} ` +
        `with tiled rasters ${unsaved.length === 1 ? 'has' : 'have'} not been saved as KMZ. ` +
        `Those overlays will go blank until the rasters are re-imported.`
      : `\n\nDocuments already saved as KMZ embed their tiles and will restore them when reopened.`;
    const ok = window.confirm(
      `Delete ${pyramids} cached tile pyramid${pyramids === 1 ? '' : 's'} ` +
        `(${fmtBytes(bytes)})?${caveat}`,
    );
    if (!ok) return;
    await window.api.clearTileCache();
    void globeRef.current?.syncGroundOverlays();
    flash(`Cleared ${fmtBytes(bytes)} of cached tiles.`);
  }, []);

  // ---- file operations -----------------------------------------------------
  // Opening adds a document to the workspace (multi-doc), so no discard guard.
  const doOpen = useCallback(async () => {
    const opened = await window.api.openFileDialog();
    if (opened) useStore.getState().openDoc(opened);
  }, []);

  const openPath = useCallback(async (path: string) => {
    const opened = await window.api.openPath(path);
    if (opened) useStore.getState().openDoc(opened);
  }, []);

  const doSave = useCallback(async (forceDialog: boolean, docId?: string) => {
    const st = useStore.getState();
    const doc = docId ? st.docs.find((d) => d.id === docId) : st.activeDoc();
    if (!doc) return;
    let path = doc.path;
    let asKmz = doc.wasKmz;

    // Imagery — embedded images and tile pyramids alike — only KMZ can carry.
    const hasEmbeddedImagery = [...doc.walk()].some(
      (n) =>
        (n.type === 'GroundOverlay' && n.overlay?.href && doc.resources[n.overlay.href]) ||
        !!tiledOverlayInfo(n),
    );

    if (!path || forceDialog) {
      const stem = (path ? baseName(path) : `${doc.root.name || 'untitled'}.kml`).replace(
        /\.(kml|kmz)$/i,
        '',
      );
      const base = `${stem}.${hasEmbeddedImagery ? 'kmz' : 'kml'}`;
      const chosen = await window.api.saveFileDialog(base, hasEmbeddedImagery);
      if (!chosen) return;
      path = chosen.path;
      asKmz = chosen.asKmz;
    }

    // Re-saving a file that was opened as .kml but has since gained imagery
    // would silently drop it; the Save As dialog can't help here, so ask.
    if (!asKmz && hasEmbeddedImagery) {
      const ok = window.confirm(
        `This file contains raster imagery, and plain KML can't carry images.\n\n` +
          `Saving as KML would leave the overlays pointing at files that don't exist. ` +
          `Use “Save As…” and choose KMZ to embed the imagery.\n\nSave as KML anyway?`,
      );
      if (!ok) return;
    }

    // Tiled rasters travel as KML super-overlays, so the file works on other
    // machines (and in Google Earth) instead of depending on this tile cache.
    const tiled = asKmz ? doc.tiledOverlays() : [];
    const tiledHashes = new Set(tiled.map((t) => t.hash));
    const res = await window.api.saveFile({
      path,
      kml: doc.serialize({
        superOverlayHash: (node) => {
          const hash = tiledOverlayInfo(node)?.hash;
          return hash && tiledHashes.has(hash) ? hash : undefined;
        },
      }),
      asKmz,
      resources: doc.resources,
      tiled,
    });
    if (res.ok && res.path) st.markSaved(doc.id, res.path, asKmz);
    else if (!res.ok) alert(`Save failed: ${res.error}`);
  }, []);

  // ---- menu + drop + open-request listeners --------------------------------
  useEffect(() => {
    const offMenu = window.api.onMenuAction((action) => {
      if (action === 'clearTiles') {
        void clearTiles();
      } else if (action === 'new') {
        const doc = useStore.getState().newDocument();
        useStore.getState().requestRename(doc.root.id);
      } else if (action === 'open') doOpen();
      else if (action === 'save') doSave(false);
      else if (action === 'saveAs') doSave(true);
      else if (action === 'undo') useStore.getState().undo();
      else if (action === 'redo') useStore.getState().redo();
      else if (action === 'addTileLayer') setTileDialogOpen(true);
      else if (action === 'addCoordinates') openCoordDialog();
      else if (
        action === 'cut' ||
        action === 'copy' ||
        action === 'paste' ||
        action === 'selectAll'
      ) {
        // In a text field these edit the text; elsewhere they act on features.
        if (isTypingTarget(document.activeElement)) window.api.editCommand(action);
        else window.dispatchEvent(new CustomEvent(CLIPBOARD_EVENT, { detail: action }));
      } else if (action === 'findPlace') window.dispatchEvent(new Event(FIND_PLACE_EVENT));
    });
    const offOpen = window.api.onOpenRequested((path) => openPath(path));
    const offDrop = window.api.onFileDrop(async (paths) => {
      for (const p of paths) {
        if (/\.(kml|kmz)$/i.test(p)) {
          openPath(p);
        } else if (isVectorPath(p)) {
          // Any other OGR-readable vector: inspect, then offer import options.
          try {
            const info = await withGdalJob(`Reading ${baseName(p)}…`, () =>
              window.api.inspectVector(p),
            );
            useStore.getState().setImportStatus(null);
            if (info.layers.length) useStore.getState().setPendingImport({ path: p, info });
            else alert('No readable layers found in that file.');
          } catch (err) {
            useStore.getState().setImportStatus(null);
            if (err instanceof GdalCancelled) {
              flash(`Cancelled reading ${baseName(p)}.`);
            } else {
              alert(`Could not read ${baseName(p)}: ${
                err instanceof Error ? err.message : String(err)
              }`);
            }
          }
        } else if (isRasterPath(p)) {
          await loadRaster(p);
        } else {
          // Don't swallow the drop silently — say why nothing happened.
          flash(`Unsupported file type: ${baseName(p)}`);
        }
      }
    });
    return () => {
      offMenu();
      offOpen();
      offDrop();
    };
  }, [doOpen, doSave, openPath, loadRaster, clearTiles, openCoordDialog]);

  const onChangeBasemap = useCallback(
    async (id: string) => {
      const next = await window.api.setSettings({ basemap: id });
      useStore.getState().setSettings(next);
      await applyBasemap(id);
    },
    [applyBasemap],
  );

  const balloonDoc = store.balloonNodeId ? store.docOf(store.balloonNodeId) : undefined;
  const balloonNode = balloonDoc?.nodeById(store.balloonNodeId!) ?? null;
  const balloonHtml =
    balloonNode && balloonDoc ? resolveBalloonHtml(balloonDoc.data, balloonNode) : '';

  return (
    <div className="app">
      <Toolbar
        onOpen={doOpen}
        onAddCoordinates={openCoordDialog}
        onChangeBasemap={onChangeBasemap}
        onFlyToBounds={(b) => globeRef.current?.flyToBounds(b)}
      />
      <div className="body">
        <div className="sidebar">
          <TreePanel
            onFlyTo={(id) => globeRef.current?.flyTo(id)}
            onOpenBalloon={(id) => useStore.getState().openBalloon(id)}
            onSave={(docId) => doSave(false, docId)}
            onSaveAs={(docId) => doSave(true, docId)}
          />
        </div>
        <div className="globe-wrap">
          <div ref={globeContainer} className="globe" />
          {store.docs.length === 0 && (
            <div className="empty-hint">
              Open a KML/KMZ (⌘O) or drag one in — you can open several at once.
            </div>
          )}
          {MODE_HINT[store.interactionMode] && (
            <div className="mode-hint">
              {MODE_HINT[store.interactionMode]}
              <button onClick={() => useStore.getState().setMode('none')}>Done</button>
            </div>
          )}
          {store.interactionMode === 'measure' && (
            <RulerPanel
              onSave={saveMeasurement}
              onClear={() => globeRef.current?.clearRuler()}
            />
          )}
          {balloonNode && (
            <Balloon
              node={balloonNode}
              html={balloonHtml}
              resources={balloonDoc?.resources ?? {}}
              onClose={() => useStore.getState().openBalloon(null)}
            />
          )}
          <JobProgress />
          {featureMenu && (
            <FeatureContextMenu
              nodeId={featureMenu.nodeId}
              x={featureMenu.x}
              y={featureMenu.y}
              onClose={() => setFeatureMenu(null)}
            />
          )}
        </div>
      </div>
      {store.importStatus && <div className="import-status">{store.importStatus}</div>}
      <ImportDialog />
      {rasterChoice && (
        <RasterChoiceDialog
          info={rasterChoice}
          onChoose={(c) => {
            setRasterChoice(null);
            rasterChoiceResolve.current?.(c);
            rasterChoiceResolve.current = null;
          }}
        />
      )}
      {coordDialogOpen && (
        <CoordinateDialog
          onClose={() => setCoordDialogOpen(false)}
          onAdd={(features) => {
            setCoordDialogOpen(false);
            useStore.getState().addPlacemarks(features);
            globeRef.current?.flyToBounds(paddedBounds(features.map((f) => f.geometry)));
          }}
        />
      )}
      {tileDialogOpen && (
        <TileLayerDialog
          onClose={() => setTileDialogOpen(false)}
          onAdd={(layer) => {
            setTileDialogOpen(false);
            useStore.getState().addTileLayer(layer);
            // A layer hidden at wide views would show nothing from its full extent.
            if (layer.tiles.bounds && !layer.tiles.hideBelow) {
              globeRef.current?.flyToBounds(layer.tiles.bounds);
            }
          }}
        />
      )}
      {store.restyleIds && (
        <RestyleDialog
          key={store.restyleIds.join(',')}
          ids={store.restyleIds}
          onClose={() => useStore.getState().openRestyle(null)}
        />
      )}
      {store.descEditId && (
        <DescriptionDialog
          key={store.descEditId}
          nodeId={store.descEditId}
          onClose={() => useStore.getState().openDescriptionEditor(null)}
        />
      )}
      <HelpOverlay />
      <StatusBar />
    </div>
  );
}
