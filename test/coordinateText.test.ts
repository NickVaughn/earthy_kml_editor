import { describe, it, expect } from 'vitest';
import { featureNames, paddedBounds, parseCoordinateText } from '@renderer/model/coordinateText';
import { KmlDocument } from '@renderer/model/document';
import type { Geometry, PointGeometry } from '@renderer/model/types';
import { utmToLonLat } from '@renderer/model/utm';

/** The single geometry in `text`, failing on any error. */
function one(text: string): Geometry {
  const { geometries, errors } = parseCoordinateText(text);
  expect(errors).toEqual([]);
  expect(geometries).toHaveLength(1);
  return geometries[0];
}

function expectPoint(text: string, lon: number, lat: number): void {
  const [x, y] = (one(text) as PointGeometry).coordinates;
  expect(x).toBeCloseTo(lon, 6);
  expect(y).toBeCloseTo(lat, 6);
}

const errorOf = (text: string): string => parseCoordinateText(text).errors.join('\n');

describe('UTM', () => {
  // Reference values from PROJ (pyproj, EPSG code → EPSG:4326).
  it.each([
    [32612, 412600, 3698600, -111.9400986806, 33.4232044844],
    [32604, 618000, 2355000, -157.8624279606, 21.2929933877],
    [32733, 261000, 6243000, 12.4145219306, -33.9263431748],
    [32601, 170000, 100000, -179.9646609284, 0.9035117835],
    [32633, 833000, 9300000, 40.560168088, 83.0763411511],
    [32719, 500000, 10000000, -69, 0],
  ])('EPSG:%i %i %i matches PROJ', (epsg, e, n, lon, lat) => {
    const [x, y] = utmToLonLat({ zone: epsg % 100, south: epsg > 32700 }, e, n);
    expect(x).toBeCloseTo(lon, 9);
    expect(y).toBeCloseTo(lat, 9);
  });

  it('reads zone, northing, easting', () => {
    for (const zone of ['12N', '12', '12 n', '12R']) {
      expectPoint(`${zone}, 3698600, 412600`, -111.9400986806, 33.4232044844);
    }
    expectPoint('33S,6243000,261000', 12.4145219306, -33.9263431748);
    expectPoint('33H 6243000 261000', 12.4145219306, -33.9263431748);
  });

  it('refuses a zone S that could be the band or the hemisphere', () => {
    expect(errorOf('12S, 3698600, 412600')).toMatch(/write 12N for north/);
  });

  it('refuses swapped or impossible values', () => {
    expect(errorOf('12N, 412600, 3698600')).toMatch(/order is zone, northing, easting/);
    expect(errorOf('61N, 3698600, 412600')).toMatch(/not a UTM zone/);
  });
});

describe('latitude, longitude', () => {
  it('reads one point per line, in several separators', () => {
    const { geometries, errors } = parseCoordinateText('33.4, -111.9\n\n21.3\t-157.8\r\n-34 18.5\n');
    expect(errors).toEqual([]);
    expect(geometries.map((g) => (g as PointGeometry).coordinates)).toEqual([
      [-111.9, 33.4],
      [-157.8, 21.3],
      [18.5, -34],
    ]);
  });

  it('reports each bad line by number and keeps the rest', () => {
    const { geometries, errors } = parseCoordinateText('-111.9, 33.4\n1, 2\nhello\n1, x');
    expect(geometries).toHaveLength(1);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toMatch(/^Line 1: latitude .*order is latitude, longitude/);
    expect(errors[1]).toMatch(/^Line 3: expected/);
    expect(errors[2]).toMatch(/^Line 4: “x” is not a number/);
  });
});

describe('WKT', () => {
  it('reads points, with altitude but not measures', () => {
    expect(one('POINT(-111.9 33.4)')).toEqual({ kind: 'Point', coordinates: [-111.9, 33.4] });
    expect(one('point z (1 2 3)')).toEqual({ kind: 'Point', coordinates: [1, 2, 3] });
    expect(one('POINT M (1 2 3)')).toEqual({ kind: 'Point', coordinates: [1, 2] });
    expect(one('POINTZM(1 2 3 4)')).toEqual({ kind: 'Point', coordinates: [1, 2, 3] });
  });

  it('reads lines, and polygons with holes, closing open rings', () => {
    expect(one('LINESTRING(0 0, 1 1, 2 0)')).toMatchObject({
      kind: 'LineString',
      coordinates: [[0, 0], [1, 1], [2, 0]],
    });
    expect(one('POLYGON((0 0, 9 0, 9 9, 0 0), (1 1, 2 1, 2 2))')).toMatchObject({
      kind: 'Polygon',
      outerBoundary: [[0, 0], [9, 0], [9, 9], [0, 0]],
      innerBoundaries: [[[1, 1], [2, 1], [2, 2], [1, 1]]],
    });
  });

  it.each([
    ['MULTIPOINT(1 2, 3 4)', ['Point', 'Point']],
    ['MULTIPOINT((1 2), (3 4))', ['Point', 'Point']],
    ['MULTILINESTRING((0 0, 1 1), (2 2, 3 3))', ['LineString', 'LineString']],
    ['MULTIPOLYGON(((0 0, 1 0, 1 1, 0 0)), ((5 5, 6 5, 6 6, 5 5)))', ['Polygon', 'Polygon']],
    ['GEOMETRYCOLLECTION(POINT(1 2), LINESTRING(0 0, 1 1))', ['Point', 'LineString']],
  ])('reads %s', (text, kinds) => {
    const g = one(text);
    expect(g.kind === 'MultiGeometry' && g.geometries.map((p) => p.kind)).toEqual(kinds);
  });

  it('unwraps a multi-part geometry of one part', () => {
    expect(one('MULTIPOLYGON(((0 0, 1 0, 1 1, 0 0)))').kind).toBe('Polygon');
  });

  it('projects UTM by SRID, easting first', () => {
    expectPoint('SRID=32612;POINT(412600 3698600)', -111.9400986806, 33.4232044844);
    expectPoint('SRID=4326;POINT(1 2)', 1, 2);
    expect(errorOf('SRID=3857;POINT(1 2)')).toMatch(/SRID 3857 is not supported/);
    expect(errorOf('POINT(412600 3698600)')).toMatch(/start with SRID=326xx/);
  });

  it('spans lines, quotes and mixed entries, keeping line numbers right', () => {
    const { geometries, errors } = parseCoordinateText(
      '"POLYGON ((0 0,\n 1 0,\n 1 1, 0 0))"\n33, -111\nPOINT(1 2); POINT(3 4)\nPOINT(200 0)',
    );
    expect(geometries.map((g) => g.kind)).toEqual(['Polygon', 'Point', 'Point', 'Point']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^Line 6:/);
  });

  it.each([
    ['POINT EMPTY', /expected/],
    ['GEOMETRYCOLLECTION(POINT EMPTY)', /empty/],
    ['POINT()', /numbers but one has 0/],
    ['POLYGON((0 0, 1 1, 0 0))', /at least 3/],
    ['LINESTRING(0 0)', /at least 2/],
    ['LINESTRING(0 0, 1 1', /unclosed bracket/],
    ['CIRCULARSTRING(0 0, 1 1, 2 0)', /not a supported WKT type/],
    ['POINT(1,2)', /numbers but one has 1/],
  ])('rejects %s', (text, message) => {
    const { geometries, errors } = parseCoordinateText(text);
    expect(geometries).toEqual([]);
    expect(errors.join()).toMatch(message);
  });
});

describe('adding the result', () => {
  const { geometries } = parseCoordinateText('10, 20\nLINESTRING(0 0, 1 1)');

  it('names features by the typed name or their kind, numbering several', () => {
    expect(featureNames(geometries, ' Plot ')).toEqual(['Plot 1', 'Plot 2']);
    expect(featureNames(geometries, '')).toEqual(['Point 1', 'Line 2']);
    expect(featureNames([geometries[0]], '')).toEqual(['Point']);
  });

  it('frames everything, with padding', () => {
    const [w, s, e, n] = paddedBounds(geometries);
    expect([w < 0, s < 0, e > 20, n > 10]).toEqual([true, true, true, true]);
  });

  it('adds several placemarks as one undo step', () => {
    const doc = KmlDocument.empty();
    const names = featureNames(geometries, '');
    const ids = doc.addPlacemarks(
      null,
      geometries.map((geometry, i) => ({ geometry, name: names[i] })),
    );
    expect(ids).toHaveLength(2);
    expect(doc.serialize()).toContain('20,10');
    doc.undo();
    expect(doc.stats().features).toBe(0);
    doc.redo();
    expect(doc.stats().features).toBe(2);
  });
});
