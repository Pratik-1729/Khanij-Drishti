import { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Download, FileUp, Layers3, LoaderCircle, Mountain, RotateCcw, Trash2, X } from 'lucide-react';
import { CesiumTerrainView, type TerrainOutline } from './CesiumTerrainView';
import { LeaseVolumePanel } from './LeaseVolumePanel';
import type { LeaseVolume } from '../api';
import { useI18n } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Slider } from './ui/Slider';
import { Tabs } from './ui/Tabs';
import { Switch } from './ui/Switch';
import { downloadTerrainGlb } from './terrainExport';
import type { SurfaceMode, TerrainAnalysis, TerrainRegion } from './terrainTypes';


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

const TERRAIN_DB = 'khanijdrishti-terrain-cache';
const TERRAIN_STORE = 'snapshots';
const TERRAIN_SNAPSHOT_KEY = 'latest';
type PersistedSourceAsset = NonNullable<TerrainAnalysis['source_assets']>[number];
type WorkerHealthView = {
  status: 'online' | 'offline' | 'unknown';
  online_workers: number;
  live_processes: number;
  active_jobs: number;
  last_seen_at?: string | null;
};
type WorkerJobView = {
  jobId: string;
  jobType?: string;
  sourceAssets?: PersistedSourceAsset[];
  jobToken: string;
  status: string;
  progress: number;
  attemptCount: number;
  maxAttempts: number;
  resultMessage?: string;
  errorMessage?: string;
  cancelRequested?: boolean;
};
type TerrainSnapshot = {
  analysis: TerrainAnalysis;
  sources?: PersistedSourceAsset[];
  mode: SurfaceMode;
  analysisMode: 'pair' | 'single';
  exaggeration: number;
  baseLayer: 'satellite' | 'theme';
  showDem: boolean;
  opacity: number;
  threshold: number;
};

let terrainDbPromise: Promise<IDBDatabase> | null = null;
function openTerrainDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('Browser storage is unavailable.'));
  if (!terrainDbPromise) {
    terrainDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(TERRAIN_DB, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(TERRAIN_STORE)) request.result.createObjectStore(TERRAIN_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Could not open browser storage.'));
      request.onblocked = () => reject(new Error('Browser storage upgrade is blocked.'));
    }).catch((error) => {
      terrainDbPromise = null;
      throw error;
    });
  }
  return terrainDbPromise!;
}

async function readTerrainSnapshot(): Promise<TerrainSnapshot | null> {
  const db = await openTerrainDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(TERRAIN_STORE, 'readonly').objectStore(TERRAIN_STORE).get(TERRAIN_SNAPSHOT_KEY);
    request.onsuccess = () => resolve((request.result as TerrainSnapshot | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error('Could not restore the saved terrain preview.'));
  });
}

async function writeTerrainSnapshot(snapshot: TerrainSnapshot): Promise<void> {
  const db = await openTerrainDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(TERRAIN_STORE, 'readwrite');
    transaction.objectStore(TERRAIN_STORE).put(snapshot, TERRAIN_SNAPSHOT_KEY);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not save the terrain preview.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Saving the terrain preview was cancelled.'));
  });
}

async function clearTerrainSnapshot(): Promise<void> {
  const db = await openTerrainDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(TERRAIN_STORE, 'readwrite');
    transaction.objectStore(TERRAIN_STORE).delete(TERRAIN_SNAPSHOT_KEY);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not clear the saved terrain preview.'));
  });
}

export function TerrainWorkbench({ theme, leaseId, officer, onLease, onOpen }: {
  theme: 'light' | 'dark'; leaseId: string | null; officer: string;
  onLease: (id: string) => void; onOpen: (view: 'cases') => void;
}) {
  const { t } = useI18n();
  // Opened for a lease (flow F2/F3), the stored-DEM volume replaces the illustrative demo terrain.
  const leaseMode = useRef(!!leaseId);
  const [leaseVolume, setLeaseVolume] = useState<LeaseVolume | null>(null);
  const [outlines, setOutlines] = useState<TerrainOutline[]>([]);
  const [analysis, setAnalysis] = useState<TerrainAnalysis | null>(DEMO_ENABLED && !leaseId ? DEMO : null);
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
  const [inputsDirty, setInputsDirty] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState<number | null>(null);
  const [analysisStage, setAnalysisStage] = useState('');
  const [minRegionAreaHa, setMinRegionAreaHa] = useState(0.1);
  const [minRegionExcessDepth, setMinRegionExcessDepth] = useState(0.1);
  const [regionFocus, setRegionFocus] = useState<{ longitude: number; latitude: number; height: number; key: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [deletingAssets, setDeletingAssets] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [workerJob, setWorkerJob] = useState<WorkerJobView | null>(null);
  const [workerHealth, setWorkerHealth] = useState<WorkerHealthView>({
    status: 'unknown', online_workers: 0, live_processes: 0, active_jobs: 0,
  });
  const [workerBusy, setWorkerBusy] = useState(false);
  const [workerError, setWorkerError] = useState('');
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [message, setMessage] = useState(DEMO_ENABLED
    ? 'Showing illustrative DEM change. Upload an aligned DEM pair to analyze your own survey.'
    : 'Demo terrain is disabled. Choose a GeoTIFF to build a terrain mesh.');
  const [messageKind, setMessageKind] = useState<'info' | 'error'>('info');
  const [isDemo, setIsDemo] = useState(DEMO_ENABLED && !leaseId);
  const requestVersion = useRef(0);
  const requestController = useRef<AbortController | null>(null);

  useEffect(() => () => requestController.current?.abort(), []);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch('/api/worker/status');
        if (!response.ok) throw new Error('Worker status unavailable');
        const status = await response.json() as WorkerHealthView;
        if (active) setWorkerHealth(status);
      } catch {
        if (active) setWorkerHealth((current) => ({ ...current, status: 'unknown' }));
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    let active = true;
    readTerrainSnapshot().then(async (saved) => {
      if (!active || !saved || leaseMode.current) return;
      setAnalysis({ ...saved.analysis, source_assets: saved.sources });
      setInputsDirty(false);
      setMode(saved.mode);
      setAnalysisMode(saved.analysisMode);
      setExaggeration(saved.exaggeration);
      setBaseLayer(saved.baseLayer);
      setShowDem(saved.showDem);
      setOpacity(saved.opacity);
      setThreshold(saved.threshold);
      setIsDemo(false);
      setMessage('Restored your last processed terrain preview. Reconnecting to private source GeoTIFFs…');
      setMessageKind('info');
      if (!saved.sources?.length) {
        setMessage('Restored the last processed terrain preview from this browser.');
        return;
      }
      try {
        const restoredFiles = await Promise.all(saved.sources.map(async (source) => {
          const response = await fetch(`/api/assets/${encodeURIComponent(source.asset_id)}/content`, {
            headers: { 'X-Asset-Token': source.access_token },
          });
          if (!response.ok) throw new Error(`Source restore failed (HTTP ${response.status}).`);
          const blob = await response.blob();
          return { source, file: new File([blob], source.filename, { type: blob.type || 'image/tiff' }) };
        }));
        if (!active) return;
        if (saved.analysisMode === 'single') {
          setSingleFile(restoredFiles[0]?.file ?? null);
        } else {
          setBeforeFile(restoredFiles.find(({ source }) => source.role === 'before')?.file ?? null);
          setAfterFile(restoredFiles.find(({ source }) => source.role === 'after')?.file ?? null);
        }
        setMessage('Restored the terrain preview and its source GeoTIFF file(s) from private storage.');
      } catch {
        if (active) setMessage('Restored the terrain preview, but source files could not be fetched. Check API/MinIO availability or reselect the GeoTIFFs.');
      }
    }).catch(() => {
      // Keep the normal demo/empty state if browser storage is unavailable.
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!analysis || isDemo || inputsDirty) return;
    const cachedAnalysis: TerrainAnalysis = { ...analysis, job_access_token: undefined, source_assets: undefined };
    // Keep the returned per-asset capabilities locally so the private originals can be fetched after reload.
    const sources = analysis.source_assets?.map((source) => ({ ...source }));
    const timer = window.setTimeout(() => {
      void writeTerrainSnapshot({ analysis: cachedAnalysis, sources, mode, analysisMode, exaggeration, baseLayer,
        showDem, opacity, threshold }).catch(() => {
        setMessage('Analysis is available, but this browser could not save it for restoration after reload.');
        setMessageKind('error');
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [analysis, mode, analysisMode, exaggeration, baseLayer, showDem, opacity, threshold, isDemo, inputsDirty]);

  const changedHa = useMemo(() => (analysis?.metrics.changed_area_m2 ?? 0) / 10000,
    [analysis?.metrics.changed_area_m2]);
  const candidateRegions = useMemo(() => analysis && analysisMode === 'pair' && analysis.regions
    ? [...analysis.regions.cut, ...analysis.regions.fill].sort((a, b) => b.volume_m3 - a.volume_m3) : [],
    [analysis, analysisMode]);
  const matchingRegions = useMemo(() => candidateRegions
    .filter((region) => region.area_m2 >= minRegionAreaHa * 10000 && region.max_excess_depth >= minRegionExcessDepth),
    [candidateRegions, minRegionAreaHa, minRegionExcessDepth]);
  const filteredRegions = matchingRegions.slice(0, 8);
  const focusRegion = (region: TerrainRegion) => {
    setMode('change');
    setShowDem(true);
    setRegionFocus({ ...region.center, height: Math.max(1000, Math.sqrt(region.area_m2) * 8), key: Date.now() });
  };
  const metricsUnavailable = analysisMode === 'single' && !isDemo;
  const formatMetric = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 0 });
  const fileLabel = (file: File | null) => file?.name ?? 'Choose GeoTIFF…';
  const selectTerrainFile = (file: File | undefined, update: (value: File) => void) => {
    if (!file) return;
    if (file.size > 100 * 1024 * 1024) {
      setMessage(`${file.name} is larger than the 100 MB per-file limit. Choose a smaller GeoTIFF.`);
      setMessageKind('error');
      return;
    }
    update(file);
    markInputChanged();
  };
  const selectedFileCount = analysisMode === 'single'
    ? Number(!!singleFile) : Number(!!beforeFile) + Number(!!afterFile);
  const requiredFileCount = analysisMode === 'single' ? 1 : 2;
  const allRequiredFilesSelected = selectedFileCount === requiredFileCount;
  const markInputChanged = () => {
    requestVersion.current += 1;
    requestController.current?.abort();
    requestController.current = null;
    setBusy(false);
    setAnalysisProgress(null);
    setAnalysisStage('');
    setInputsDirty(true);
    setMessage('Input changed. The current preview stays visible until a new analysis completes.');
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
    const controller = new AbortController();
    requestController.current?.abort();
    requestController.current = controller;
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
    setAnalysisProgress(null);
    setAnalysisStage('Uploading source GeoTIFFs and preparing terrain…');
    setMessage(analysisMode === 'single' ? 'Uploading the DEM and queueing terrain mesh generation…' : 'Uploading both DEMs and queueing terrain comparison…');
    setMessageKind('info');
    try {
      const response = await fetch(endpoint, { method: 'POST', body: form, signal: controller.signal });
      const result = await response.json() as TerrainAnalysis & {
        detail?: string; status?: string; message?: string;
      };
      if (request !== requestVersion.current) return;
      if (!response.ok) throw new Error(explainUploadError(response.status, result.detail));
      let processed = result as TerrainAnalysis;
      if (result.status === 'queued' && result.job_id && result.job_access_token) {
        const jobId = result.job_id;
        const jobToken = result.job_access_token;
        const jobType = analysisMode === 'single' ? 'terrain.mesh' : 'terrain.compare';
        setWorkerJob({ jobId, jobToken, jobType, sourceAssets: result.source_assets,
          status: 'queued', progress: 5, attemptCount: 0, maxAttempts: 3 });
        setAnalysisProgress(5);
        setAnalysisStage('Source files stored · waiting for the terrain worker');
        setMessage('Source GeoTIFFs stored. Waiting for the terrain worker…');
        let latestStatus = 'queued';
        let latestProgress = 5;
        while (request === requestVersion.current && !['complete', 'failed', 'rejected', 'cancelled'].includes(latestStatus)) {
          await new Promise((resolve) => window.setTimeout(resolve, 1000));
          if (request !== requestVersion.current) return;
          const statusResponse = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
            headers: { 'X-Job-Token': jobToken }, signal: controller.signal,
          });
          const status = await statusResponse.json() as {
            status?: string; progress?: number; attempt_count?: number; max_attempts?: number;
            cancel_requested?: boolean; error_message?: string | null;
            result_summary?: { message?: string }; detail?: string;
          };
          if (!statusResponse.ok) throw new Error(status.detail || `Could not read terrain job status (HTTP ${statusResponse.status}).`);
          latestStatus = status.status ?? latestStatus;
          latestProgress = status.progress ?? latestProgress;
          setAnalysisProgress(latestProgress);
          setAnalysisStage(`Terrain worker ${latestStatus.replaceAll('_', ' ')}`);
          setWorkerJob((current) => current?.jobId === jobId ? { ...current, status: latestStatus,
            progress: latestProgress, attemptCount: status.attempt_count ?? current.attemptCount,
            maxAttempts: status.max_attempts ?? current.maxAttempts,
            resultMessage: status.result_summary?.message ?? current.resultMessage,
            errorMessage: status.error_message ?? undefined,
            cancelRequested: status.cancel_requested ?? current.cancelRequested } : current);
          if (latestStatus === 'failed' || latestStatus === 'rejected' || latestStatus === 'cancelled') {
            throw new Error(status.error_message || (latestStatus === 'cancelled'
              ? 'Terrain processing was cancelled.' : `Terrain processing ${latestStatus}.`));
          }
          if (latestStatus === 'complete') break;
          setMessage(`Terrain worker ${latestStatus} · ${latestProgress}% · keep this panel open to watch progress.`);
        }
        if (latestStatus === 'cancelled') throw new Error('Terrain job was cancelled.');
        if (latestStatus !== 'complete') throw new Error(`Terrain job ${jobId} is still running. Reopen the task later to check its status.`);
        const resultResponse = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/result`, {
          headers: { 'X-Job-Token': jobToken }, signal: controller.signal,
        });
        const terrainResult = await resultResponse.json() as TerrainAnalysis & { detail?: string };
        if (!resultResponse.ok) throw new Error(terrainResult.detail || `Could not load terrain result (HTTP ${resultResponse.status}).`);
        processed = { ...terrainResult, job_id: jobId, job_access_token: jobToken, source_assets: result.source_assets };
      }
      const restoredMode: SurfaceMode = analysisMode === 'single' ? 'after' : 'change';
      setAnalysis(processed);
      setIsDemo(false);
      setInputsDirty(false);
      setMode(restoredMode);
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
      if (request === requestVersion.current) {
        requestController.current = null;
        setBusy(false);
        setAnalysisProgress(null);
        setAnalysisStage('');
      }
    }
  };

  const selectAnalysisMode = (next: 'pair' | 'single') => {
    requestVersion.current += 1;
    requestController.current?.abort();
    requestController.current = null;
    setBusy(false);
    setAnalysisProgress(null);
    setAnalysisStage('');
    setInputsDirty(true);
    setAnalysisMode(next);
    setMode(next === 'pair' ? 'change' : 'after');
    setMessage('Task changed. The current preview remains visible until the selected task finishes.');
    setMessageKind('info');
  };

  const openTaskDialog = (next: 'pair' | 'single') => {
    if (next !== analysisMode) selectAnalysisMode(next);
    setTaskDialogOpen(true);
  };

  const restoreDemo = () => {
    requestVersion.current += 1;
    setInputsDirty(false);
    setAnalysisProgress(null);
    setAnalysisStage('');
    requestController.current?.abort();
    requestController.current = null;
    void clearTerrainSnapshot().catch(() => undefined);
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

  const runQueueDemo = async (simulateRetry = false, simulatePermanentFailure = false, simulateSlow = false) => {
    if (workerBusy) return;
    setWorkerBusy(true);
    setWorkerError('');
    setWorkerJob(null);
    try {
      const queuedResponse = await fetch('/api/jobs/demo', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ simulate_retry: simulateRetry, simulate_permanent_failure: simulatePermanentFailure,
          simulate_slow: simulateSlow }),
      });
      const queued = await queuedResponse.json() as { job_id?: string; job_access_token?: string; detail?: string };
      if (!queuedResponse.ok || !queued.job_id || !queued.job_access_token) {
        throw new Error(queued.detail || `Could not queue job (HTTP ${queuedResponse.status}).`);
      }
      const jobId = queued.job_id, jobToken = queued.job_access_token;
      setWorkerJob({ jobId, jobToken, jobType: 'demo.noop', status: 'queued', progress: 0, attemptCount: 0, maxAttempts: 3 });
      let terminal = false;
      for (let poll = 0; poll < 60; poll += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 700));
        const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
          headers: { 'X-Job-Token': jobToken },
        });
        const status = await response.json() as {
          status?: string; progress?: number; attempt_count?: number; max_attempts?: number;
          cancel_requested?: boolean; result_summary?: { message?: string };
          error_message?: string | null; detail?: string;
        };
        if (!response.ok) throw new Error(status.detail || `Could not read job status (HTTP ${response.status}).`);
        const next: WorkerJobView = {
          jobId, jobToken, jobType: 'demo.noop', status: status.status ?? 'unknown', progress: status.progress ?? 0,
          attemptCount: status.attempt_count ?? 0, maxAttempts: status.max_attempts ?? 3,
          resultMessage: status.result_summary?.message, errorMessage: status.error_message ?? undefined,
          cancelRequested: status.cancel_requested ?? false,
        };
        setWorkerJob(next);
        if (['complete', 'failed', 'rejected', 'cancelled'].includes(next.status)) { terminal = true; break; }
      }
      if (!terminal) setWorkerError('Job is still queued or running. Refresh its status below, or check that the worker container is healthy.');
    } catch (error) {
      setWorkerError(error instanceof Error ? error.message : 'Background job could not be started.');
    } finally {
      setWorkerBusy(false);
    }
  };

  const cancelActiveWorkerJob = async () => {
    const active = workerJob;
    if (!active || ['complete', 'failed', 'rejected', 'cancelled'].includes(active.status) || active.cancelRequested) return;
    setWorkerError('');
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(active.jobId)}/cancel`, {
        method: 'POST', headers: { 'X-Job-Token': active.jobToken },
      });
      const result = await response.json() as { status?: string; message?: string; detail?: string };
      if (!response.ok) throw new Error(result.detail || `Could not cancel job (HTTP ${response.status}).`);
      setWorkerJob((current) => current?.jobId === active.jobId ? {
        ...current, status: result.status === 'cancelled' ? 'cancelled' : current.status,
        progress: result.status === 'cancelled' ? 100 : current.progress,
        cancelRequested: true,
        resultMessage: result.message,
      } : current);
    } catch (error) {
      setWorkerError(error instanceof Error ? error.message : 'Could not cancel the background job.');
    }
  };

  const retryFailedWorkerJob = async () => {
    const failed = workerJob;
    if (!failed || failed.status !== 'failed' || workerBusy) return;
    setWorkerBusy(true);
    setWorkerError('');
    try {
      const retryResponse = await fetch(`/api/jobs/${encodeURIComponent(failed.jobId)}/retry`, {
        method: 'POST', headers: { 'X-Job-Token': failed.jobToken },
      });
      const retryBody = await retryResponse.json() as { detail?: string };
      if (!retryResponse.ok) throw new Error(retryBody.detail || `Could not retry job (HTTP ${retryResponse.status}).`);
      setWorkerJob({ ...failed, status: 'queued', progress: 5, attemptCount: 0, errorMessage: undefined });
      let statusName = 'queued';
      for (let poll = 0; poll < 600; poll += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 700));
        const response = await fetch(`/api/jobs/${encodeURIComponent(failed.jobId)}`, {
          headers: { 'X-Job-Token': failed.jobToken },
        });
        const status = await response.json() as {
          status?: string; progress?: number; attempt_count?: number; max_attempts?: number;
          cancel_requested?: boolean; result_summary?: { message?: string };
          error_message?: string | null; detail?: string;
        };
        if (!response.ok) throw new Error(status.detail || `Could not read job status (HTTP ${response.status}).`);
        statusName = status.status ?? statusName;
        setWorkerJob({ ...failed, status: statusName, progress: status.progress ?? 0,
          attemptCount: status.attempt_count ?? 0, maxAttempts: status.max_attempts ?? 3,
          resultMessage: status.result_summary?.message, errorMessage: status.error_message ?? undefined,
          cancelRequested: status.cancel_requested ?? false });
        if (['complete', 'failed', 'rejected', 'cancelled'].includes(statusName)) break;
      }
      if (statusName === 'complete' && (failed.jobType === 'terrain.mesh' || failed.jobType === 'terrain.compare')) {
        const resultResponse = await fetch(`/api/jobs/${encodeURIComponent(failed.jobId)}/result`, {
          headers: { 'X-Job-Token': failed.jobToken },
        });
        const result = await resultResponse.json() as TerrainAnalysis & { detail?: string };
        if (!resultResponse.ok) throw new Error(result.detail || `Could not load terrain result (HTTP ${resultResponse.status}).`);
        setAnalysis({ ...result, job_id: failed.jobId, job_access_token: failed.jobToken,
          source_assets: failed.sourceAssets });
        setIsDemo(false);
        setMode(failed.jobType === 'terrain.mesh' ? 'after' : 'change');
        setMessage('Retried terrain job completed. Review the result and its quality notes.');
        setMessageKind('info');
      }
      if (!['complete', 'failed', 'rejected', 'cancelled'].includes(statusName)) {
        setWorkerError('Job is still running. Refresh its status later or check worker health.');
      }
    } catch (error) {
      setWorkerError(error instanceof Error ? error.message : 'Could not retry the background job.');
    } finally {
      setWorkerBusy(false);
    }
  };

  const refreshQueueStatus = async () => {
    if (!workerJob || workerBusy) return;
    setWorkerBusy(true);
    setWorkerError('');
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(workerJob.jobId)}`, {
        headers: { 'X-Job-Token': workerJob.jobToken },
      });
      const status = await response.json() as {
        status?: string; progress?: number; attempt_count?: number; max_attempts?: number;
        cancel_requested?: boolean; result_summary?: { message?: string };
        error_message?: string | null; detail?: string;
      };
      if (!response.ok) throw new Error(status.detail || `Could not read job status (HTTP ${response.status}).`);
      setWorkerJob({ ...workerJob, status: status.status ?? workerJob.status, progress: status.progress ?? workerJob.progress,
        attemptCount: status.attempt_count ?? workerJob.attemptCount, maxAttempts: status.max_attempts ?? workerJob.maxAttempts,
        resultMessage: status.result_summary?.message, errorMessage: status.error_message ?? undefined,
        cancelRequested: status.cancel_requested ?? workerJob.cancelRequested });
    } catch (error) {
      setWorkerError(error instanceof Error ? error.message : 'Could not refresh the job status.');
    } finally {
      setWorkerBusy(false);
    }
  };

  const deleteUploadedSources = async () => {
    const sources = analysis?.source_assets ?? [];
    if (!sources.length) return;
    requestVersion.current += 1;
    requestController.current?.abort();
    requestController.current = null;
    setBusy(false);
    setAnalysisProgress(null);
    setAnalysisStage('');
    setDeletingAssets(true);
    try {
      for (const source of sources) {
        const response = await fetch(`/api/assets/${encodeURIComponent(source.asset_id)}`, {
          method: 'DELETE', headers: { 'X-Asset-Token': source.access_token },
        });
        if (!response.ok) throw new Error(`Could not delete ${source.filename} (HTTP ${response.status}).`);
      }
      requestVersion.current += 1;
      let cacheCleared = true;
      try { await clearTerrainSnapshot(); } catch { cacheCleared = false; }
      setSingleFile(null);
      setBeforeFile(null);
      setAfterFile(null);
      setInputsDirty(false);
      setAnalysis(DEMO_ENABLED ? DEMO : null);
      setIsDemo(DEMO_ENABLED);
      setAnalysisMode('pair');
      setMode('change');
      setTaskDialogOpen(false);
      setDeleteDialogOpen(false);
      setMessage(cacheCleared
        ? `Deleted ${sources.length} source GeoTIFF${sources.length === 1 ? '' : 's'} from private storage and cleared the uploaded preview.`
        : 'Source GeoTIFFs were deleted from private storage, but the browser could not clear its local preview cache.');
      setMessageKind(cacheCleared ? 'info' : 'error');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not delete the stored GeoTIFFs. Try again.');
      setMessageKind('error');
    } finally {
      setDeletingAssets(false);
    }
  };

  const onLeaseVolume = (v: LeaseVolume | null) => {
    setLeaseVolume(v);
    if (!v) return;
    leaseMode.current = true;
    requestController.current?.abort();
    setAnalysis(v.terrain);
    setIsDemo(false);
    setAnalysisMode('pair');
    setInputsDirty(false);
    setMode('change');
    setMessage(`Volume for ${v.lease_id} from stored ${v.before.label} and ${v.after.label} elevation models.`);
    setMessageKind('info');
  };

  return (
    <main className="terrain-studio" id="terrain-main" aria-label="Terrain evidence workspace">
      <div className="terrain-workspace">
        <section className="viewer-card terrain-viewer-card" aria-label="3D terrain comparison">
          <div className="scene-wrap map-scene-wrap">
            <CesiumTerrainView outlines={outlines} analysis={analysis} mode={mode} exaggeration={exaggeration} opacity={opacity}
              baseLayer={baseLayer} theme={theme} showDem={showDem} isDemo={isDemo} hasPair={analysisMode === 'pair'}
              focusCoordinate={regionFocus} candidateRegions={candidateRegions} filteredRegions={filteredRegions}
              matchingRegionCount={matchingRegions.length} minRegionAreaHa={minRegionAreaHa} minRegionExcessDepth={minRegionExcessDepth}
              onMinRegionAreaChange={setMinRegionAreaHa} onMinRegionDepthChange={(value) => setMinRegionExcessDepth(Math.max(0, value))}
              onFocusRegion={focusRegion} onModeChange={setMode}
              onBasemapChange={setBaseLayer} onMapError={setMapError} />
            {!analysis && <div className="terrain-empty-state empty-overlay">
              <span className="empty-state-icon"><FileUp size={20} /></span>
              <strong>No terrain loaded</strong>
              <span>Choose a single surface to build a mesh, or compare two surveys to review potential change.</span>
              <div className="empty-state-actions">
                <Button variant="primary" onClick={() => openTaskDialog('pair')}>Compare two DEMs</Button>
                <Button variant="outline" onClick={() => openTaskDialog('single')}>Single DEM mesh</Button>
              </div>
            </div>}
            {mapError && <div className="map-warning" role="status">{mapError}</div>}
          </div>
        </section>

        <aside className="terrain-analysis-panel" aria-label="Detailed terrain analysis tools">
          <header className="terrain-analysis-panel-header">
            <div className="terrain-panel-title-icon"><Mountain size={18} /></div>
            <div className="terrain-panel-title-copy">
              <span className="terrain-panel-eyebrow">{t('workflow_volume')}</span>
              <h2>{leaseId ?? t('nav_measure_volume')}</h2>
              <p>{analysis ? `${analysis.grid.width} × ${analysis.grid.height} · ${analysis.crs}` : t('mv_subtitle')}</p>
            </div>
            <span className={`terrain-panel-status ${analysis ? 'ready' : 'empty'}`}>{analysis ? isDemo ? 'DEMO' : leaseVolume ? 'LEASE' : 'READY' : 'EMPTY'}</span>
          </header>

          <LeaseVolumePanel leaseId={leaseId} officer={officer} theme={theme} onLease={onLease}
            onResult={onLeaseVolume} onOutlines={setOutlines} onOpen={onOpen} />

          <section className="terrain-panel-section terrain-panel-adjustments">
            <div className="terrain-panel-section-title"><span>{leaseVolume ? '03' : '02'}</span><b>Display adjustments</b></div>
            <label className="terrain-panel-slider"><span>Vertical exaggeration <b>{exaggeration.toFixed(1)}×</b></span>
              <Slider aria-label="Vertical exaggeration" min={0.5} max={3} step={0.1} value={[exaggeration]} disabled={!analysis}
                onValueChange={(value) => setExaggeration(value[0])} />
            </label>
            <p className="terrain-panel-hint">The DEM mesh and underlying globe terrain use the same exaggeration. Basemap imagery stays a separate draped layer.</p>
            <div className="terrain-panel-switch-row"><span><b>Elevation mesh</b><small>Show or hide the processed surface</small></span>
              <Switch checked={showDem} onCheckedChange={setShowDem} disabled={!analysis} aria-label="Elevation mesh overlay" />
            </div>
            {analysis && showDem && <label className="terrain-panel-slider"><span>Mesh opacity <b>{Math.round(opacity * 100)}%</b></span>
              <Slider aria-label="Mesh opacity" min={0.25} max={1} step={0.05} value={[opacity]} onValueChange={(value) => setOpacity(value[0])} />
            </label>}
          </section>
          <details className="terrain-advanced" open={!leaseId || undefined}>
            <summary>{t('mv_advanced')}</summary>
          {isDemo && <div className="terrain-demo-upload-callout">
            <div><b>Demo preview only</b><span>No uploaded GeoTIFF is loaded. Choose a workflow to add your own survey data.</span></div>
            <div className="terrain-demo-upload-actions">
              <Button variant="primary" onClick={() => openTaskDialog('single')}><FileUp size={14} /> Single DEM</Button>
              <Button variant="outline" onClick={() => openTaskDialog('pair')}><Layers3 size={14} /> Compare 2 DEMs</Button>
            </div>
          </div>}
          {!isDemo && (analysis?.source_assets?.length ?? 0) > 0 && <section className="terrain-source-manager" aria-label="Uploaded source files">
            <div className="terrain-source-manager-heading"><b>Uploaded source GeoTIFFs</b><span>PRIVATE · MINIO</span></div>
            <ul>{analysis!.source_assets!.map((source) => <li key={source.asset_id}>
              <span>{source.role === 'before' ? 'Before' : source.role === 'after' ? 'After' : 'Surface'}</span>
              <b title={source.filename}>{source.filename}</b>
            </li>)}</ul>
            <Button variant="outline" className="delete-source-button" onClick={() => setDeleteDialogOpen(true)}>
              <Trash2 size={14} /> Delete uploaded DEMs
            </Button>
          </section>}

          <section className="terrain-panel-section">
            <div className="terrain-panel-section-title"><span>01</span><b>Analysis task</b></div>
            <div className="terrain-panel-task-actions">
              <Button variant={analysisMode === 'pair' ? 'primary' : 'outline'} aria-pressed={analysisMode === 'pair'} onClick={() => openTaskDialog('pair')}>Compare two DEMs</Button>
              <Button variant={analysisMode === 'single' ? 'primary' : 'outline'} aria-pressed={analysisMode === 'single'} onClick={() => openTaskDialog('single')}>Single DEM mesh</Button>
            </div>
            <p className="terrain-panel-hint">Compare two survey dates, or build a preview from one elevation file. Surface styles and candidate regions open from their map-toolbar buttons.</p>
          </section>

          <section className="terrain-panel-section">
            <div className="terrain-panel-section-title"><span>03</span><b>Analysis results</b><BarChart3 size={15} /></div>
            <div className="terrain-panel-metrics">
              <article><span>Potential removed</span><strong>{analysis && !metricsUnavailable ? formatMetric(analysis.metrics.potential_removed_m3) : '—'}{analysis && !metricsUnavailable && <small>m³</small>}</strong><em>{metricsUnavailable ? 'Requires DEM pair' : 'Preliminary raster sum'}</em></article>
              <article><span>Changed footprint</span><strong>{analysis && !metricsUnavailable ? <>{changedHa.toFixed(2)}<small>ha</small></> : '—'}</strong><em>Above threshold</em></article>
              <article><span>Maximum cut</span><strong>{analysis && !metricsUnavailable ? <>{analysis.metrics.max_cut_m.toFixed(2)}<small>m</small></> : '—'}</strong><em>Before minus after</em></article>
              <article><span>Potential fill</span><strong>{analysis && !metricsUnavailable ? formatMetric(analysis.metrics.potential_fill_m3) : '—'}{analysis && !metricsUnavailable && <small>m³</small>}</strong><em>Reported separately</em></article>
            </div>
            <div className="terrain-panel-quality"><Layers3 size={15} /><p>{analysis?.quality_note ?? 'Process a GeoTIFF DEM or aligned before/after pair to populate terrain metrics.'}</p></div>
            {analysis?.provenance && <details className="terrain-quality-details">
              <summary>DEM metadata &amp; overlap quality</summary>
              <div><b>Prepared grid</b><span>{analysis.provenance.prepared_crs} · {analysis.provenance.grid_width} × {analysis.provenance.grid_height} cells</span></div>
              {analysis.provenance.sources.map((source, index) => <div key={`${source.crs}-${index}`}>
                <b>{analysis.provenance!.sources.length > 1 ? (index === 0 ? 'Before' : 'After') : 'Source'} raster</b>
                <span>{source.crs ?? 'Unknown CRS'} · {source.width} × {source.height} · {source.valid_fraction.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 })} valid · {source.vertical_units ?? 'units unknown'} · {source.vertical_datum ?? 'datum unknown'}</span>
              </div>)}
              {analysis.quality?.common_valid_fraction !== undefined && <div><b>Common valid overlap</b><span>{analysis.quality.common_valid_fraction.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 })} · {analysis.quality.common_valid_cells?.toLocaleString()} of {analysis.quality.common_grid_cells?.toLocaleString()} cells</span></div>}
              {analysis.quality?.volume_interpretation.reasons.map((reason) => <p key={reason}>{reason}</p>)}
            </details>}
          </section>

          <section className="terrain-panel-section terrain-panel-export">
            <div className="terrain-panel-section-title"><span>04</span><b>Outputs</b></div>
            <div className="terrain-panel-export-actions">
              <Button variant="outline" disabled={!analysis} onClick={exportMesh}><Download size={14} /> Export GLB</Button>
              <Button variant="outline" disabled={!analysis} onClick={exportAnalysis}><Download size={14} /> Export JSON</Button>
              {isDemo && <Button variant="outline" className="restore-demo-button" onClick={restoreDemo}><RotateCcw size={14} /> Reset demo terrain</Button>}
            </div>
          </section>

          <section className="terrain-panel-section terrain-worker-section">
            <div className="terrain-panel-section-title"><span>05</span><b>Background worker</b></div>
            <div className={`terrain-worker-health ${workerHealth.status}`} role="status">
              <span className="terrain-worker-health-dot" />
              <div><b>Worker {workerHealth.status}</b>
                <small>{workerHealth.status === 'offline'
                  ? `${workerHealth.live_processes ? 'Worker cannot reach RabbitMQ.' : 'No worker heartbeat.'} Queued work will wait.`
                  : `${workerHealth.online_workers} consuming · ${workerHealth.active_jobs} active`}</small>
              </div>
            </div>
            <p className="terrain-panel-hint">Safe queue checks only. They do not change DEMs or operational records.</p>
            <div className="terrain-worker-actions">
              <Button variant="outline" disabled={workerBusy} onClick={() => void runQueueDemo(false)}>Run queue check</Button>
              <Button variant="ghost" disabled={workerBusy} onClick={() => void runQueueDemo(true)}>Test retry</Button>
              <Button variant="ghost" disabled={workerBusy} onClick={() => void runQueueDemo(false, true)}>Test dead letter</Button>
              <Button variant="ghost" disabled={workerBusy} onClick={() => void runQueueDemo(false, false, true)}>Test cancellation</Button>
            </div>
            {workerJob && <div className={`terrain-worker-status ${workerJob.status}`} aria-live="polite">
              <div><b>{workerJob.status.replaceAll('_', ' ')}</b><span>{workerJob.progress}%</span></div>
              <progress value={workerJob.progress} max={100} aria-label="Background job progress" />
              <small>Attempt {workerJob.attemptCount}/{workerJob.maxAttempts}</small>
              {workerJob.resultMessage && <p>{workerJob.resultMessage}</p>}
              {workerJob.errorMessage && <p>{workerJob.errorMessage}</p>}
            </div>}
            {workerError && <p className="terrain-worker-error" role="status">{workerError}</p>}
            {workerJob && !['complete', 'failed', 'rejected', 'cancelled'].includes(workerJob.status)
              && <Button variant="ghost" disabled={workerJob.cancelRequested}
                onClick={() => void cancelActiveWorkerJob()}>{workerJob.cancelRequested ? 'Cancellation requested…' : 'Cancel job'}</Button>}
            {workerJob && !workerBusy && !['complete', 'failed', 'rejected', 'cancelled'].includes(workerJob.status)
              && <Button variant="ghost" className="terrain-worker-refresh" onClick={() => void refreshQueueStatus()}>Refresh job status</Button>}
            {workerJob?.status === 'failed' && <Button variant="outline" disabled={workerBusy}
              onClick={() => void retryFailedWorkerJob()}>Retry failed job</Button>}
          </section>
          </details>
        </aside>
      </div>

      <section className="terrain-results-dock" aria-label="Terrain analysis summary">
        {analysis ? <div className="terrain-quality-strip"><span className="quality-strip-dot" />{inputsDirty && <b className="terrain-stale-tag">PREVIOUS PREVIEW</b>}{isDemo ? 'Illustrative synthetic terrain only.' : leaseVolume ? t('mv_dock_note') : 'Preliminary estimate — verify vertical units, datum, and survey co-registration.'} {analysis.grid.width} × {analysis.grid.height} · {analysis.crs}</div>
          : <div className="terrain-empty-summary">Analysis summary appears after a valid DEM is processed.</div>}
        <div className={`terrain-message ${messageKind}`} role="status">{busy && <span className="spinner" />}{message}</div>
      </section>

      <Dialog.Root open={deleteDialogOpen} onOpenChange={(open) => { if (!deletingAssets) setDeleteDialogOpen(open); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="ui-dialog-overlay" />
          <Dialog.Content className="ui-dialog-content terrain-delete-dialog">
            <div className="ui-dialog-header">
              <div><Dialog.Title className="ui-dialog-title">Delete uploaded DEMs?</Dialog.Title>
                <Dialog.Description className="ui-dialog-description">
                  This permanently removes the original GeoTIFF{(analysis?.source_assets?.length ?? 0) === 1 ? '' : 's'} from private MinIO storage and clears the saved preview in this browser. Files on your computer are not affected.
                </Dialog.Description></div>
              <Dialog.Close className="ui-dialog-close" aria-label="Close" disabled={deletingAssets}><X size={17} /></Dialog.Close>
            </div>
            <div className="dialog-actions">
              <Button variant="outline" disabled={deletingAssets} onClick={() => setDeleteDialogOpen(false)}>Cancel</Button>
              <Button className="delete-source-confirm" disabled={deletingAssets} onClick={deleteUploadedSources}>
                <Trash2 size={14} /> {deletingAssets ? 'Deleting…' : 'Delete permanently'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={taskDialogOpen} onOpenChange={setTaskDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="ui-dialog-overlay" />
          <Dialog.Content className="ui-dialog-content terrain-task-dialog">
            <div className="ui-dialog-header terrain-task-dialog-header">
              <div><span className="terrain-dialog-eyebrow">DEM WORKSPACE · STEP 1</span>
                <Dialog.Title className="ui-dialog-title">Prepare terrain analysis</Dialog.Title>
                <Dialog.Description className="ui-dialog-description">Choose one elevation surface or compare two aligned survey dates. Source GeoTIFFs are stored privately.</Dialog.Description></div>
              <Dialog.Close className="ui-dialog-close" aria-label="Close"><X size={17} /></Dialog.Close>
            </div>
            <Tabs.Root className="analysis-mode" value={analysisMode} onValueChange={(value) => selectAnalysisMode(value as 'pair' | 'single')}>
              <Tabs.List className="ui-tabs-list" aria-label="DEM task">
                <Tabs.Trigger className="ui-tabs-trigger" value="pair"><span>Compare pair</span><small>Before + after</small></Tabs.Trigger>
                <Tabs.Trigger className="ui-tabs-trigger" value="single"><span>Build one mesh</span><small>Single surface</small></Tabs.Trigger>
              </Tabs.List>
            </Tabs.Root>
            <div className="input-pair">
              {analysisMode === 'single' ? (
                <label className="file-picker"><span className="file-step">DEM</span><span className="file-picker-copy"><b>Elevation surface</b><small>{fileLabel(singleFile)}</small></span><span className="file-picker-cta">{singleFile ? 'Replace' : 'Browse'}</span><input type="file" accept=".tif,.tiff,image/tiff" onChange={(e) => selectTerrainFile(e.target.files?.[0], setSingleFile)} /></label>
              ) : <>
                <label className="file-picker"><span className="file-step">01</span><span className="file-picker-copy"><b>Before survey DEM</b><small>{fileLabel(beforeFile)}</small></span><span className="file-picker-cta">{beforeFile ? 'Replace' : 'Browse'}</span><input type="file" accept=".tif,.tiff,image/tiff" onChange={(e) => selectTerrainFile(e.target.files?.[0], setBeforeFile)} /></label>
                <label className="file-picker"><span className="file-step">02</span><span className="file-picker-copy"><b>After survey DEM</b><small>{fileLabel(afterFile)}</small></span><span className="file-picker-cta">{afterFile ? 'Replace' : 'Browse'}</span><input type="file" accept=".tif,.tiff,image/tiff" onChange={(e) => selectTerrainFile(e.target.files?.[0], setAfterFile)} /></label>
              </>}
            </div>
            {selectedFileCount > 0 && (inputsDirty || !analysis) && <div className={`terrain-selection-status${allRequiredFilesSelected ? ' ready' : ''}`} role="status" aria-live="polite">
              <b>{allRequiredFilesSelected ? 'Ready to analyze' : 'More input needed'}</b>
              <span>{selectedFileCount} of {requiredFileCount} required file{requiredFileCount === 1 ? '' : 's'} selected · processing starts when you click Analyze.</span>
              {analysis && inputsDirty && <small>Your current preview stays visible until the replacement result is ready.</small>}
            </div>}
            {analysisMode === 'pair' && <div className="threshold-block"><div className="field-head"><span>Minimum change threshold</span><b>{threshold.toFixed(2)} m</b></div>
              <Slider aria-label="Minimum change threshold" min={0} max={1} step={0.05} value={[threshold]} onValueChange={(value) => { setThreshold(value[0]); markInputChanged(); }} />
              <small>Changes at or below this value are excluded from the preliminary estimate.</small>
            </div>}
            <details className="terrain-requirements"><summary>Input requirements &amp; limitations</summary>
              <div className="input-guidance"><ul><li>GeoTIFF DEM/DSM only; single-band elevations</li><li>Declared CRS; geographic inputs are reprojected to a local metre grid</li><li>Verify elevation units and vertical datum independently</li>{analysisMode === 'pair' && <li>Pair needs common coverage and survey co-registration</li>}<li>Up to 100 MB per file and 4 million cells</li></ul><p>LAS/LAZ point-cloud upload is not supported. Results are investigation aids, not survey-certified evidence.</p></div>
            </details>
            {analysis && <div className="terrain-dialog-quality"><div className="terrain-dialog-quality-heading"><b>Current result quality</b><span>{inputsDirty ? 'PREVIOUS PREVIEW' : 'REVIEW'}</span></div><span>{analysis.quality_note}</span></div>}
            {busy && <div className="terrain-analysis-progress" role="status" aria-live="polite">
              <div><LoaderCircle className="terrain-loader-icon" size={16} /><span>{analysisStage || 'Preparing terrain analysis…'}</span>
                {analysisProgress !== null && <b>{Math.round(analysisProgress)}%</b>}</div>
              <progress max={100} {...(analysisProgress === null ? {} : { value: analysisProgress })} />
              <small>Large rasters may take a little while. You can keep working while the request completes.</small>
            </div>}
            {messageKind === 'error' && <div className="terrain-message error" role="alert">{message}</div>}
            <div className="terrain-task-footer">
              <Button variant="outline" onClick={() => setTaskDialogOpen(false)}>Cancel</Button>
              <Button className="analyze-button" disabled={busy} onClick={runAnalysis}>
                {busy && <LoaderCircle className="terrain-loader-icon" size={16} />}
                {busy ? 'Processing…' : analysisMode === 'single' ? 'Build terrain mesh' : 'Analyze terrain change'}{!busy && <span>→</span>}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
