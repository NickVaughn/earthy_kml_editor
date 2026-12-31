import { useStore, type InteractionMode } from '@renderer/state/store';
import { BASEMAPS } from '@renderer/globe/imagery';
import { PlaceSearch } from './PlaceSearch';

interface Props {
  onOpen: () => void;
  onAddCoordinates: () => void;
  onChangeBasemap: (id: string) => void;
  onFlyToBounds: (bounds: [number, number, number, number]) => void;
}

export function Toolbar({
  onOpen,
  onAddCoordinates,
  onChangeBasemap,
  onFlyToBounds,
}: Props): JSX.Element {
  const settings = useStore((s) => s.settings);
  const hasGoogleKey = useStore((s) => s.hasGoogleKey);
  const hasIonKey = useStore((s) => s.hasIonKey);
  const docCount = useStore((s) => s.docs.length);
  const mode = useStore((s) => s.interactionMode);
  const setMode = useStore((s) => s.setMode);
  const selection = useStore((s) => s.selection);
  const docOf = useStore((s) => s.docOf);

  const selNode = selection.length === 1 ? docOf(selection[0])?.nodeById(selection[0]) : undefined;
  const canEdit = !!(selNode?.type === 'Placemark' && selNode.geometry);

  const tool = (m: InteractionMode, label: string, title: string, disabled = false) => (
    <button
      className={`tool${mode === m ? ' active' : ''}`}
      title={title}
      disabled={disabled}
      onClick={() => setMode(mode === m ? 'none' : m)}
    >
      {label}
    </button>
  );

  return (
    <div className="toolbar">
      <div className="toolbar-left">
        <button onClick={onOpen}>Open…</button>
        <span className="filename">
          {docCount === 0
            ? 'No files open'
            : `${docCount} file${docCount === 1 ? '' : 's'} — right-click a file to save`}
        </span>
      </div>
      <div className="toolbar-tools">
        {tool('draw-point', '📍', 'Add point')}
        {tool('draw-line', '〜', 'Draw line')}
        {tool('draw-polygon', '⬡', 'Draw polygon')}
        <button className="tool" title="Add coordinates or WKT" onClick={onAddCoordinates}>
          XY
        </button>
        {tool('edit', '✎', canEdit ? 'Edit vertices' : 'Select one feature to edit', !canEdit)}
        {tool('measure', '📏', 'Ruler — measure distance and area (M)')}
      </div>
      <div className="toolbar-right">
        <PlaceSearch onFlyToBounds={onFlyToBounds} />
        <label className="basemap-label">Basemap</label>
        <select
          value={settings.basemap}
          onChange={(e) => onChangeBasemap(e.target.value)}
        >
          {BASEMAPS.map((b) => (
            <option
              key={b.id}
              value={b.id}
              disabled={(b.needsGoogleKey && !hasGoogleKey) || (b.needsIonKey && !hasIonKey)}
            >
              {b.label}
              {(b.needsGoogleKey && !hasGoogleKey) || (b.needsIonKey && !hasIonKey)
                ? ' (no key)'
                : ''}
            </option>
          ))}
        </select>
        <button
          className="help-btn"
          title="Keyboard shortcuts (?)"
          onClick={() => useStore.getState().setHelpOpen(true)}
        >
          ⌨
        </button>
      </div>
    </div>
  );
}
