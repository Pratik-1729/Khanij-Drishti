import { useMemo, useRef, useState } from 'react';
import { CesiumTerrainView } from './CesiumTerrainView';
import { Button } from './ui/Button';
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
    <>
    <a className="skip-link" href="#terrain-map-target">Skip to the terrain map</a>
    <main className="terrain-studio" id="terrain-main">
      <section className="terrain-main">
        <div className="terrain-heading">
          <div>
            <div className="eyebrow">GEOSPATIAL REVIEW · DEM WORKSPACE</div>
            <h1>Terrain change analysis</h1>
            <p>Compare pre- and post-survey elevation surfaces, inspect the change footprint, and review a preliminary cut/fill estimate.</p>
          </div>
          <div className="workspace-actions">
            {analysis && <span className={isDemo ? 'data-badge demo' : 'data-badge real'}>{isDemo ? 'DEMO TERRAIN' : 'UPLOADED DEM'}</span>}
            {DEMO_ENABLED && <Button variant="outline" className="secondary-action" onClick={restoreDemo}>Reset demo</Button>}
          </div>
        </div>

        <section className="viewer-card">
          <div className="viewer-toolbar">
            <div className="viewer-location">{analysis && <span className="live-dot" />}{!analysis ? 'No terrain loaded' : isDemo ? 'Synthetic test surface · 1.8 × 1.4 km' : 'Imported survey · local coordinate frame'}</div>
            {analysis && <Tabs.Root className="view-switch" value={mode} onValueChange={(value) => setMode(value as SurfaceMode)}>
              <Tabs.List className="ui-tabs-list" aria-label="Surface layer">
                {(analysisMode === 'single' && !isDemo ? ['after'] as SurfaceMode[] : ['change', 'after', 'before'] as SurfaceMode[]).map((layer) => (
                  <Tabs.Trigger className="ui-tabs-trigger" key={layer} value={layer}>{analysisMode === 'single' && !isDemo ? 'DEM surface' : modeLabels[layer]}</Tabs.Trigger>
                ))}
              </Tabs.List>
            </Tabs.Root>}
          </div>
          <div className="scene-wrap map-scene-wrap">
            <CesiumTerrainView analysis={analysis} mode={mode} exaggeration={exaggeration} opacity={opacity}
              baseLayer={baseLayer} theme={theme} showDem={showDem} isDemo={isDemo}
              onBasemapChange={setBaseLayer} onShowDemChange={setShowDem} onOpacityChange={setOpacity}
              onMapError={setMapError} />
            {!analysis && <div className="terrain-empty-state empty-overlay">
              <strong>Upload a DEM/DSM to build a 3D mesh</strong>
              <span>The Cesium basemap stays available while you choose one elevation surface or a before/after pair.</span>
            </div>}
            {mapError && <div className="map-warning" role="status">{mapError}</div>}
          </div>
          <div className="viewer-footer">
            {analysis && <>
              {analysisMode === 'single' && !isDemo ? <div className="surface-legend-label">Elevation surface · metres</div> : <div className="color-legend"><span>Potential fill</span><i className="legend-gradient" /><span>Potential cut</span><small>Change depth · m</small></div>}
              <label className="exaggeration-control"><span>Vertical exaggeration <b>{exaggeration.toFixed(1)}×</b></span>
                <Slider aria-label="Vertical exaggeration" min={0.6} max={2.5} step={0.1} value={[exaggeration]} onValueChange={(value) => setExaggeration(value[0])} />
              </label>
              <div className="export-actions"><Button variant="outline" className="export-action" onClick={exportMesh}>Export terrain GLB</Button><Button variant="outline" className="export-action" onClick={exportAnalysis}>Export analysis JSON</Button></div>
            </>}
          </div>
        </section>

        {analysis ? <div className="terrain-metrics terrain-bottom-summary" aria-label="Terrain summary">
          <article className="metric-card"><span>Potential removed volume</span><strong>{analysisMode === 'single' && !isDemo ? '—' : analysis.metrics.potential_removed_m3.toLocaleString('en-IN', { maximumFractionDigits: 0 })}{!(analysisMode === 'single' && !isDemo) && <small>m³</small>}</strong><em>{analysisMode === 'single' && !isDemo ? 'Requires a before/after pair' : 'Threshold-adjusted raster sum'}</em></article>
          <article className="metric-card"><span>Changed footprint</span><strong>{analysisMode === 'single' && !isDemo ? '—' : <>{changedHa.toFixed(2)}<small>ha</small></>}</strong><em>{analysisMode === 'single' && !isDemo ? 'Requires a before/after pair' : 'Pixels beyond selected threshold'}</em></article>
          <article className="metric-card"><span>Maximum cut depth</span><strong>{analysisMode === 'single' && !isDemo ? '—' : <>{analysis.metrics.max_cut_m.toFixed(2)}<small>m</small></>}</strong><em>{analysisMode === 'single' && !isDemo ? 'Requires a before/after pair' : 'Before minus after surface'}</em></article>
          <article className="metric-card"><span>Potential fill / deposition</span><strong>{analysisMode === 'single' && !isDemo ? '—' : analysis.metrics.potential_fill_m3.toLocaleString('en-IN', { maximumFractionDigits: 0 })}{!(analysisMode === 'single' && !isDemo) && <small>m³</small>}</strong><em>{analysisMode === 'single' && !isDemo ? 'Requires a before/after pair' : 'Shown separately from cut'}</em></article>
        </div> : <div className="terrain-no-metrics">Analysis metrics will appear after valid DEM processing.</div>}
        <div className={`terrain-message ${messageKind}`} role="status">{busy && <span className="spinner" />}{message}</div>
      </section>

      <aside className="terrain-inspector">
        <div className="inspector-title"><div><span className="eyebrow">ANALYSIS PANEL</span><h2>Survey inputs</h2></div><span className="inspector-icon">⌁</span></div>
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
          <small>Changes at or below this value are excluded from the cut/fill estimate.</small>
        </div>}
        <Button className="analyze-button" disabled={busy} onClick={runAnalysis}>{busy ? 'Processing DEM…' : analysisMode === 'single' ? 'Build terrain mesh' : 'Analyze terrain change'}<span>→</span></Button>
        <div className="input-guidance"><b>Input requirements</b><ul><li>GeoTIFF DEM/DSM only</li><li>Declared CRS; inputs are auto-reprojected to a local metre grid</li><li>Elevation values in metres; verify vertical units and datum</li>{analysisMode === 'pair' && <li>Common coverage and true survey co-registration</li>}<li>Single-band elevations with valid NoData masks</li><li>Up to 100 MB per file and 4 million cells</li></ul><p>LAS/LAZ point-cloud upload and processing are intentionally not supported.</p></div>
        {analysis && <div className="quality-card"><div className="quality-head"><span className="quality-check">✓</span><b>Quality &amp; limitations</b></div><p>{analysis.quality_note}</p><p>Potential change is an investigation cue, not proof of extraction. Survey accuracy, vertical datum, water level, vegetation and natural sediment movement need independent review.</p></div>}
        {analysis ? <div className="source-card"><span>ACTIVE GRID</span><b>{analysis.grid.width} × {analysis.grid.height} preview</b><small>{analysis.crs}</small><small>{analysis.metrics.valid_cells.toLocaleString('en-IN')} valid elevation cells</small></div>
          : <div className="source-card"><span>ACTIVE GRID</span><b>No mesh loaded</b><small>Select a DEM/DSM GeoTIFF to begin.</small></div>}
      </aside>
    </main>
    </>
  );
}
