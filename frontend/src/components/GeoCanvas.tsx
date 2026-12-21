import { createContext, useContext, type ReactNode } from 'react';
import type { Geometry, Position } from 'geojson';

// A small, dependency-free lon/lat canvas for review screens. It needs no network tiles, so it works offline
// and in front of a jury. Longitude is scaled by cos(latitude) so shapes keep their real proportions.
export type Bounds = [number, number, number, number]; // west, south, east, north

interface Proj { x: (lon: number) => number; y: (lat: number) => number; w: number; h: number; k: number }
const ProjCtx = createContext<Proj | null>(null);
export const useProj = () => {
  const p = useContext(ProjCtx);
  if (!p) throw new Error('useProj outside GeoCanvas');
  return p;
};

export function GeoCanvas({ bounds, children, label, className }: { bounds: Bounds; children: ReactNode; label: string; className?: string }) {
  const [w, s, e, n] = bounds;
  const k = Math.cos(((s + n) / 2) * Math.PI / 180);
  const W = 1000;
  const H = Math.max(200, Math.round(W * (n - s) / ((e - w) * k)));
  const proj: Proj = { x: (lon) => ((lon - w) / (e - w)) * W, y: (lat) => ((n - lat) / (n - s)) * H, w: W, h: H, k };
  return (
    <svg className={`geo-canvas ${className ?? ''}`} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}
      preserveAspectRatio="xMidYMid meet">
      <ProjCtx.Provider value={proj}>{children}</ProjCtx.Provider>
    </svg>
  );
}

const ring = (p: Proj, coords: Position[]) => coords.map(([x, y], i) => `${i ? 'L' : 'M'}${p.x(x).toFixed(1)},${p.y(y).toFixed(1)}`).join('') + 'Z';

export function geometryPath(p: Proj, g: Geometry | null | undefined): string {
  if (!g) return '';
  if (g.type === 'Polygon') return g.coordinates.map((r) => ring(p, r)).join('');
  if (g.type === 'MultiPolygon') return g.coordinates.map((poly) => poly.map((r) => ring(p, r)).join('')).join('');
  return '';
}

export function GeoPath({ geometry, className, title, onClick }: { geometry: Geometry | null | undefined; className?: string; title?: string; onClick?: () => void }) {
  const p = useProj();
  return <path d={geometryPath(p, geometry)} className={className} fillRule="evenodd" onClick={onClick}
    role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined}
    onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } : undefined}>
    {title && <title>{title}</title>}</path>;
}

export function GeoImage({ href, bounds, opacity = 1, clip }: { href: string; bounds: Bounds; opacity?: number; clip?: string }) {
  const p = useProj();
  const [w, s, e, n] = bounds;
  return <image href={href} x={p.x(w)} y={p.y(n)} width={p.x(e) - p.x(w)} height={p.y(s) - p.y(n)}
    preserveAspectRatio="none" opacity={opacity} clipPath={clip} />;
}

/** Scale bar: picks a round distance close to a fifth of the canvas width. */
export function ScaleBar({ bounds }: { bounds: Bounds }) {
  const p = useProj();
  const [w, , e] = bounds;
  const metres = (e - w) * 111320 * p.k;
  const target = metres / 5;
  const nice = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000].reduce((a, b) => Math.abs(b - target) < Math.abs(a - target) ? b : a);
  const px = (nice / metres) * p.w;
  return <g className="geo-scale" transform={`translate(${p.w - px - 28},${p.h - 26})`}>
    <rect x={-10} y={-24} width={px + 20} height={36} rx={6} />
    <line x1={0} x2={px} y1={0} y2={0} /><line x1={0} x2={0} y1={-5} y2={5} /><line x1={px} x2={px} y1={-5} y2={5} />
    <text x={px / 2} y={-8} textAnchor="middle">{nice >= 1000 ? `${nice / 1000} km` : `${nice} m`}</text>
  </g>;
}

export function boundsOf(geoms: (Geometry | null | undefined)[], padFraction = 0.12): Bounds | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const visit = (c: Position) => { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); };
  for (const g of geoms) {
    if (!g) continue;
    if (g.type === 'Polygon') g.coordinates.forEach((r) => r.forEach(visit));
    else if (g.type === 'MultiPolygon') g.coordinates.forEach((poly) => poly.forEach((r) => r.forEach(visit)));
    else if (g.type === 'Point') visit(g.coordinates);
  }
  if (!isFinite(w)) return null;
  const dx = (e - w) * padFraction || 0.005, dy = (n - s) * padFraction || 0.005;
  return [w - dx, s - dy, e + dx, n + dy];
}
