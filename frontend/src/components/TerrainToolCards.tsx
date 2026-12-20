import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { Button } from './ui/Button';
import type { SurfaceMode, TerrainAnalysis, TerrainRegion } from './terrainTypes';

type CardPosition = { left: number; top: number };

interface DraggableToolCardProps {
  title: string;
  initialPosition: CardPosition;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}

/** Shared draggable, closeable frame used by the terrain tool cards. */
export function DraggableToolCard({ title, initialPosition, className = '', onClose, children }: DraggableToolCardProps) {
  const cardRef = useRef<HTMLElement>(null);
  const positionRef = useRef<CardPosition>(initialPosition);
  const dragRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [position, setPosition] = useState(initialPosition);
  const clamp = (next: CardPosition): CardPosition => {
    const card = cardRef.current;
    const bounds = card?.parentElement?.getBoundingClientRect();
    const width = card?.getBoundingClientRect().width ?? 320;
    const height = card?.getBoundingClientRect().height ?? 360;
    return bounds ? {
      left: Math.max(48, Math.min(Math.max(48, bounds.width - width), next.left)),
      top: Math.max(8, Math.min(Math.max(8, bounds.height - height), next.top)),
    } : next;
  };
  const moveTo = (next: CardPosition) => {
    const bounded = clamp(next);
    positionRef.current = bounded;
    setPosition(bounded);
  };

  useEffect(() => { moveTo(initialPosition); }, []);

  return <section ref={cardRef} className={`terrain-floating-tool-card ${className}`} style={{ left: position.left, top: position.top }}
    aria-label={`${title} tool card`}
    onPointerDown={(event) => event.stopPropagation()} onPointerMove={(event) => event.stopPropagation()}
    onPointerUp={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}
    onMouseUp={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()}
    onTouchMove={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
    <header className="terrain-floating-tool-header"
      aria-label={`Move ${title} card; use arrow keys to reposition`}
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest('button')) return;
        event.preventDefault();
        event.stopPropagation();
        dragRef.current = { x: event.clientX, y: event.clientY, ...positionRef.current };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = dragRef.current;
        if (!start) return;
        moveTo({ left: start.left + event.clientX - start.x, top: start.top + event.clientY - start.y });
      }}
      onPointerUp={(event) => {
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onKeyDown={(event) => {
        const delta = event.shiftKey ? 30 : 10;
        const directions: Record<string, CardPosition> = {
          ArrowLeft: { left: -delta, top: 0 }, ArrowRight: { left: delta, top: 0 },
          ArrowUp: { left: 0, top: -delta }, ArrowDown: { left: 0, top: delta },
        };
        const direction = directions[event.key];
        if (!direction) return;
        event.preventDefault();
        moveTo({ left: positionRef.current.left + direction.left, top: positionRef.current.top + direction.top });
      }} tabIndex={0}>
      <b>{title}</b><span className="terrain-drag-hint">Drag to move</span>
      <Button variant="ghost" aria-label={`Close ${title}`} title="Close card" onClick={onClose}><X size={14} /></Button>
    </header>
    <div className="terrain-floating-tool-body">{children}</div>
  </section>;
}

export function SurfaceDisplayToolCard({ mode, hasPair, onModeChange, onClose }: {
  mode: SurfaceMode;
  hasPair: boolean;
  onModeChange: (mode: SurfaceMode) => void;
  onClose: () => void;
}) {
  return <DraggableToolCard title="Surface display" initialPosition={{ left: 56, top: 56 }}
    className="terrain-surface-floating-card" onClose={onClose}>
    <p className="terrain-tool-card-description">Choose a visualization for the mesh. Slope and hillshade use the After surface.</p>
    <div className="terrain-tool-mode-grid">
      {([{ mode: 'change', title: 'Cut / fill', description: 'Difference heatmap', disabled: !hasPair },
        { mode: 'after', title: 'After DEM', description: 'Elevation colors', disabled: false },
        { mode: 'before', title: 'Before DEM', description: 'Earlier elevation', disabled: !hasPair },
        { mode: 'slope', title: 'Slope', description: 'Apparent angle', disabled: false },
        { mode: 'hillshade', title: 'Hillshade', description: 'NW simulated light', disabled: false}] as const).map((item) =>
        <button type="button" key={item.mode} className={`terrain-tool-mode-card${mode === item.mode ? ' active' : ''}`}
          aria-pressed={mode === item.mode} disabled={item.disabled} onClick={() => onModeChange(item.mode)}>
          <b>{item.title}</b><small>{item.description}</small>
        </button>)}
    </div>
    {mode === 'slope' && <small className="terrain-region-caveat">Slope assumes compatible vertical and horizontal units; verify source metadata.</small>}
  </DraggableToolCard>;
}

export function CandidateRegionsToolCard({
  analysis, candidates, filtered, matchingCount, minAreaHa, minExcessDepth,
  onAreaChange, onDepthChange, onFocus, onClose,
}: {
  analysis: TerrainAnalysis;
  candidates: TerrainRegion[];
  filtered: TerrainRegion[];
  matchingCount: number;
  minAreaHa: number;
  minExcessDepth: number;
  onAreaChange: (value: number) => void;
  onDepthChange: (value: number) => void;
  onFocus: (region: TerrainRegion) => void;
  onClose: () => void;
}) {
  return <DraggableToolCard title={`Candidate regions · ${candidates.length} detected`} initialPosition={{ left: 365, top: 68 }}
    className="terrain-region-floating-card" onClose={onClose}>
    <p className="terrain-tool-card-description">8-connected clusters on the compact preview grid. Adjacent features may merge; candidates are not surveyed boundaries.</p>
    <div className="terrain-region-filters">
      <label>Minimum area
        <select value={minAreaHa} onChange={(event) => onAreaChange(Number(event.target.value))}>
          <option value={0}>No minimum</option><option value={0.01}>0.01 ha</option><option value={0.05}>0.05 ha</option>
          <option value={0.1}>0.10 ha</option><option value={0.5}>0.50 ha</option><option value={1}>1.00 ha</option>
        </select>
      </label>
      <label>Min excess depth
        <span><input type="number" min="0" max="10" step="0.05" value={minExcessDepth}
          onChange={(event) => onDepthChange(Number(event.target.value) || 0)} />
          {analysis.quality?.vertical_reference_verified ? 'm' : 'source units'}</span>
      </label>
    </div>
    {filtered.length > 0 ? <ol className="terrain-region-list">
      {filtered.map((region) => <li key={region.id} className={region.kind}>
        <div className="terrain-region-head"><b>{region.kind === 'cut' ? 'Potential cut' : 'Potential fill'} · {region.id.slice(-3)}</b>
          <span>{(region.area_m2 / 10000).toFixed(2)} ha</span></div>
        <div className="terrain-region-stats"><span>Volume* <b>{region.volume_m3.toLocaleString('en-IN', { maximumFractionDigits: 0 })} m³</b></span>
          <span>Mean / max excess <b>{region.mean_excess_depth.toFixed(2)} / {region.max_excess_depth.toFixed(2)}</b></span></div>
        <div className="terrain-region-head"><small>{region.center.latitude.toFixed(4)}° N, {region.center.longitude.toFixed(4)}° E</small>
          <Button variant="outline" onClick={() => onFocus(region)}>Focus</Button></div>
      </li>)}
    </ol> : <p className="terrain-region-empty">No zones meet these filters.</p>}
    <small className="terrain-region-caveat">*Threshold-adjusted screening estimate. Confirm units, datum and co-registration; not a verified volume.</small>
    {matchingCount > filtered.length && <small className="terrain-region-caveat">Showing {filtered.length} of {matchingCount} matching zones by volume.</small>}
  </DraggableToolCard>;
}

export interface TerrainPointInspection {
  longitude: number;
  latitude: number;
  before: number | null;
  after: number | null;
  change: number | null;
  status: string;
}

export function PointInspectionToolCard({ inspection, notice, hasPair, verticalUnits, onClose }: {
  inspection: TerrainPointInspection | null;
  notice: string;
  hasPair: boolean;
  verticalUnits: string;
  onClose: () => void;
}) {
  return <DraggableToolCard title="Point inspection" initialPosition={{ left: 56, top: 220 }}
    className="terrain-interaction-floating-card" onClose={onClose}>
    {notice && <div className="terrain-tool-notice" role="status">{notice}</div>}
    {inspection && <section className="terrain-inspection-card terrain-floating-inner-card" aria-live="polite">
      <span className="terrain-inspection-coords">{inspection.latitude.toFixed(5)}° N, {inspection.longitude.toFixed(5)}° E</span>
      <b>{inspection.status}</b>
      {hasPair ? <div className="terrain-inspection-values">
        <span>Before <b>{inspection.before === null ? 'NoData' : `${inspection.before.toFixed(2)} ${verticalUnits}`}</b></span>
        <span>After <b>{inspection.after === null ? 'NoData' : `${inspection.after.toFixed(2)} ${verticalUnits}`}</b></span>
        <span>Before − After <b>{inspection.change === null ? '—' : `${inspection.change > 0 ? '+' : ''}${inspection.change.toFixed(2)} ${verticalUnits}`}</b></span>
      </div> : <span>Elevation: {inspection.after === null ? 'NoData' : `${inspection.after.toFixed(2)} ${verticalUnits}`}</span>}
      {hasPair && <small>Positive difference indicates potential cut; negative indicates potential fill. Thresholded change is preliminary.</small>}
    </section>}
  </DraggableToolCard>;
}

export interface TerrainProfilePoint {
  distanceM: number;
  longitude: number;
  latitude: number;
  before: number | null;
  after: number | null;
}

function profilePath(points: TerrainProfilePoint[], key: 'before' | 'after', min: number, max: number): string {
  const values = points.map((point) => point[key]);
  const width = 320, height = 110, left = 28, top = 8, bottom = 20;
  let path = '', penDown = false;
  values.forEach((value, index) => {
    if (value === null) { penDown = false; return; }
    const x = left + (points.length <= 1 ? 0 : index / (points.length - 1) * (width - left - 6));
    const y = top + (1 - (value - min) / Math.max(max - min, 0.001)) * (height - top - bottom);
    path += `${penDown ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `;
    penDown = true;
  });
  return path.trim();
}

export function ElevationProfileToolCard({ profile, notice, hasPair, min, max, verticalUnits, onClear, onClose }: {
  profile: TerrainProfilePoint[] | null;
  notice: string;
  hasPair: boolean;
  min: number;
  max: number;
  verticalUnits: string;
  onClear: () => void;
  onClose: () => void;
}) {
  return <DraggableToolCard title="Elevation profile" initialPosition={{ left: 56, top: 220 }}
    className="terrain-interaction-floating-card" onClose={onClose}>
    {notice && <div className="terrain-tool-notice" role="status">{notice}</div>}
    {profile && <section className="terrain-profile-card terrain-floating-inner-card" aria-live="polite">
      <div className="terrain-analysis-card-heading"><b>Cross-section result</b>
        <Button variant="outline" aria-label="Clear profile and draw again" title="Clear and draw again" onClick={onClear}><RotateCcw size={13} /></Button></div>
      <svg viewBox="0 0 320 110" role="img" aria-label={hasPair ? 'Before and after elevation profile chart' : 'Elevation profile chart'}>
        <path d="M28 8V90H314" className="terrain-profile-axis" />
        <text x="2" y="13">{max.toFixed(0)}</text><text x="2" y="89">{min.toFixed(0)}</text>
        {hasPair && <path d={profilePath(profile, 'before', min, max)} className="terrain-profile-before" />}
        <path d={profilePath(profile, 'after', min, max)} className="terrain-profile-after" />
        <text x="28" y="105">0 m</text><text x="265" y="105">{((profile.at(-1)?.distanceM ?? 0) / 1000).toFixed(2)} km</text>
      </svg>
      <div className="terrain-profile-legend">{hasPair && <span><i className="profile-before-key" />Before</span>}<span><i className="profile-after-key" />{hasPair ? 'After' : 'Elevation'}</span></div>
      <small>{profile.length} samples · NoData gaps are left blank · {verticalUnits}</small>
    </section>}
  </DraggableToolCard>;
}
