import { useMemo, useRef, useState } from 'react';
import { FileUp, Layers3, Mountain, RotateCcw, X } from 'lucide-react';
import { CesiumTerrainView } from './CesiumTerrainView';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Slider } from './ui/Slider';
import { Tabs } from './ui/Tabs';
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
const modeLabels: Record<SurfaceMode, string> = { change: 'Change heatmap', after: 'After DEM', before: 'Before DEM' };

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
  const [baseLayer, setBaseLayer] = useState<'satellite' | 'theme'>('theme');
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
      setAnalysis(result as TerrainAnalysis);
      setIsDemo(false);
      setMode(analysisMode === 'single' ? 'after' : 'change');
      setMessage(analysisMode === 'single'
        ? 'Terrain mesh ready. This single DEM preview does not estimate change or volume.'
        : 'Terrain comparison complete. Review the difference layer and quality notes before sharing.');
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
    const blob = new Blob([JSON.stringify(analysis, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'khanijdrishti-dem-analysis.json';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="terrain-studio" id="terrain-main" aria-label="Terrain evidence workspace">
      <header className="terrain-heading terrain-heading-compact">
        <div className="terrain-heading-title">
          <div className="eyebrow">GEOSPATIAL REVIEW · DEM WORKSPACE</div>
          <h1>Terrain evidence</h1>
          <p>{analysis ? 'Compare surfaces and inspect a preliminary change estimate.' : 'Open an analysis task to add one DEM or compare a before/after pair.'}</p>
        </div>
        <div className="terrain-heading-actions">
          {analysis && <span className={isDemo ? 'data-badge demo' : 'data-badge real'}>{isDemo ? 'DEMO TERRAIN' : 'UPLOADED DEM'}</span>}
          {DEMO_ENABLED && <Button variant="ghost" className="toolbar-quiet-button" onClick={restoreDemo}><RotateCcw size={15} />Reset demo</Button>}
        </div>
      </header>

      <div className="terrain-analysis-toolbar" role="toolbar" aria-label="Terrain analysis toolbar">
        <div className="terrain-task-actions">
          <Button variant="primary" onClick={() => openTaskDialog('pair')}><Layers3 size={16} />Compare pair</Button>
          <Button variant="outline" onClick={() => openTaskDialog('single')}><Mountain size={16} />Build one mesh</Button>
        </div>
        <span className="toolbar-divider" aria-hidden="true" />
        {analysis && <Tabs.Root className="view-switch" value={mode} onValueChange={(value) => setMode(value as SurfaceMode)}>
          <Tabs.List className="ui-tabs-list" aria-label="Surface layer">
            {(analysisMode === 'single' && !isDemo ? ['after'] as SurfaceMode[] : ['change', 'after', 'before'] as SurfaceMode[]).map((layer) => (
              <Tabs.Trigger className="ui-tabs-trigger" key={layer} value={layer}>
                {analysisMode === 'single' && !isDemo ? 'DEM surface' : modeLabels[layer]}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </Tabs.Root>}
        {analysis && <label className="toolbar-exaggeration"><span>Vertical scale <b>{exaggeration.toFixed(1)}×</b></span>
          <Slider aria-label="Vertical exaggeration" min={0.6} max={2.5} step={0.1} value={[exaggeration]} onValueChange={(value) => setExaggeration(value[0])} />
        </label>}
        <span className="toolbar-spacer" />
        <div className="terrain-export-toolbar">
          <Button variant="outline" disabled={!analysis} onClick={exportMesh} title="Export terrain mesh">Export GLB</Button>
          <Button variant="outline" disabled={!analysis} onClick={exportAnalysis} title="Export analysis data">Export data</Button>
        </div>
      </div>

      <section className="viewer-card terrain-viewer-card" aria-label="3D terrain comparison">
        <div className="scene-wrap map-scene-wrap">
          <CesiumTerrainView analysis={analysis} mode={mode} exaggeration={exaggeration} opacity={opacity}
            baseLayer={baseLayer} theme={theme} showDem={showDem} isDemo={isDemo}
            onBasemapChange={setBaseLayer} onShowDemChange={setShowDem} onOpacityChange={setOpacity}
            onMapError={setMapError} />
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

      <section className="terrain-results-dock" aria-label="Terrain analysis summary">
        {analysis ? <>
          <div className="terrain-metrics terrain-bottom-summary">
            <article className="metric-card"><span>Potential removed volume</span><strong>{analysisMode === 'single' && !isDemo ? '—' : analysis.metrics.potential_removed_m3.toLocaleString('en-IN', { maximumFractionDigits: 0 })}{!(analysisMode === 'single' && !isDemo) && <small>m³</small>}</strong><em>{analysisMode === 'single' && !isDemo ? 'Requires a before/after pair' : 'Preliminary raster sum'}</em></article>
            <article className="metric-card"><span>Changed footprint</span><strong>{analysisMode === 'single' && !isDemo ? '—' : <>{changedHa.toFixed(2)}<small>ha</small></>}</strong><em>{analysisMode === 'single' && !isDemo ? 'Requires a before/after pair' : 'Pixels above selected threshold'}</em></article>
            <article className="metric-card"><span>Maximum cut depth</span><strong>{analysisMode === 'single' && !isDemo ? '—' : <>{analysis.metrics.max_cut_m.toFixed(2)}<small>m</small></>}</strong><em>{analysisMode === 'single' && !isDemo ? 'Requires a before/after pair' : 'Before minus after surface'}</em></article>
            <article className="metric-card"><span>Potential fill / deposition</span><strong>{analysisMode === 'single' && !isDemo ? '—' : analysis.metrics.potential_fill_m3.toLocaleString('en-IN', { maximumFractionDigits: 0 })}{!(analysisMode === 'single' && !isDemo) && <small>m³</small>}</strong><em>{analysisMode === 'single' && !isDemo ? 'Requires a before/after pair' : 'Reported separately from cut'}</em></article>
          </div>
          <div className="terrain-quality-strip"><span className="quality-strip-dot" />{isDemo ? 'Illustrative synthetic terrain only.' : 'Preliminary estimate — verify vertical units, datum, and survey co-registration.'} {analysis.grid.width} × {analysis.grid.height} · {analysis.crs}</div>
        </> : <div className="terrain-empty-summary">Analysis summary appears after a valid DEM is processed.</div>}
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
