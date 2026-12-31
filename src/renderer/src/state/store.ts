import { create } from 'zustand';
import { KmlDocument } from '@renderer/model/document';
import type { StylePatch } from '@renderer/model/bulkStyle';
import type { Geometry, KmlStyle, LatLonBox } from '@renderer/model/types';
import { geojsonToFolder, type ImportOptions, type CategorySpec } from '@renderer/model/geojson';
import type { OpenedFile, AppSettings } from '@shared/ipc';
import type { VectorInfo } from '@shared/gdal';
import type { RulerReading, RulerShape } from '@renderer/model/ruler';

// Default style for newly drawn features: white outline (opaque), white fill
// (~50%). aabbggrr — ffffffff = opaque white, 80ffffff = ~50% white.
function defaultStyle(geometry: Geometry): KmlStyle {
  const { kind } = geometry;
  if (kind === 'Point') return { icon: { color: 'ffffffff', scale: 1 } };
  if (kind === 'LineString') return { line: { color: 'ffffffff', width: 1 } };
  if (kind === 'Polygon')
    return {
      line: { color: 'ffffffff', width: 1 },
      poly: { color: '80ffffff', fill: true, outline: true },
    };
  // Multi-part: whatever its parts need between them.
  return Object.assign({}, ...geometry.geometries.map(defaultStyle));
}

export type InteractionMode =
  | 'none'
  | 'draw-point'
  | 'draw-line'
  | 'draw-polygon'
  | 'edit'
  | 'measure';

interface AppState {
  /** All open documents (multi-doc workspace). */
  docs: KmlDocument[];
  /** The document targeted by menu save / undo / redo (last interacted). */
  activeDocId: string | null;

  /** Bumps when the SET of open docs changes (open/close/new) → globe reframes. */
  docEpoch: number;
  /** Bumps when rendered content changes (edit/style/add) → globe rebuilds. */
  sceneEpoch: number;
  /** Bumps on visibility-only changes → cheap show/hide. */
  visEpoch: number;
  /** Bumps on every change → re-render React views. */
  revision: number;
  /** True if any open doc has unsaved changes. */
  dirty: boolean;

  selection: string[];
  balloonNodeId: string | null;
  interactionMode: InteractionMode;
  /** The ruler's tab (kept between openings), and what it is measuring. */
  rulerShape: RulerShape;
  rulerReading: RulerReading | null;

  /** Vector file awaiting import options (drives the import dialog). */
  pendingImport: { path: string; info: VectorInfo } | null;
  /** Non-null while a GDAL job is running (shown as a status message). */
  importStatus: string | null;
  /** The running GDAL job, driving the progress bar + cancel button. */
  gdalJob: { message: string; fraction: number | null } | null;
  /** Keyboard-shortcut help overlay. */
  helpOpen: boolean;

  /** Feature/folder ids being restyled (drives the restyle dialog); null = closed. */
  restyleIds: string[] | null;
  /** Feature whose description is being edited (drives the description dialog). */
  descEditId: string | null;
  /** A request for the layer tree to begin inline-renaming this node. */
  renameRequestId: string | null;

  settings: AppSettings;
  hasGoogleKey: boolean;
  hasIonKey: boolean;
  cursorLon: number | null;
  cursorLat: number | null;
  cursorHeight: number | null;
  cursorHeightMsl: number | null;

  // lifecycle
  openDoc(opened: OpenedFile): void;
  newDocument(): KmlDocument;
  closeDoc(docId: string): void;
  markSaved(docId: string, path: string, wasKmz: boolean): void;

  // lookups
  docOf(nodeId: string): KmlDocument | undefined;
  activeDoc(): KmlDocument | undefined;
  isRoot(nodeId: string): boolean;

  // view
  setSelection(ids: string[]): void;
  openBalloon(id: string | null): void;
  setSettings(next: AppSettings): void;
  setHasGoogleKey(v: boolean): void;
  setHasIonKey(v: boolean): void;
  setCursor(
    lon: number | null,
    lat: number | null,
    height?: number | null,
    heightMsl?: number | null,
  ): void;

  // mutations
  toggleVisibility(id: string): void;
  setChildrenVisibility(folderId: string, visible: boolean, recurse: boolean): void;
  rename(id: string, name: string): void;
  move(ids: string[], targetId: string, index?: number): void;
  /**
   * Reorder open files: put the documents rooted at `rootIds` at slot `index`
   * of the file list (counted before the move, as react-arborist reports it).
   * File order is draw order — later files paint over earlier ones.
   */
  reorderDocs(rootIds: string[], index: number): void;
  remove(ids: string[]): void;
  createFolder(parentId: string): void;
  copy(ids: string[]): void;
  cut(ids: string[]): void;
  paste(targetId: string): void;
  /** Apply a uniform style patch to the placemarks under the given nodes. */
  applyStyleTo(ids: string[], patch: StylePatch): { patched: number; created: number };
  /** Recolour the placemarks under `ids` by a field value (categorized). */
  restyleByField(
    ids: string[],
    field: string,
    specs: CategorySpec[],
    lineWidth?: number,
    labelScale?: number,
    iconHref?: string,
  ): number;
  undo(): void;
  redo(): void;

  /** Add an imported raster as a GroundOverlay node; returns its node id. */
  addGroundOverlay(o: {
    name: string;
    href: string;
    dataUrl: string;
    box: LatLonBox;
  }): string | null;
  /** Add a web tile layer (XYZ template / WMTS); returns its node id. */
  addTileLayer(o: {
    name: string;
    tiles: import('@renderer/model/tileLayers').TileLayerSpec;
  }): string;
  /** Add a large raster as a tiled GroundOverlay backed by a local pyramid. */
  addTiledOverlay(o: {
    name: string;
    sourcePath: string;
    box: LatLonBox;
    marker: { hash: string; minZoom: number; maxZoom: number };
  }): string | null;

  // dialogs
  openRestyle(ids: string[] | null): void;
  openDescriptionEditor(id: string | null): void;
  requestRename(id: string | null): void;

  // geometry
  setMode(mode: InteractionMode): void;
  setRulerShape(shape: RulerShape): void;
  setRulerReading(reading: RulerReading | null): void;
  addPlacemark(geometry: Geometry, name?: string): string;
  /** Add several features as one undoable step, and select them. */
  addPlacemarks(items: { geometry: Geometry; name: string }[]): string[];
  updateGeometry(nodeId: string, geometry: Geometry): void;
  setDescription(nodeId: string, description: string): void;

  setHelpOpen(v: boolean): void;

  // import
  setPendingImport(v: { path: string; info: VectorInfo } | null): void;
  setImportStatus(s: string | null): void;
  setGdalJob(j: { message: string; fraction: number | null } | null): void;
  /** Build KML from converted GeoJSON and insert it as one undoable step. */
  importGeoJson(geojson: string, opts: ImportOptions): number;
}

const DEFAULT_SETTINGS: AppSettings = {
  basemap: 'ion-aerial',
  googleMapType: 'satellite',
  customXyzUrl: '',
  render3DTerrain: false,
  activeTerrainId: 'aws-terrarium',
  showBathymetry: false,
  depthTestAgainstTerrain: false,
  showWaterEffect: true,
  rulerLengthUnit: 'm',
  rulerAreaUnit: 'm2',
  rulerMouseNav: true,
  geocoder: 'osm',
  showLabels: false,
  labelSource: 'ion',
};

export const useStore = create<AppState>((set, get) => {
  const anyDirty = () => get().docs.some((d) => d.dirty);
  const bumpScene = () =>
    set((s) => ({ sceneEpoch: s.sceneEpoch + 1, revision: s.revision + 1, dirty: anyDirty() }));
  const bumpVis = () =>
    set((s) => ({ visEpoch: s.visEpoch + 1, revision: s.revision + 1, dirty: anyDirty() }));
  const bumpMeta = () =>
    set((s) => ({ revision: s.revision + 1, dirty: anyDirty() }));
  const bumpView = () => set((s) => ({ revision: s.revision + 1 }));
  const bumpDocs = (docs: KmlDocument[], activeDocId: string | null) =>
    set((s) => ({
      docs,
      activeDocId,
      docEpoch: s.docEpoch + 1,
      revision: s.revision + 1,
      dirty: docs.some((d) => d.dirty),
    }));

  return {
    docs: [],
    activeDocId: null,
    docEpoch: 0,
    sceneEpoch: 0,
    visEpoch: 0,
    revision: 0,
    dirty: false,
    selection: [],
    balloonNodeId: null,
    interactionMode: 'none',
    rulerShape: 'line',
    rulerReading: null,
    pendingImport: null,
    importStatus: null,
    gdalJob: null,
    helpOpen: false,
    restyleIds: null,
    descEditId: null,
    renameRequestId: null,
    settings: DEFAULT_SETTINGS,
    hasGoogleKey: false,
    hasIonKey: false,
    cursorLon: null,
    cursorLat: null,
    cursorHeight: null,
    cursorHeightMsl: null,

    openDoc(opened) {
      const doc = KmlDocument.fromKml(opened.kml);
      doc.path = opened.path;
      doc.wasKmz = opened.wasKmz;
      doc.resources = opened.resources;
      set({ selection: [], balloonNodeId: null, interactionMode: 'none' });
      bumpDocs([...get().docs, doc], doc.id);
    },

    newDocument() {
      const doc = KmlDocument.empty();
      bumpDocs([...get().docs, doc], doc.id);
      return doc;
    },

    closeDoc(docId) {
      const docs = get().docs.filter((d) => d.id !== docId);
      const active = get().activeDocId === docId ? (docs.at(-1)?.id ?? null) : get().activeDocId;
      set((s) => ({ selection: s.selection.filter((id) => get().docOf(id)) }));
      bumpDocs(docs, active);
    },

    markSaved(docId, path, wasKmz) {
      const doc = get().docs.find((d) => d.id === docId);
      if (doc) {
        doc.path = path;
        doc.wasKmz = wasKmz;
        doc.dirty = false;
      }
      set({ dirty: anyDirty(), revision: get().revision + 1 });
    },

    docOf(nodeId) {
      return get().docs.find((d) => d.nodeById(nodeId));
    },
    activeDoc() {
      const { docs, activeDocId } = get();
      return docs.find((d) => d.id === activeDocId) ?? docs.at(-1);
    },
    isRoot(nodeId) {
      return get().docs.some((d) => d.root.id === nodeId);
    },

    setSelection(ids) {
      const active = ids.length ? (get().docOf(ids[0])?.id ?? get().activeDocId) : get().activeDocId;
      set({ selection: ids, activeDocId: active });
    },
    openBalloon(id) {
      set({ balloonNodeId: id });
    },
    setSettings(next) {
      set({ settings: next });
    },
    setHasGoogleKey(v) {
      set({ hasGoogleKey: v });
    },
    setHasIonKey(v: boolean) {
      set({ hasIonKey: v });
    },
    setCursor(lon, lat, height = null, heightMsl = null) {
      set({
        cursorLon: lon,
        cursorLat: lat,
        cursorHeight: height,
        cursorHeightMsl: heightMsl,
      });
    },

    toggleVisibility(id) {
      const doc = get().docOf(id);
      const node = doc?.nodeById(id);
      if (!doc || !node) return;
      doc.setVisibility(id, !node.visible);
      bumpVis();
    },
    setChildrenVisibility(folderId, visible, recurse) {
      const doc = get().docOf(folderId);
      if (doc?.setChildrenVisibility(folderId, visible, recurse)) bumpVis();
    },
    rename(id, name) {
      get().docOf(id)?.rename(id, name);
      bumpScene();
    },
    move(ids, targetId, index) {
      const targetDoc = get().docOf(targetId);
      if (!targetDoc) return;
      const sameDoc = ids.filter((id) => targetDoc.nodeById(id));
      const crossDoc = ids.filter((id) => !targetDoc.nodeById(id));
      const selected: string[] = [];

      // Within the target document: ordinary move.
      if (sameDoc.length) selected.push(...targetDoc.move(sameDoc, targetId, index));

      // From other documents: detach there, clone in (with their shared styles),
      // and record ONE compound undo entry on the target document.
      if (crossDoc.length) {
        const bySource = new Map<KmlDocument, string[]>();
        for (const id of crossDoc) {
          const src = get().docOf(id);
          if (src && src !== targetDoc)
            (bySource.get(src) ?? bySource.set(src, []).get(src)!).push(id);
        }
        const detaches: { doc: KmlDocument; det: ReturnType<KmlDocument['detach']> }[] = [];
        const clones = [];
        for (const [srcDoc, srcIds] of bySource) {
          const det = srcDoc.detach(srcIds);
          if (det.nodes.length === 0) continue;
          detaches.push({ doc: srcDoc, det });
          const cloned = det.nodes.map((n) => targetDoc.cloneNode(n));
          targetDoc.importStylesFrom(srcDoc, cloned);
          clones.push(...cloned);
        }
        if (clones.length) {
          const att = targetDoc.attach(targetId, index, clones);
          targetDoc.pushExternalUndo(
            'Move between files',
            () => {
              att.revert();
              for (const d of [...detaches].reverse()) d.det.revert();
            },
            () => {
              for (const d of detaches) d.det.apply();
              att.apply();
            },
          );
          for (const d of detaches) d.doc.dirty = true;
          selected.push(...clones.map((n) => n.id));
        }
      }

      if (selected.length) {
        set({ selection: selected, activeDocId: targetDoc.id });
        bumpScene();
      }
    },
    reorderDocs(rootIds, index) {
      const docs = get().docs;
      const moving = docs.filter((d) => rootIds.includes(d.root.id));
      if (!moving.length) return;
      const rest = (part: KmlDocument[]) => part.filter((d) => !moving.includes(d));
      const next = [...rest(docs.slice(0, index)), ...moving, ...rest(docs.slice(index))];
      if (next.every((d, i) => d === docs[i])) return;
      // Not a document edit (nothing to save or undo), but the globe must
      // redraw in the new order: a scene rebuild, without reframing the camera.
      set((s) => ({
        docs: next,
        selection: moving.map((d) => d.root.id),
        sceneEpoch: s.sceneEpoch + 1,
        revision: s.revision + 1,
      }));
    },
    remove(ids) {
      let closedAny = false;
      // Group non-root nodes by their document; close docs for root nodes.
      const byDoc = new Map<KmlDocument, string[]>();
      for (const id of ids) {
        if (get().isRoot(id)) {
          const doc = get().docs.find((d) => d.root.id === id);
          if (doc) {
            get().closeDoc(doc.id);
            closedAny = true;
          }
          continue;
        }
        const doc = get().docOf(id);
        if (doc) (byDoc.get(doc) ?? byDoc.set(doc, []).get(doc)!).push(id);
      }
      for (const [doc, nodeIds] of byDoc) doc.delete(nodeIds);
      set({ selection: [] });
      if (byDoc.size) bumpScene();
      else if (!closedAny) bumpView();
    },
    createFolder(parentId) {
      const doc = get().docOf(parentId);
      const folder = doc?.createFolder(parentId);
      if (folder) {
        // Select it and ask the tree to start inline-renaming immediately, so
        // the user can replace "New Folder" without an extra step.
        set({ selection: [folder.id], renameRequestId: folder.id });
        bumpScene();
      }
    },
    copy(ids) {
      const doc = get().docOf(ids[0]);
      if (!doc) return;
      doc.copy(ids.filter((id) => doc.nodeById(id)));
      bumpView();
    },
    cut(ids) {
      const doc = get().docOf(ids[0]);
      if (!doc) return;
      doc.cut(ids.filter((id) => doc.nodeById(id)));
      set({ selection: [] });
      bumpScene();
    },
    paste(targetId) {
      const doc = get().docOf(targetId);
      const pasted = doc?.paste(targetId);
      if (pasted?.length) {
        set({ selection: pasted });
        bumpScene();
      }
    },
    applyStyleTo(ids, patch) {
      // ids may span documents; apply per doc and sum results.
      const byDoc = new Map<KmlDocument, string[]>();
      for (const id of ids) {
        const doc = get().docOf(id);
        if (doc) (byDoc.get(doc) ?? byDoc.set(doc, []).get(doc)!).push(id);
      }
      let patched = 0;
      let created = 0;
      for (const [doc, docIds] of byDoc) {
        const r = doc.applyStyle(docIds, patch);
        patched += r.patched;
        created += r.created;
      }
      if (patched || created) bumpScene();
      return { patched, created };
    },
    restyleByField(ids, field, specs, lineWidth, labelScale, iconHref) {
      const byDoc = new Map<KmlDocument, string[]>();
      for (const id of ids) {
        const doc = get().docOf(id);
        if (doc) (byDoc.get(doc) ?? byDoc.set(doc, []).get(doc)!).push(id);
      }
      let n = 0;
      for (const [doc, docIds] of byDoc) n += doc.restyleByField(docIds, field, specs, lineWidth, labelScale, iconHref);
      if (n) bumpScene();
      return n;
    },
    addGroundOverlay(o) {
      // Same targeting as a vector import: the selected doc, else the active
      // one, else a fresh file.
      let doc = get().selection[0] ? get().docOf(get().selection[0]) : get().activeDoc();
      let newDoc = false;
      if (!doc) {
        doc = get().newDocument();
        newDoc = true;
      }
      const parentId = get().selection[0] ?? doc.root.id;
      const id = doc.addGroundOverlay(parentId, o);
      set({ selection: [id], activeDocId: doc.id });
      if (!newDoc) bumpScene();
      return id;
    },
    addTileLayer(o) {
      let doc = get().selection[0] ? get().docOf(get().selection[0]) : get().activeDoc();
      let newDoc = false;
      if (!doc) {
        doc = get().newDocument();
        newDoc = true;
      }
      const parentId = get().selection[0] ?? doc.root.id;
      const id = doc.addTileLayer(parentId, o);
      set({ selection: [id], activeDocId: doc.id });
      if (!newDoc) bumpScene();
      return id;
    },
    addTiledOverlay(o) {
      let doc = get().selection[0] ? get().docOf(get().selection[0]) : get().activeDoc();
      let newDoc = false;
      if (!doc) {
        doc = get().newDocument();
        newDoc = true;
      }
      const parentId = get().selection[0] ?? doc.root.id;
      const id = doc.addTiledOverlay(parentId, o);
      set({ selection: [id], activeDocId: doc.id });
      if (!newDoc) bumpScene();
      return id;
    },
    openRestyle(ids) {
      set({ restyleIds: ids });
    },
    openDescriptionEditor(id) {
      set({ descEditId: id });
    },
    requestRename(id) {
      set({ renameRequestId: id });
    },
    undo() {
      if (get().activeDoc()?.undo()) bumpScene();
    },
    redo() {
      if (get().activeDoc()?.redo()) bumpScene();
    },

    setMode(mode) {
      set({ interactionMode: mode });
      if (mode !== 'measure') set({ rulerReading: null });
    },
    setRulerShape(shape) {
      set({ rulerShape: shape });
    },
    setRulerReading(reading) {
      set({ rulerReading: reading });
    },
    addPlacemark(geometry, name = 'New Placemark') {
      return get().addPlacemarks([{ geometry, name }])[0];
    },
    addPlacemarks(items) {
      // Target the selection's doc, else the active doc, else a fresh Untitled.
      let doc = get().selection[0] ? get().docOf(get().selection[0]) : get().activeDoc();
      let newDoc = false;
      if (!doc) {
        doc = get().newDocument();
        newDoc = true;
      }
      const parentId = get().selection[0] ?? doc.root.id;
      const ids = doc.addPlacemarks(
        parentId,
        items.map((i) => ({ ...i, inlineStyle: defaultStyle(i.geometry) })),
      );
      set({ selection: ids, activeDocId: doc.id });
      if (!newDoc) bumpScene();
      return ids;
    },
    updateGeometry(nodeId, geometry) {
      get().docOf(nodeId)?.updateGeometry(nodeId, geometry);
      bumpMeta();
    },
    setDescription(nodeId, description) {
      get().docOf(nodeId)?.setDescription(nodeId, description);
      bumpMeta();
    },

    setHelpOpen(v) {
      set({ helpOpen: v });
    },
    setPendingImport(v) {
      set({ pendingImport: v });
    },
    setImportStatus(s) {
      set({ importStatus: s });
    },
    setGdalJob(j) {
      set({ gdalJob: j });
    },
    importGeoJson(geojson, opts) {
      // Import into the selected document, else the active one, else a new file.
      const selId = get().selection[0];
      let doc = selId ? get().docOf(selId) : get().activeDoc();
      let newDoc = false;
      if (!doc) {
        doc = get().newDocument();
        newDoc = true;
      }
      const built = geojsonToFolder(geojson, opts);
      if (newDoc) {
        // Fresh workspace: the imported layer *is* the document — its name
        // becomes the file name and its contents sit directly under the root.
        doc.importAsRoot(built.folder, built.styles);
        set({ selection: [doc.root.id], activeDocId: doc.id });
      } else {
        // Existing document: nest the layer in its own folder so it stays
        // grouped alongside whatever is already there.
        const parentId = selId ?? doc.root.id;
        doc.importFolder(parentId, built.folder, built.styles);
        set({ selection: [built.folder.id], activeDocId: doc.id });
        bumpScene();
      }
      return built.featureCount;
    },
  };
});
