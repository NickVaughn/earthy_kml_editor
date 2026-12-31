import { geojsonGeometry } from './geojson';
import type { Geometry, Position } from './types';
import { utmRangeError, utmToLonLat, type UtmZone } from './utm';

/**
 * Typed or pasted coordinates → geometries, for the Add Coordinates dialog.
 * Entries can be mixed freely, and each becomes one feature:
 *
 *   33.4255, -111.9400               latitude, longitude
 *   12N, 3698600, 412600             UTM zone, northing, easting (WGS84)
 *   POLYGON((-112 33, -111 33, …))   WKT, longitude first, over any lines
 *   SRID=32612;POINT(412600 3698600) EWKT, in WGS84 lon/lat or UTM
 */

export interface CoordinateText {
  geometries: Geometry[];
  /** One message per unreadable entry, naming its (1-based) line. */
  errors: string[];
}

const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;

function toNumber(text: string): number {
  const t = text.trim();
  if (!NUMBER.test(t)) throw new Error(`“${t}” is not a number`);
  return Number(t);
}

// ---- latitude/longitude and UTM lines ---------------------------------------

/** Read a zone: "12", "12N", "12 S" or with a latitude band, "12R". */
function parseZone(text: string, northing: number): UtmZone {
  const m = /^(\d{1,2})\s*([A-Z]?)$/i.exec(text.trim());
  const zone = m ? Number(m[1]) : 0;
  const letter = m?.[2].toUpperCase() ?? '';
  if (zone < 1 || zone > 60 || /[ABIOYZ]/.test(letter)) {
    throw new Error(`“${text.trim()}” is not a UTM zone (1–60, then N or S)`);
  }
  // "S" is both "south" and the band covering 32–40° N (Arizona is 12S). Only
  // northings inside that band can mean either, so only those need refusing.
  if (letter === 'S' && northing >= 3_500_000 && northing <= 4_450_000) {
    throw new Error(
      `zone ${zone}S could mean band S (32–40° N) or the southern hemisphere; ` +
        `write ${zone}N for north, or ${zone}F for south`,
    );
  }
  // Otherwise N and S are hemispheres, and bands C–M are south, N–X north.
  return { zone, south: letter === 'S' || (letter !== '' && letter < 'N') };
}

function parseLine(line: string): Geometry {
  const fields = (/[,;\t]/.test(line) ? line.split(/[,;\t]/) : line.split(/\s+/)).map((f) =>
    f.trim(),
  );
  const startsWithWord = /^[A-Z]/i.test(line);
  if (fields.length === 2 && !startsWithWord) {
    const [lat, lon] = fields.map(toNumber);
    if (Math.abs(lat) > 90) {
      throw new Error(`latitude ${lat} is outside ±90 (the order is latitude, longitude)`);
    }
    if (Math.abs(lon) > 180) throw new Error(`longitude ${lon} is outside ±180`);
    return { kind: 'Point', coordinates: [lon, lat] };
  }
  if (fields.length === 3 && !startsWithWord) {
    const northing = toNumber(fields[1]);
    const easting = toNumber(fields[2]);
    const zone = parseZone(fields[0], northing);
    const error = utmRangeError(easting, northing);
    if (error) throw new Error(`${error} (the order is zone, northing, easting)`);
    return { kind: 'Point', coordinates: utmToLonLat(zone, easting, northing) };
  }
  throw new Error('expected “latitude, longitude”, “zone, northing, easting” or WKT');
}

// ---- WKT --------------------------------------------------------------------

/** The start of a WKT geometry, up to its first bracket. */
const WKT_START = /(?:SRID\s*=\s*\d+\s*;\s*)?[A-Z]+(?:\s+(?:ZM|Z|M))?\s*\(/iy;

type Dimension = '' | 'Z' | 'M' | 'ZM';
type GeoJson = NonNullable<Parameters<typeof geojsonGeometry>[0]>;

/** The UTM zone of an SRID, or null for plain WGS84 longitude/latitude. */
function zoneOfSrid(srid: number): UtmZone | null {
  if (srid === 4326) return null;
  const zone = srid % 100;
  const base = srid - zone;
  if ((base === 32600 || base === 32700) && zone >= 1 && zone <= 60) {
    return { zone, south: base === 32700 };
  }
  throw new Error(`SRID ${srid} is not supported (use 4326, or WGS84 UTM 326xx / 327xx)`);
}

class WktParser {
  private readonly tokens: string[];
  private at = 0;
  private utm: UtmZone | null = null;

  constructor(text: string) {
    const srid = /^SRID\s*=\s*(\d+)\s*;/i.exec(text);
    if (srid) this.utm = zoneOfSrid(Number(srid[1]));
    this.tokens = text.slice(srid?.[0].length ?? 0).match(/[(),]|[^\s(),]+/g) ?? [];
  }

  parse(): Geometry {
    const geometry = geojsonGeometry(this.geometry());
    if (this.at < this.tokens.length) throw new Error(`unexpected “${this.tokens[this.at]}”`);
    if (!geometry) throw new Error('the geometry is empty');
    // A multi-part geometry of one part is just that part.
    return geometry.kind === 'MultiGeometry' && geometry.geometries.length === 1
      ? geometry.geometries[0]
      : geometry;
  }

  private expect(token: string): void {
    const got = this.tokens[this.at++];
    if (got !== token) throw new Error(`expected “${token}” but found “${got ?? 'the end'}”`);
  }

  /** "( item, item, … )" */
  private list<T>(item: () => T): T[] {
    this.expect('(');
    const out = [item()];
    while (this.tokens[this.at] === ',') {
      this.at++;
      out.push(item());
    }
    this.expect(')');
    return out;
  }

  private geometry(): GeoJson {
    const word = this.tokens[this.at++] ?? '';
    const m =
      /^(POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION)(ZM|Z|M)?$/i.exec(
        word,
      );
    if (!m) throw new Error(`“${word}” is not a supported WKT type`);
    let suffix = m[2];
    if (!suffix && /^(ZM|Z|M)$/i.test(this.tokens[this.at] ?? '')) suffix = this.tokens[this.at++];
    const dim = (suffix ?? '').toUpperCase() as Dimension;
    if (/^EMPTY$/i.test(this.tokens[this.at] ?? '')) throw new Error('the geometry is empty');

    const position = (): Position => this.position(dim);
    const line = (): Position[] => {
      const points = this.list(position);
      if (points.length < 2) throw new Error('a line needs at least 2 points');
      return points;
    };
    const ring = (): Position[] => this.ring(dim);
    switch (m[1].toUpperCase()) {
      case 'POINT': {
        const points = this.list(position);
        if (points.length > 1) throw new Error('a POINT has one position (use MULTIPOINT)');
        return { type: 'Point', coordinates: points[0] };
      }
      case 'LINESTRING':
        return { type: 'LineString', coordinates: line() };
      case 'POLYGON':
        return { type: 'Polygon', coordinates: this.list(ring) };
      case 'MULTIPOINT': {
        // Both MULTIPOINT(1 2, 3 4) and MULTIPOINT((1 2), (3 4)) are in use.
        const point = (): Position => {
          if (this.tokens[this.at] !== '(') return position();
          this.at++;
          const p = position();
          this.expect(')');
          return p;
        };
        return { type: 'MultiPoint', coordinates: this.list(point) };
      }
      case 'MULTILINESTRING':
        return { type: 'MultiLineString', coordinates: this.list(line) };
      case 'MULTIPOLYGON':
        return { type: 'MultiPolygon', coordinates: this.list(() => this.list(ring)) };
      default:
        return {
          type: 'GeometryCollection',
          geometries: this.list(() => this.geometry()),
        } as GeoJson;
    }
  }

  private ring(dim: Dimension): Position[] {
    const points = this.list(() => this.position(dim));
    const first = points[0];
    const last = points[points.length - 1];
    // KML rings must repeat their first point; forgive WKT that doesn't.
    if (first[0] !== last[0] || first[1] !== last[1]) points.push([...first]);
    if (points.length < 4) throw new Error('a polygon ring needs at least 3 different points');
    return points;
  }

  private position(dim: Dimension): Position {
    const n: number[] = [];
    while (this.at < this.tokens.length && !/^[(),]$/.test(this.tokens[this.at])) {
      n.push(toNumber(this.tokens[this.at++]));
    }
    const sizeOk = dim ? n.length === 2 + dim.length : n.length >= 2 && n.length <= 4;
    if (!sizeOk) {
      throw new Error(
        `a position needs ${dim ? 2 + dim.length : '2 to 4'} numbers but one has ${n.length}`,
      );
    }
    let [x, y] = n;
    if (this.utm) {
      const error = utmRangeError(x, y);
      if (error) throw new Error(`${error} (UTM WKT is easting, then northing)`);
      [x, y] = utmToLonLat(this.utm, x, y);
    } else if (Math.abs(x) > 180 || Math.abs(y) > 90) {
      throw new Error(
        `${x} ${y} is not a longitude and latitude ` +
          '(WKT is longitude first; for UTM, start with SRID=326xx; or SRID=327xx;)',
      );
    }
    // KML has altitudes but no measures, so M values are dropped.
    return n.length > 2 && dim !== 'M' ? [x, y, n[2]] : [x, y];
  }
}

/** Index just past the bracket closing the one that ends at `open`, or -1. */
function closingBracket(text: string, open: number): number {
  let depth = 1;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

// ---- entry point ------------------------------------------------------------

export function parseCoordinateText(text: string): CoordinateText {
  const geometries: Geometry[] = [];
  const errors: string[] = [];
  let line = 1;
  let at = 0;

  while (at < text.length) {
    // Between entries: blank space, and separators or quotes from a pasted CSV.
    if (/[\s;"]/.test(text[at])) {
      if (text[at] === '\n') line++;
      at++;
      continue;
    }
    WKT_START.lastIndex = at;
    const wkt = WKT_START.exec(text);
    let end: number;
    try {
      if (wkt) {
        end = closingBracket(text, WKT_START.lastIndex);
        if (end < 0) {
          end = text.length;
          throw new Error('the WKT has an unclosed bracket');
        }
        geometries.push(new WktParser(text.slice(at, end)).parse());
      } else {
        const newline = text.indexOf('\n', at);
        end = newline < 0 ? text.length : newline;
        geometries.push(parseLine(text.slice(at, end).trim().replace(/[;,"]+$/, '')));
      }
    } catch (err) {
      errors.push(`Line ${line}: ${err instanceof Error ? err.message : String(err)}.`);
    }
    line += text.slice(at, end!).split('\n').length - 1;
    at = end!;
  }
  return { geometries, errors };
}

/** Every position in a geometry. */
function* positions(g: Geometry): Generator<Position> {
  if (g.kind === 'Point') yield g.coordinates;
  else if (g.kind === 'LineString') yield* g.coordinates;
  else if (g.kind === 'Polygon') yield* g.outerBoundary;
  else for (const part of g.geometries) yield* positions(part);
}

/** [west, south, east, north] around geometries, padded so a lone point has some context. */
export function paddedBounds(geometries: Geometry[]): [number, number, number, number] {
  let [west, south, east, north] = [180, 90, -180, -90];
  for (const g of geometries) {
    for (const [lon, lat] of positions(g)) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
  }
  const pad = Math.max(0.005, 0.25 * Math.max(east - west, north - south));
  return [
    Math.max(-180, west - pad),
    Math.max(-90, south - pad),
    Math.min(180, east + pad),
    Math.min(90, north + pad),
  ];
}

const KIND_LABEL: Record<Geometry['kind'], string> = {
  Point: 'Point',
  LineString: 'Line',
  Polygon: 'Polygon',
  MultiGeometry: 'Multi-part',
};

/** Feature names: the typed one, or the kind of shape; numbered if there are several. */
export function featureNames(geometries: Geometry[], name: string): string[] {
  return geometries.map((g, i) => {
    const base = name.trim() || KIND_LABEL[g.kind];
    return geometries.length > 1 ? `${base} ${i + 1}` : base;
  });
}

/** One line on what an entry was read as, for the dialog's preview. */
export function describeGeometry(g: Geometry): string {
  if (g.kind === 'Point') {
    const [lon, lat, alt] = g.coordinates;
    return `Point at ${lat.toFixed(6)}, ${lon.toFixed(6)}${alt === undefined ? '' : `, ${alt} m`}`;
  }
  if (g.kind === 'LineString') return `Line, ${g.coordinates.length} points`;
  if (g.kind === 'Polygon') {
    const holes = g.innerBoundaries.length;
    return (
      `Polygon, ${g.outerBoundary.length - 1} vertices` +
      (holes ? `, ${holes} hole${holes === 1 ? '' : 's'}` : '')
    );
  }
  return `Multi-part, ${g.geometries.length} parts`;
}
