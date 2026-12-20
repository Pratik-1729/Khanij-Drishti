import { useMemo, useRef, useState } from 'react';
import { BarChart3, Download, FileUp, Layers3, Mountain, RotateCcw, X } from 'lucide-react';
import { CesiumTerrainView } from './CesiumTerrainView';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Slider } from './ui/Slider';
import { Tabs } from './ui/Tabs';
import { Switch } from './ui/Switch';
import { downloadTerrainGlb } from './terrainExport';

export type SurfaceMode = 'change' | 'after' | 'before';

export interface TerrainGrid {
  width: number;
  height: number;
  elevation_m: (number | null)[][];
  before_elevation_m: (number | null)[][];
  removed_m: (number | null)[][];
  fill_m: (number | null)[][];
  change_m: (number | null)[][];
  coordinates: [number, number][][];
  bounds: [number, number, number, number] | null;
}

export interface TerrainAnalysis {
  job_id?: string;
  job_access_token?: string;
  source_assets?: { asset_id: string; role?: string; filename: string; sha256: string; size_bytes: number; access_token: string }[];
  grid: TerrainGrid;
  metrics: {
    potential_removed_m3: number;
    potential_fill_m3: number;
    changed_area_m2: number;
    max_cut_m: number;
    min_elevation_m: number;
    max_elevation_m: number;
    valid_cells: number;
    pixel_area_m2: number;
    min_change_threshold_m: number;
  };
  crs: string;
  quality_note: string;
}

function makeDemo(): TerrainAnalysis {
  const size = 64;
  const before: number[][] = [];
  const after: number[][] = [];
  const removed: number[][] = [];
  const fill: number[][] = [];
  const change: number[][] = [];
  let volume = 0;
  let fillVolume = 0;
  let changedCount = 0;
  let maxCut = 0;
  const cellArea = (1800 / (size - 1)) * (1400 / (size - 1));
  for (let row = 0; row < size; row += 1) {
    const bRow: number[] = [], aRow: number[] = [], rRow: number[] = [], fRow: number[] = [], cRow: number[] = [];
    for (let col = 0; col < size; col += 1) {
      const x = (col / (size - 1) - 0.5) * 2;
      const y = (row / (size - 1) - 0.5) * 2;
      const rolling = 258 + 22 * Math.sin(x * 2.3) * Math.cos(y * 1.7) + 14 * Math.sin((x + y) * 3.2);
      const pitRadius = Math.sqrt(((x - 0.14) * 1.25) ** 2 + ((y + 0.04) * 1.7) ** 2);
      const cut = pitRadius < 0.76 ? Math.max(0, 11.5 * (1 - pitRadius / 0.82)) : 0;
      const fillPatch = Math.max(0, 2.2 * (1 - Math.sqrt((x + 0.5) ** 2 + (y - 0.45) ** 2) / 0.28));
      const a = rolling - cut + fillPatch;
      const diff = rolling - a;
      const removedM = Math.max(diff - 0.1, 0);
      const fillM = Math.max(-diff - 0.1, 0);
      bRow.push(rolling);
      aRow.push(a);
      rRow.push(removedM);
      fRow.push(fillM);
      cRow.push(diff);
      volume += removedM * cellArea;
      fillVolume += fillM * cellArea;
      if (Math.abs(diff) > 0.1) changedCount += 1;
      maxCut = Math.max(maxCut, diff);
    }
    before.push(bRow); after.push(aRow); removed.push(rRow); fill.push(fRow); change.push(cRow);
  }
  const elevations = after.flat();
  // Illustrative only: place the synthetic test grid near Bhandara for geographic context in the Cesium scene.
  const west = 79.62, east = 79.638, south = 21.1, north = 21.112;
  const coordinates: [number, number][][] = Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => [
      west + (east - west) * col / (size - 1),
      north - (north - south) * row / (size - 1),
    ] as [number, number]));
  return {
    grid: { width: size, height: size, elevation_m: after, before_elevation_m: before,
      removed_m: removed, fill_m: fill, change_m: change, coordinates, bounds: [0, 0, 1800, 1400] },
    metrics: { potential_removed_m3: volume, potential_fill_m3: fillVolume, changed_area_m2: changedCount * cellArea,
      max_cut_m: maxCut, min_elevation_m: Math.min(...elevations), max_elevation_m: Math.max(...elevations),
      valid_cells: size * size, pixel_area_m2: cellArea, min_change_threshold_m: 0.1 },
    crs: 'DEMO · Local metric grid',
    quality_note: 'Synthetic terrain for interface demonstration only. Replace with co-registered, surveyed DEMs before using measurements.',
  };
}

const DEMO = makeDemo();
const DEMO_ENABLED = import.meta.env.VITE_TERRAIN_DEMO_ENABLED !== 'false';

function explainUploadError(status: number, detail?: string) {
  const explanation = detail?.trim();
  if (status === 413) return 'Upload too large. Each GeoTIFF must be under 100 MB.';
  if (status === 415) return 'Unsupported file type. Choose a GeoTIFF DEM or DSM (.tif or .tiff).';
  if (status === 422) return `The elevation data failed validation: ${explanation || 'check the declared CRS, overlapping coverage, elevation units, band count, and NoData mask.'}`;
  if (explanation) return `Upload or processing failed: ${explanation}`;
  return `Processing failed (HTTP ${status}). Check the file and try again.`;
}

export function TerrainWorkbench({ theme }: { theme: 'light' | 'dark' }) {
  const [analysis, setAnalysis] = useState<TerrainAnalysis | null>(DEMO_ENABLED ? DEMO : null);
  const [mode, setMode] = useState<SurfaceMode>('change');
  const [exaggeration, setExaggeration] = useState(1.4);
  const [baseLayer, setBaseLayer] = useState<'satellite' | 'theme'>('satellite');
  const [showDem, setShowDem] = useState(true);
  const [opacity, setOpacity] = useState(0.9);
  const [mapError, setMapError] = useState('');
  const [analysisMode, setAnalysisMode] = useState<'pair' | 'single'>('pair');
  const [singleFile, setSingleFile] = useState<File | null>(null);
  const [beforeFile, setBeforeFile] = useState<File | null>(null);
  const [afterFile, setAfterFile] = useState<File | null>(null);
  const [threshold, setThreshold] = useState(0.1);
  const [busy, setBusy] = useState(false);
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [message, setMessage] = useState(DEMO_ENABLED
    ? 'Showing illustrative DEM change. Upload an aligned DEM pair to analyze your own survey.'
    : 'Demo terrain is disabled. Choose a GeoTIFF to build a terrain mesh.');
  const [messageKind, setMessageKind] = useState<'info' | 'error'>('info');
  const [isDemo, setIsDemo] = useState(DEMO_ENABLED);
  const requestVersion = useRef(0);

  const changedHa = useMemo(() => (analysis?.metrics.changed_area_m2 ?? 0) / 10000,
    [analysis?.metrics.changed_area_m2]);
  const metricsUnavailable = analysisMode === 'single' && !isDemo;
  const formatMetric = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 0 });
  const fileLabel = (file: File | null) => file?.name ?? 'Choose GeoTIFF…';
  const markInputChanged = () => {
    requestVersion.current += 1;
    setBusy(false);
    setAnalysis(null);
    setIsDemo(false);
    setMessage('Input changed. Run the selected terrain task to create a fresh result.');
    setMessageKind('info');
  };

  const runAnalysis = async () => {
    if (analysisMode === 'single' && !singleFile) {
      setMessage('Choose a GeoTIFF DEM to build its terrain surface.');
      setMessageKind('error');
      return;
    }
    if (analysisMode === 'pair' && (!beforeFile || !afterFile)) {
      setMessage('Choose both the before and after GeoTIFF files first.');
      setMessageKind('error');
      return;
    }
    const request = ++requestVersion.current;
    const form = new FormData();
    const endpoint = analysisMode === 'single' ? '/api/terrain/mesh' : '/api/terrain/analyze';
    if (analysisMode === 'single') {
      form.append('dem', singleFile!);
    } else {
      form.append('before', beforeFile!);
      form.append('after', afterFile!);
      form.append('min_change_m', String(threshold));
    }
    setBusy(true);
    setMessage(analysisMode === 'single' ? 'Reading elevation grid and building a terrain mesh…' : 'Aligning rasters and building the terrain preview…');
    setMessageKind('info');
    try {
      const response = await fetch(endpoint, { method: 'POST', body: form });
      const result = await response.json() as TerrainAnalysis | { detail?: string };
      if (request !== requestVersion.current) return;
      if (!response.ok) throw new Error(explainUploadError(response.status, 'detail' in result ? result.detail : undefined));
      const processed = result as TerrainAnalysis;
      setAnalysis(processed);
      setIsDemo(false);
      setMode(analysisMode === 'single' ? 'after' : 'change');
      const storedNote = processed.job_id ? ' Original source GeoTIFF stored privately.' : '';
      setMessage(analysisMode === 'single'
        ? `Terrain mesh ready. This single DEM preview does not estimate change or volume.${storedNote}`
        : `Terrain comparison complete. Review the difference layer and quality notes before sharing.${storedNote}`);
      setMessageKind('info');
      setTaskDialogOpen(false);
    } catch (error) {
      if (request !== requestVersion.current) return;
      setMessage(error instanceof Error ? error.message : 'Could not process these DEM files. Check that they are valid GeoTIFF elevation files.');
      setMessageKind('error');
    } finally {
      if (request === requestVersion.current) setBusy(false);
    }
  };

  const selectAnalysisMode = (next: 'pair' | 'single') => {
    requestVersion.current += 1;
    setBusy(false);
    setAnalysisMode(next);
    setMode(next === 'pair' ? 'change' : 'after');
    if (analysis && !isDemo) {
      setAnalysis(DEMO_ENABLED ? DEMO : null);
      setIsDemo(DEMO_ENABLED);
      setMessage(DEMO_ENABLED
        ? 'Task changed. Showing the illustrative DEM until the selected input is processed.'
        : 'Task changed. Choose the required GeoTIFF input to build a mesh.');
      setMessageKind('info');
    }
  };

  const openTaskDialog = (next: 'pair' | 'single') => {
    if (next !== analysisMode) selectAnalysisMode(next);
    setTaskDialogOpen(true);
  };

  const restoreDemo = () => {
    requestVersion.current += 1;
    setBusy(false);
    setAnalysis(DEMO_ENABLED ? DEMO : null);
    setAnalysisMode('pair');
    setSingleFile(null);
    setBeforeFile(null);
    setAfterFile(null);
    setMode('change');
    setIsDemo(DEMO_ENABLED);
    setMessage(DEMO_ENABLED
      ? 'Showing illustrative DEM change. Upload an aligned DEM pair to analyze your own survey.'
      : 'Demo terrain is disabled. Choose a GeoTIFF to build a terrain mesh.');
    setMessageKind('info');
  };

  const exportMesh = () => {
    if (!analysis) return;
    try { downloadTerrainGlb(analysis, mode, exaggeration); }
    catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not export the terrain mesh.');
      setMessageKind('error');
    }
  };

  const exportAnalysis = () => {
    if (!analysis) return;
    const sanitized = { ...analysis, job_access_token: undefined,
      source_assets: analysis.source_assets?.map((asset) => ({ ...asset, access_token: undefined })) };
    const blob = new Blob([JSON.stringify(sanitized, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'khanijdrishti-dem-analysis.json';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="terrain-studio" id="terrain-main" aria-label="Terrain evidence workspace">
      <div className="terrain-workspace">
        <section className="viewer-card terrain-viewer-card" aria-label="3D terrain comparison">
          <div className="scene-wrap map-scene-wrap">
            <CesiumTerrainView analysis={analysis} mode={mode} exaggeration={exaggeration} opacity={opacity}
              baseLayer={baseLayer} theme={theme} showDem={showDem} isDemo={isDemo}
              onBasemapChange={setBaseLayer} onMapError={setMapError} />
            {!analysis && <div className="terrain-empty-state empty-overlay">
              <span className="empty-state-icon"><FileUp size={20} /></span>
              <strong>No terrain loaded</strong>
              <span>Choose a single surface to build a mesh, or compare two surveys to review potential change.</span>
              <div className="empty-state-actions">
                <Button variant="primary" onClick={() => openTaskDialog('pair')}>Compare pair</Button>
                <Button variant="outline" onClick={() => openTaskDialog('single')}>Build one mesh</Button>
              </div>
            </div>}
            {mapError && <div className="map-warning" role="status">{mapError}</div>}
          </div>
        </section>

        <aside className="terrain-analysis-panel" aria-label="Detailed terrain analysis tools">
          <header className="terrain-analysis-panel-header">
            <div className="terrain-panel-title-icon"><Mountain size={18} /></div>
            <div className="terrain-panel-title-copy">
              <span className="terrain-panel-eyebrow">DEM WORKSPACE</span>
              <h2>Terrain Analysis</h2>
              <p>{analysis ? `${analysis.grid.width} × ${analysis.grid.height} · ${analysis.crs}` : 'Set up a DEM task and inspect the result.'}</p>
            </div>
            <span className={`terrain-panel-status ${analysis ? 'ready' : 'empty'}`}>{analysis ? isDemo ? 'DEMO' : 'READY' : 'EMPTY'}</span>
          </header>

          <section className="terrain-panel-section">
            <div className="terrain-panel-section-title"><span>01</span><b>Analysis task</b></div>
            <div className="terrain-panel-task-actions">
              <Button variant={analysisMode === 'pair' ? 'primary' : 'outline'} aria-pressed={analysisMode === 'pair'} onClick={() => openTaskDialog('pair')}>Compare pair</Button>
              <Button variant={analysisMode === 'single' ? 'primary' : 'outline'} aria-pressed={analysisMode === 'single'} onClick={() => openTaskDialog('single')}>Build one mesh</Button>
            </div>
          </section>

          <section className="terrain-panel-section">
            <div className="terrain-panel-section-title"><span>02</span><b>Surface view</b></div>
            <div className="terrain-panel-surface" role="group" aria-label="Surface view">
              {(['change', 'after', 'before'] as SurfaceMode[]).map((value) => <Button key={value}
                variant={mode === value ? 'primary' : 'outline'} aria-pressed={mode === value}
                disabled={!analysis || (analysisMode === 'single' && value !== 'after')}
                onClick={() => setMode(value)}>{value === 'change' ? 'Change heatmap' : value === 'after' ? 'After DEM' : 'Before DEM'}</Button>)}
            </div>
            <p className="terrain-panel-hint">{analysisMode === 'single' ? 'Single-surface tasks show the processed DEM.' : 'Compare cut/fill change or inspect either survey independently.'}</p>
          </section>

          <section className="terrain-panel-section terrain-panel-adjustments">
            <div className="terrain-panel-section-title"><span>03</span><b>Display adjustments</b></div>
            <label className="terrain-panel-slider"><span>Vertical exaggeration <b>{exaggeration.toFixed(1)}×</b></span>
              <Slider aria-label="Vertical exaggeration" min={0.5} max={3} step={0.1} value={[exaggeration]} disabled={!analysis}
                onValueChange={(value) => setExaggeration(value[0])} />
            </label>
            <div className="terrain-panel-switch-row"><span><b>Elevation mesh</b><small>Show or hide the processed surface</small></span>
              <Switch checked={showDem} onCheckedChange={setShowDem} disabled={!analysis} aria-label="Elevation mesh overlay" />
            </div>
            {analysis && showDem && <label className="terrain-panel-slider"><span>Mesh opacity <b>{Math.round(opacity * 100)}%</b></span>
              <Slider aria-label="Mesh opacity" min={0.25} max={1} step={0.05} value={[opacity]} onValueChange={(value) => setOpacity(value[0])} />
            </label>}
          </section>

          <section className="terrain-panel-section">
            <div className="terrain-panel-section-title"><span>04</span><b>Analysis results</b><BarChart3 size={15} /></div>
            <div className="terrain-panel-metrics">
              <article><span>Potential removed</span><strong>{analysis && !metricsUnavailable ? formatMetric(analysis.metrics.potential_removed_m3) : '—'}{analysis && !metricsUnavailable && <small>m³</small>}</strong><em>{metricsUnavailable ? 'Requires DEM pair' : 'Preliminary raster sum'}</em></article>
              <article><span>Changed footprint</span><strong>{analysis && !metricsUnavailable ? <>{changedHa.toFixed(2)}<small>ha</small></> : '—'}</strong><em>Above threshold</em></article>
              <article><span>Maximum cut</span><strong>{analysis && !metricsUnavailable ? <>{analysis.metrics.max_cut_m.toFixed(2)}<small>m</small></> : '—'}</strong><em>Before minus after</em></article>
              <article><span>Potential fill</span><strong>{analysis && !metricsUnavailable ? formatMetric(analysis.metrics.potential_fill_m3) : '—'}{analysis && !metricsUnavailable && <small>m³</small>}</strong><em>Reported separately</em></article>
            </div>
            <div className="terrain-panel-quality"><Layers3 size={15} /><p>{analysis?.quality_note ?? 'Process a GeoTIFF DEM or aligned before/after pair to populate terrain metrics.'}</p></div>
          </section>

          <section className="terrain-panel-section terrain-panel-export">
            <div className="terrain-panel-section-title"><span>05</span><b>Outputs</b></div>
            <div className="terrain-panel-export-actions">
              <Button variant="outline" disabled={!analysis} onClick={exportMesh}><Download size={14} /> Export GLB</Button>
              <Button variant="outline" disabled={!analysis} onClick={exportAnalysis}><Download size={14} /> Export JSON</Button>
              {isDemo && <Button variant="ghost" onClick={restoreDemo}><RotateCcw size={14} /> Restore demo</Button>}
            </div>
          </section>
        </aside>
      </div>

      <section className="terrain-results-dock" aria-label="Terrain analysis summary">
        {analysis ? <div className="terrain-quality-strip"><span className="quality-strip-dot" />{isDemo ? 'Illustrative synthetic terrain only.' : 'Preliminary estimate — verify vertical units, datum, and survey co-registration.'} {analysis.grid.width} × {analysis.grid.height} · {analysis.crs}</div>
          : <div className="terrain-empty-summary">Analysis summary appears after a valid DEM is processed.</div>}
        <div className={`terrain-message ${messageKind}`} role="status">{busy && <span className="spinner" />}{message}</div>
      </section>

      <Dialog.Root open={taskDialogOpen} onOpenChange={setTaskDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="ui-dialog-overlay" />
          <Dialog.Content className="ui-dialog-content terrain-task-dialog">
            <div className="ui-dialog-header">
              <div><Dialog.Title className="ui-dialog-title">Prepare terrain analysis</Dialog.Title>
                <Dialog.Description className="ui-dialog-description">Files are processed for this preview; originals are not persisted by the current workflow.</Dialog.Description></div>
              <Dialog.Close className="ui-dialog-close" aria-label="Close"><X size={17} /></Dialog.Close>
            </div>
            <Tabs.Root className="analysis-mode" value={analysisMode} onValueChange={(value) => selectAnalysisMode(value as 'pair' | 'single')}>
              <Tabs.List className="ui-tabs-list" aria-label="DEM task">
                <Tabs.Trigger className="ui-tabs-trigger" value="pair">Compare pair</Tabs.Trigger>
                <Tabs.Trigger className="ui-tabs-trigger" value="single">Build one mesh</Tabs.Trigger>
              </Tabs.List>
            </Tabs.Root>
            <div className="input-pair">
              {analysisMode === 'single' ? (
                <label className="file-picker"><span className="file-step">DEM</span><span><b>Elevation surface</b><small>{fileLabel(singleFile)}</small></span><input type="file" accept=".tif,.tiff,image/tiff" onChange={(e) => { setSingleFile(e.target.files?.[0] ?? null); markInputChanged(); }} /></label>
              ) : <>
                <label className="file-picker"><span className="file-step">01</span><span><b>Before survey DEM</b><small>{fileLabel(beforeFile)}</small></span><input type="file" accept=".tif,.tiff,image/tiff" onChange={(e) => { setBeforeFile(e.target.files?.[0] ?? null); markInputChanged(); }} /></label>
                <label className="file-picker"><span className="file-step">02</span><span><b>After survey DEM</b><small>{fileLabel(afterFile)}</small></span><input type="file" accept=".tif,.tiff,image/tiff" onChange={(e) => { setAfterFile(e.target.files?.[0] ?? null); markInputChanged(); }} /></label>
              </>}
            </div>
            {analysisMode === 'pair' && <div className="threshold-block"><div className="field-head"><span>Minimum change threshold</span><b>{threshold.toFixed(2)} m</b></div>
              <Slider aria-label="Minimum change threshold" min={0} max={1} step={0.05} value={[threshold]} onValueChange={(value) => { setThreshold(value[0]); markInputChanged(); }} />
              <small>Changes at or below this value are excluded from the preliminary estimate.</small>
            </div>}
            <details className="terrain-requirements"><summary>Input requirements &amp; limitations</summary>
              <div className="input-guidance"><ul><li>GeoTIFF DEM/DSM only; single-band elevations</li><li>Declared CRS; geographic inputs are reprojected to a local metre grid</li><li>Verify elevation units and vertical datum independently</li>{analysisMode === 'pair' && <li>Pair needs common coverage and survey co-registration</li>}<li>Up to 100 MB per file and 4 million cells</li></ul><p>LAS/LAZ point-cloud upload is not supported. Results are investigation aids, not survey-certified evidence.</p></div>
            </details>
            {analysis && <div className="terrain-dialog-quality"><b>Current result quality</b><span>{analysis.quality_note}</span></div>}
            {messageKind === 'error' && <div className="terrain-message error" role="alert">{message}</div>}
            <div className="terrain-task-footer">
              <Button variant="outline" onClick={() => setTaskDialogOpen(false)}>Cancel</Button>
              <Button className="analyze-button" disabled={busy} onClick={runAnalysis}>{busy ? 'Processing DEM…' : analysisMode === 'single' ? 'Build terrain mesh' : 'Analyze terrain change'}<span>→</span></Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
