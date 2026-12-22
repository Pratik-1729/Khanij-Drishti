import { useMemo, useState } from 'react';
import { Download, Layers3, Mountain } from 'lucide-react';
import { CesiumTerrainView, type TerrainOutline } from './CesiumTerrainView';
import { LeaseVolumePanel } from './LeaseVolumePanel';
import type { LeaseVolume } from '../api';
import { useI18n } from '../i18n';
import { Button } from './ui/Button';
import { Slider } from './ui/Slider';
import { Switch } from './ui/Switch';
import { downloadTerrainGlb } from './terrainExport';
import type { SurfaceMode, TerrainAnalysis, TerrainRegion } from './terrainTypes';

export function TerrainWorkbench({ theme, leaseId, officer, onLease, onOpen }: {
  theme: 'light' | 'dark'; leaseId: string | null; officer: string;
  onLease: (id: string) => void; onOpen: (view: 'cases') => void;
}) {
  const { t } = useI18n();
  const [volume, setVolume] = useState<LeaseVolume | null>(null);
  const [outlines, setOutlines] = useState<TerrainOutline[]>([]);
  const analysis: TerrainAnalysis | null = volume?.terrain ?? null;
  const [mode, setMode] = useState<SurfaceMode>('change');
  const [exaggeration, setExaggeration] = useState(1.4);
  const [baseLayer, setBaseLayer] = useState<'satellite' | 'theme'>('satellite');
  const [showDem, setShowDem] = useState(true);
  const [opacity, setOpacity] = useState(0.85);
  const [mapError, setMapError] = useState('');
  const [minRegionAreaHa, setMinRegionAreaHa] = useState(0.1);
  const [minRegionExcessDepth, setMinRegionExcessDepth] = useState(0.1);
  const [regionFocus, setRegionFocus] = useState<{ longitude: number; latitude: number; height: number; key: number } | null>(null);
  const [message, setMessage] = useState('');

  const candidateRegions = useMemo(() => analysis?.regions
    ? [...analysis.regions.cut, ...analysis.regions.fill].sort((a, b) => b.volume_m3 - a.volume_m3) : [], [analysis]);
  const matchingRegions = useMemo(() => candidateRegions
    .filter((r) => r.area_m2 >= minRegionAreaHa * 10000 && r.max_excess_depth >= minRegionExcessDepth),
  [candidateRegions, minRegionAreaHa, minRegionExcessDepth]);
  const filteredRegions = matchingRegions.slice(0, 8);
  const flyTo = (center: { longitude: number; latitude: number }, areaM2: number) => {
    setMode('change'); setShowDem(true);
    setRegionFocus({ ...center, height: Math.max(1000, Math.sqrt(areaM2) * 8), key: Date.now() });
  };
  const focusRegion = (r: TerrainRegion) => flyTo(r.center, r.area_m2);
  const exportMesh = () => {
    if (!analysis) return;
    try { downloadTerrainGlb(analysis, mode, exaggeration); }
    catch (e) { setMessage(e instanceof Error ? e.message : 'Could not export the 3D model.'); }
  };
  const onVolume = (v: LeaseVolume | null) => {
    setVolume(v); setMode('change'); setMessage('');
  };

  return (
    <main className="terrain-studio" id="terrain-main" aria-label={t('nav_measure_volume')}>
      <div className="terrain-workspace">
        <section className="viewer-card terrain-viewer-card" aria-label={t('mv_viewer')}>
          <div className="scene-wrap map-scene-wrap">
            <CesiumTerrainView outlines={outlines} analysis={analysis} mode={mode} exaggeration={exaggeration} opacity={opacity}
              baseLayer={baseLayer} theme={theme} showDem={showDem} isDemo={false} hasPair
              focusCoordinate={regionFocus} candidateRegions={candidateRegions} filteredRegions={filteredRegions}
              matchingRegionCount={matchingRegions.length} minRegionAreaHa={minRegionAreaHa} minRegionExcessDepth={minRegionExcessDepth}
              onMinRegionAreaChange={setMinRegionAreaHa} onMinRegionDepthChange={(value) => setMinRegionExcessDepth(Math.max(0, value))}
              onFocusRegion={focusRegion} onModeChange={setMode}
              onBasemapChange={setBaseLayer} onMapError={setMapError} />
            {!analysis && <div className="terrain-empty-state empty-overlay">
              <span className="empty-state-icon"><Mountain size={20} /></span>
              <strong>{leaseId ? t('mv_empty_lease') : t('mv_empty')}</strong>
              <span>{t('mv_empty_hint')}</span>
            </div>}
            {mapError && <div className="map-warning" role="status">{mapError}</div>}
          </div>
        </section>

        <aside className="terrain-analysis-panel" aria-label={t('nav_measure_volume')}>
          <header className="terrain-analysis-panel-header">
            <div className="terrain-panel-title-icon"><Mountain size={18} /></div>
            <div className="terrain-panel-title-copy">
              <span className="terrain-panel-eyebrow">{t('workflow_volume')}</span>
              <h2>{leaseId ?? t('nav_measure_volume')}</h2>
              <p>{analysis ? `${analysis.grid.width} × ${analysis.grid.height} · ${analysis.crs}` : t('mv_subtitle')}</p>
            </div>
          </header>

          <LeaseVolumePanel leaseId={leaseId} officer={officer} theme={theme} onLease={onLease}
            onResult={onVolume} onOutlines={setOutlines} onOpen={onOpen} onFocus={flyTo} />

          {analysis && <section className="terrain-panel-section terrain-panel-adjustments">
            <div className="terrain-panel-section-title"><span>03</span><b>{t('mv_display')}</b></div>
            <label className="terrain-panel-slider"><span>{t('mv_exaggeration')} <b>{exaggeration.toFixed(1)}×</b></span>
              <Slider aria-label={t('mv_exaggeration')} min={0.5} max={3} step={0.1} value={[exaggeration]}
                onValueChange={(value) => setExaggeration(value[0])} />
            </label>
            <div className="terrain-panel-switch-row"><span><b>{t('mv_mesh')}</b><small>{t('mv_mesh_hint')}</small></span>
              <Switch checked={showDem} onCheckedChange={setShowDem} aria-label={t('mv_mesh')} />
            </div>
            {showDem && <label className="terrain-panel-slider"><span>{t('mv_opacity')} <b>{Math.round(opacity * 100)}%</b></span>
              <Slider aria-label={t('mv_opacity')} min={0.25} max={1} step={0.05} value={[opacity]} onValueChange={(value) => setOpacity(value[0])} />
            </label>}
            {analysis.provenance && <details className="terrain-quality-details">
              <summary>{t('mv_quality')}</summary>
              <div><b>{t('mv_grid')}</b><span>{analysis.provenance.prepared_crs} · {analysis.provenance.grid_width} × {analysis.provenance.grid_height}</span></div>
              {analysis.provenance.sources.map((source, index) => <div key={`${source.crs}-${index}`}>
                <b>{index === 0 ? t('mv_before') : t('mv_after')}</b>
                <span>{source.crs ?? '?'} · {source.width} × {source.height} · {source.valid_fraction.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 })} valid · {source.vertical_units ?? 'units unknown'} · {source.vertical_datum ?? 'datum unknown'}</span>
              </div>)}
              {analysis.quality?.volume_interpretation.reasons.map((reason) => <p key={reason}>{reason}</p>)}
            </details>}
            <Button variant="ghost" className="mv-glb" onClick={exportMesh}><Download size={14} /> {t('mv_glb')}</Button>
          </section>}
        </aside>
      </div>

      <section className="terrain-results-dock" aria-label={t('mv_results')}>
        {analysis ? <div className="terrain-quality-strip"><span className="quality-strip-dot" /><Layers3 size={13} /> {volume?.before.source === 'survey' && volume?.after.source === 'survey' ? t('mv_dock_survey') : t('mv_dock_note')} {analysis.grid.width} × {analysis.grid.height} · {analysis.crs}</div>
          : <div className="terrain-empty-summary">{t('mv_empty_hint')}</div>}
        {message && <div className="terrain-message error" role="status">{message}</div>}
      </section>
    </main>
  );
}
