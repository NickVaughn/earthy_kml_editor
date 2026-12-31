import { useEffect, useMemo, useState } from 'react';
import {
  describeGeometry,
  featureNames,
  parseCoordinateText,
} from '@renderer/model/coordinateText';
import type { Geometry } from '@renderer/model/types';

/** Entries (and problems) listed before the rest are only counted. */
const PREVIEW_ROWS = 6;

/**
 * File ▸ Add Coordinates or WKT…: type or paste positions or WKT geometries
 * and add each one as a feature. What was read is previewed as you type, since
 * a swapped or misread coordinate is otherwise easy to miss.
 */
export function CoordinateDialog({
  onAdd,
  onClose,
}: {
  onAdd: (features: { name: string; geometry: Geometry }[]) => void;
  onClose: () => void;
}): JSX.Element {
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const { geometries, errors } = useMemo(() => parseCoordinateText(text), [text]);
  const names = featureNames(geometries, name);
  const ready = geometries.length > 0 && errors.length === 0;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const add = (): void => {
    if (ready) onAdd(geometries.map((geometry, i) => ({ name: names[i], geometry })));
  };

  return (
    <div className="modal-backdrop">
      <form
        className="modal"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <div className="modal-head">Add Coordinates or WKT</div>
        <div className="modal-summary">
          One point per line, as <code>latitude, longitude</code> or, for WGS84 UTM,{' '}
          <code>zone, northing, easting</code>. Or WKT of any type, longitude first; start it
          with <code>SRID=326xx;</code> (north) or <code>SRID=327xx;</code> (south) for UTM.
        </div>

        <textarea
          className="desc-editor coord-text"
          autoFocus
          spellCheck={false}
          rows={8}
          value={text}
          placeholder={
            '33.4255, -111.9400\n12N, 3698600, 412600\n' +
            'POLYGON((-112 33, -111 33, -111 34, -112 33))'
          }
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Plain Enter is a new line here.
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              add();
            }
          }}
        />

        <label className="insp-row">
          <span>Name</span>
          <input
            type="text"
            value={name}
            placeholder={geometries.length > 1 ? 'Numbered if there are several' : names[0]}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        {geometries.length > 0 && (
          <div className="modal-summary coord-preview">
            {geometries.slice(0, PREVIEW_ROWS).map((g, i) => (
              <div key={i}>
                {names[i]}: {describeGeometry(g)}
              </div>
            ))}
            {geometries.length > PREVIEW_ROWS && (
              <div>…and {geometries.length - PREVIEW_ROWS} more</div>
            )}
          </div>
        )}
        {errors.length > 0 && (
          <div className="modal-summary tile-error">
            {errors.slice(0, PREVIEW_ROWS).map((e, i) => (
              <div key={i}>{e}</div>
            ))}
            {errors.length > PREVIEW_ROWS && <div>…and {errors.length - PREVIEW_ROWS} more</div>}
          </div>
        )}

        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!ready}>
            {geometries.length > 1 ? `Add ${geometries.length} features` : 'Add'}
          </button>
        </div>
      </form>
    </div>
  );
}
