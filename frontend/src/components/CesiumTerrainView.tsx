import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { useI18n } from '../i18n';
import { Compass, Download, Layers3, Mountain, RotateCcw, X } from 'lucide-react';
import { Button } from './ui/Button';
import { Popover } from './ui/Popover';
import { Slider } from './ui/Slider';
import { Switch } from './ui/Switch';
import type { SurfaceMode, TerrainAnalysis } from './TerrainWorkbench';
import { createGlobalTerrainProvider, createSatelliteImageryProvider } from '../mapProviders';

type BaseLayer = 'satellite' | 'theme';
type MapTheme = 'light' | 'dark';

interface Props {
  analysis: TerrainAnalysis | null;
  mode: SurfaceMode;
  exaggeration: number;
  opacity: number;
  baseLayer: BaseLayer;
  theme: MapTheme;
  showDem: boolean;
  isDemo: boolean;
  analysisMode: 'pair' | 'single';
  onBasemapChange: (base: BaseLayer) => void;
  onShowDemChange: (show: boolean) => void;
  onOpacityChange: (opacity: number) => void;
  onModeChange: (mode: SurfaceMode) => void;
  onExaggerationChange: (value: number) => void;
  onOpenTaskDialog: (mode: 'pair' | 'single') => void;
  onExportMesh: () => void;
  onExportAnalysis: () => void;
  onRestoreDemo: () => void;
  onMapError: (message: string) => void;
}

const CUT = ['#e5cf55', '#eda844', '#e7763d', '#c83d37'];
const FILL = ['#2367a5', '#318db8', '#4db6cb', '#94e5e6'];
const ELEVATION = ['#426d5b', '#648664', '#89976b', '#b3a66c', '#d0bb83', '#e4d8b8'];
const modeLabels: Record<SurfaceMode, string> = { change: 'Change heatmap', after: 'After DEM', before: 'Before DEM' };

function elevationSamples(analysis: TerrainAnalysis, mode: SurfaceMode) {
  const source = mode === 'before' ? analysis.grid.before_elevation_m : analysis.grid.elevation_m;
  const values = source.flat().filter((value): value is number => value !== null && Number.isFinite(value));
  return { source, min: values.length ? Math.min(...values) : 0, max: values.length ? Math.max(...values) : 1 };
}

function safeCellColor(analysis: TerrainAnalysis, mode: SurfaceMode, row: number, col: number, elevationMin: number, elevationMax: number): string {
  const { grid } = analysis;
  if (mode === 'change') {
    const fill = grid.fill_m[row]?.[col] ?? 0;
    const cut = grid.removed_m[row]?.[col] ?? 0;
    if (fill > 0.1) return FILL[Math.min(3, Math.floor(Math.log2(fill + 1)))];
    if (cut > 0.1) return CUT[Math.min(3, Math.floor(Math.log2(cut + 1)))];
    return '#778b76';
  }
  const value = (mode === 'before' ? grid.before_elevation_m : grid.elevation_m)[row]?.[col] ?? elevationMin;
  return ELEVATION[Math.min(ELEVATION.length - 1, Math.floor(((value - elevationMin) / Math.max(elevationMax - elevationMin, 0.001)) * ELEVATION.length))];
}

/** Use the uploaded surface itself as local Cesium terrain, so imagery and mesh share heights. */
function makeLocalTerrainProvider(analysis: TerrainAnalysis, mode: SurfaceMode, exaggeration: number) {
  const { grid } = analysis;
  const { source, min } = elevationSamples(analysis, mode === 'change' ? 'after' : mode);
  const coordinates = grid.coordinates.flat().filter((point): point is [number, number] => !!point && Number.isFinite(point[0]) && Number.isFinite(point[1]));
  const longitudes = coordinates.map((point) => point[0]), latitudes = coordinates.map((point) => point[1]);
  const west = Math.min(...longitudes), east = Math.max(...longitudes);
  const south = Math.min(...latitudes), north = Math.max(...latitudes);
  const width = 65, height = 65;
  const tilingScheme = new Cesium.GeographicTilingScheme();

  return new Cesium.CustomHeightmapTerrainProvider({
    width,
    height,
    tilingScheme,
    credit: 'Local terrain surface: uploaded DEM/DSM',
    callback: (x, y, level) => {
      const rect = tilingScheme.tileXYToRectangle(x, y, level);
      const heights = new Float32Array(width * height);
      for (let row = 0; row < height; row += 1) {
        const lat = Cesium.Math.toDegrees(rect.north - (rect.north - rect.south) * row / (height - 1));
        for (let col = 0; col < width; col += 1) {
          const lon = Cesium.Math.toDegrees(rect.west + (rect.east - rect.west) * col / (width - 1));
          let value = min;
          if (lon >= west && lon <= east && lat >= south && lat <= north) {
            const gridCol = Math.max(0, Math.min(grid.width - 1, (lon - west) / Math.max(east - west, 1e-12) * (grid.width - 1)));
            const gridRow = Math.max(0, Math.min(grid.height - 1, (north - lat) / Math.max(north - south, 1e-12) * (grid.height - 1)));
            const r0 = Math.floor(gridRow), c0 = Math.floor(gridCol);
            const r1 = Math.min(grid.height - 1, r0 + 1), c1 = Math.min(grid.width - 1, c0 + 1);
            const candidates = [source[r0]?.[c0], source[r0]?.[c1], source[r1]?.[c0], source[r1]?.[c1]]
              .filter((sample): sample is number => sample !== null && sample !== undefined && Number.isFinite(sample));
            if (candidates.length) {
              const rowMix = gridRow - r0, colMix = gridCol - c0;
              const a = source[r0]?.[c0], b = source[r0]?.[c1], c = source[r1]?.[c0], d = source[r1]?.[c1];
              if ([a, b, c, d].every((sample) => sample !== null && sample !== undefined && Number.isFinite(sample))) {
                const va = a as number, vb = b as number, vc = c as number, vd = d as number;
                value = (va * (1 - colMix) + vb * colMix) * (1 - rowMix) + (vc * (1 - colMix) + vd * colMix) * rowMix;
              } else {
                value = candidates.reduce((sum, sample) => sum + sample, 0) / candidates.length;
              }
            }
          }
          heights[row * width + col] = min + (value - min) * exaggeration;
        }
      }
      return heights;
    },
  });
}

function makeMesh(analysis: TerrainAnalysis, mode: SurfaceMode, exaggeration: number, opacity: number) {
  const { grid } = analysis;
  const { source: surface, min: baseElevation, max: elevationMax } = elevationSamples(analysis, mode);
  const vertexCache: (Cesium.Cartesian3 | null)[][] = Array.from({ length: grid.height }, () => Array(grid.width).fill(null));
  const getVertex = (row: number, col: number) => {
    const cached = vertexCache[row]?.[col];
    if (cached) return cached;
    const ll = grid.coordinates[row]?.[col];
    const z = surface[row]?.[col];
    if (!ll || z === null || z === undefined || !Number.isFinite(z)) return null;
    const raised = baseElevation + (z - baseElevation) * exaggeration;
    // A small rendering lift prevents z-fighting against the matching local terrain provider.
    const point = Cesium.Cartesian3.fromDegrees(ll[0], ll[1], raised + 0.2);
    vertexCache[row][col] = point;
    return point;
  };

  const batches = new Map<string, { color: Cesium.Color; positions: number[]; indices: number[] }>();
  for (let row = 0; row < grid.height - 1; row += 1) {
    for (let col = 0; col < grid.width - 1; col += 1) {
      const corners = [getVertex(row, col), getVertex(row, col + 1), getVertex(row + 1, col), getVertex(row + 1, col + 1)];
      if (corners.some((point) => point === null)) continue;
      const colorHex = safeCellColor(analysis, mode, row, col, baseElevation, elevationMax);
      let batch = batches.get(colorHex);
      if (!batch) {
        const color = Cesium.Color.fromCssColorString(colorHex) ?? Cesium.Color.LIGHTGRAY;
        color.alpha = opacity;
        batch = { color, positions: [], indices: [] };
        batches.set(colorHex, batch);
      }
      for (const triangle of [[0, 2, 1], [1, 2, 3]]) {
        const points = triangle.map((index) => corners[index]!) as Cesium.Cartesian3[];
        const start = batch.positions.length / 3;
        for (const point of points) batch.positions.push(point.x, point.y, point.z);
        batch.indices.push(start, start + 1, start + 2);
      }
    }
  }

  const instances: Cesium.GeometryInstance[] = [];
  for (const [id, batch] of batches) {
    const positions = new Float64Array(batch.positions);
    const attributes = new Cesium.GeometryAttributes();
    attributes.position = new Cesium.GeometryAttribute({
      componentDatatype: Cesium.ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3,
      values: positions,
    });
    const geometry = new Cesium.Geometry({
      attributes,
      indices: new Uint32Array(batch.indices),
      primitiveType: Cesium.PrimitiveType.TRIANGLES,
      boundingSphere: Cesium.BoundingSphere.fromVertices(positions),
    });
    instances.push(new Cesium.GeometryInstance({
      id: `terrain-${id}`,
      geometry,
      attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(batch.color) },
    }));
  }
  if (!instances.length) return null;
  return new Cesium.Primitive({
    geometryInstances: instances,
    appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: opacity < 0.99, closed: false }),
    asynchronous: false,
    allowPicking: false,
  });
}

function darkReferenceProvider() {
  return new Cesium.UrlTemplateImageryProvider({
    url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    credit: 'Labels © Esri',
    maximumLevel: 19,
  });
}

function imageryProvider(base: BaseLayer, theme: MapTheme, onError: () => void) {
  if (base === 'satellite') return createSatelliteImageryProvider(onError);
  const provider = new Cesium.UrlTemplateImageryProvider({
    url: theme === 'dark'
      ? 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'
      : 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    credit: 'Basemap © Esri',
    maximumLevel: 19,
  });
  provider.errorEvent.addEventListener(onError);
  return provider;
}

export function CesiumTerrainView({ analysis, mode, exaggeration, opacity, baseLayer, theme, showDem, isDemo, analysisMode,
  onBasemapChange, onShowDemChange, onOpacityChange, onModeChange, onExaggerationChange, onOpenTaskDialog,
  onExportMesh, onExportAnalysis, onRestoreDemo, onMapError }: Props) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const globalTerrainRef = useRef<ReturnType<typeof createGlobalTerrainProvider> | null>(null);
  const [openTool, setOpenTool] = useState<'analysis' | 'map' | 'view' | 'export' | null>(null);
  const propsRef = useRef({ analysis, mode, exaggeration, opacity, baseLayer, theme, showDem, onMapError });
  propsRef.current = { analysis, mode, exaggeration, opacity, baseLayer, theme, showDem, onMapError };
  const meshRef = useRef<Cesium.Primitive | null>(null);
  const imageryRef = useRef<Cesium.ImageryLayer | null>(null);
  const darkReferenceRef = useRef<Cesium.ImageryLayer | null>(null);
  const lastError = useRef(0);

  useEffect(() => {
    if (!host.current) return;
    let viewer: Cesium.Viewer;
    let globalTerrain: ReturnType<typeof createGlobalTerrainProvider>;
    globalTerrain = createGlobalTerrainProvider(() => {
      const activeViewer = viewerRef.current;
      if (activeViewer && !activeViewer.isDestroyed() && activeViewer.terrainProvider === globalTerrain) {
        activeViewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
      }
      const now = Date.now();
      if (now - lastError.current >= 8000) {
        lastError.current = now;
        propsRef.current.onMapError('Global terrain tiles are unavailable. The 3D globe remains available; check the network.');
      }
    });
    globalTerrainRef.current = globalTerrain;
    try {
      viewer = new Cesium.Viewer(host.current, {
        animation: false,
        baseLayerPicker: false,
        baseLayer: false,
        fullscreenButton: false,
        geocoder: false,
        homeButton: false,
        infoBox: false,
        navigationHelpButton: false,
        sceneModePicker: false,
        selectionIndicator: false,
        timeline: false,
        terrainProvider: globalTerrain,
        requestRenderMode: false,
      });
    } catch (error) {
      onMapError(error instanceof Error ? error.message : 'The 3D scene could not be initialized in this browser.');
      return;
    }
    viewerRef.current = viewer;
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString(propsRef.current.theme === 'dark' ? '#101214' : '#e9efeb');
    viewer.scene.backgroundColor = Cesium.Color.fromCssColorString(propsRef.current.theme === 'dark' ? '#101214' : '#e9efeb');
    viewer.scene.globe.enableLighting = false;
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(79.63, 21.106, 9000),
      orientation: { heading: 0, pitch: Cesium.Math.toRadians(-45), roll: 0 },
    });
    viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, 1.5);

    const resizeObserver = new ResizeObserver(() => viewer.resize());
    resizeObserver.observe(host.current);
    const handleError = () => onMapError('The basemap could not be loaded. The uploaded elevation mesh remains the analysis surface.');
    try {
      const reportTileError = () => {
        if (Date.now() - lastError.current < 8000) return;
        lastError.current = Date.now();
        propsRef.current.onMapError('Basemap tiles are unavailable. The elevation mesh remains visible; try switching the basemap or check the network.');
      };
      imageryRef.current = viewer.imageryLayers.addImageryProvider(imageryProvider(propsRef.current.baseLayer, propsRef.current.theme, reportTileError));
      imageryRef.current.alpha = 1;
      if (propsRef.current.baseLayer === 'theme' && propsRef.current.theme === 'dark') {
        darkReferenceRef.current = viewer.imageryLayers.addImageryProvider(darkReferenceProvider());
      }
    } catch {
      handleError();
    }

    return () => {
      resizeObserver.disconnect();
      if (!viewer.isDestroyed()) viewer.destroy();
      viewerRef.current = null;
      globalTerrainRef.current = null;
      meshRef.current = null;
      imageryRef.current = null;
      darkReferenceRef.current = null;
    };
  }, [onMapError]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    try {
      viewer.terrainProvider = analysis
        ? makeLocalTerrainProvider(analysis, mode, exaggeration)
        : globalTerrainRef.current ?? new Cesium.EllipsoidTerrainProvider();
      viewer.scene.globe.depthTestAgainstTerrain = true;
      viewer.scene.requestRender();
    } catch (error) {
      onMapError(error instanceof Error ? `Could not build 3D terrain context: ${error.message}` : 'Could not build 3D terrain context.');
      viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
    }
  }, [analysis, mode, exaggeration, onMapError]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    if (meshRef.current) {
      viewer.scene.primitives.remove(meshRef.current);
      meshRef.current = null;
    }
    if (showDem && analysis) {
      try {
        meshRef.current = makeMesh(analysis, mode, exaggeration, opacity) ?? null;
        if (meshRef.current) viewer.scene.primitives.add(meshRef.current);
        viewer.scene.requestRender();
      } catch (error) {
        onMapError(error instanceof Error ? `Could not render the elevation mesh: ${error.message}` : 'Could not render this elevation mesh.');
      }
    }
  }, [analysis, mode, exaggeration, opacity, showDem, onMapError]);

  // Fit once when the underlying analysis changes; view-mode and opacity updates must not move the camera.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed() || !analysis) return;
    const points = analysis.grid.coordinates.flat().filter((point): point is [number, number] => !!point && Number.isFinite(point[0]) && Number.isFinite(point[1]));
    if (!points.length) return;
    const xs = points.map((point) => point[0]), ys = points.map((point) => point[1]);
    const west = Math.min(...xs), east = Math.max(...xs), south = Math.min(...ys), north = Math.max(...ys);
    const distance = Math.max((east - west) * 111_000, (north - south) * 111_000) * 2.5;
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees((west + east) / 2, (south + north) / 2, distance),
      orientation: { heading: Cesium.Math.toRadians(0), pitch: Cesium.Math.toRadians(-37), roll: 0 },
      duration: 0.8,
    });
  }, [analysis]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    try {
      if (imageryRef.current) viewer.imageryLayers.remove(imageryRef.current, true);
      if (darkReferenceRef.current) viewer.imageryLayers.remove(darkReferenceRef.current, true);
      darkReferenceRef.current = null;
      const reportTileError = () => {
        if (Date.now() - lastError.current < 8000) return;
        lastError.current = Date.now();
        onMapError('Selected basemap tiles are unavailable. The elevation mesh remains visible; try the other basemap.');
      };
      viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString(theme === 'dark' ? '#101214' : '#e9efeb');
      viewer.scene.backgroundColor = Cesium.Color.fromCssColorString(theme === 'dark' ? '#101214' : '#e9efeb');
      imageryRef.current = viewer.imageryLayers.addImageryProvider(imageryProvider(baseLayer, theme, reportTileError));
      if (baseLayer === 'theme' && theme === 'dark') {
        darkReferenceRef.current = viewer.imageryLayers.addImageryProvider(darkReferenceProvider());
      }
    } catch {
      onMapError('Selected basemap could not be initialized. Try the other basemap; your elevation mesh is still shown.');
    }
  }, [baseLayer, theme, onMapError]);

  const setPitch = (pitch: number) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    viewer.camera.flyTo({
      destination: viewer.camera.positionWC,
      orientation: { heading: viewer.camera.heading, pitch: Cesium.Math.toRadians(pitch), roll: 0 },
      duration: 0.45,
    });
  };

  return <div className="terrain-map-wrap" id="terrain-map-target">
    <div className="cesium-terrain-map" ref={host} aria-label="Interactive Cesium 3D elevation comparison scene. Use mouse or touch to pan, zoom, and rotate." role="region" tabIndex={0} />
    <div className="map-control-stack" aria-label={t('map_display_controls')}
      onPointerDown={(event) => event.stopPropagation()} onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}
      onMouseMove={(event) => event.stopPropagation()} onMouseUp={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()} onTouchMove={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
      <div className="terrain-map-toolbar" role="toolbar" aria-label="Terrain map tools">
        <Popover.Root open={openTool === 'analysis'} onOpenChange={(open) => setOpenTool(open ? 'analysis' : null)}>
          <Popover.Trigger asChild><Button className="terrain-tool-button" variant="outline" aria-label="Terrain analysis" title="Terrain analysis"><Mountain size={18} /></Button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="terrain-tool-popover" side="right" align="start" sideOffset={10}>
            <div className="terrain-popover-heading">Terrain analysis</div>
            <Button variant="primary" onClick={() => { setOpenTool(null); onOpenTaskDialog('pair'); }}>Compare pair</Button>
            <Button variant="outline" onClick={() => { setOpenTool(null); onOpenTaskDialog('single'); }}>Build one mesh</Button>
            <div className="terrain-popover-separator" />
            <div className="terrain-popover-label">Surface</div>
            <div className="terrain-mode-options" role="group" aria-label="Surface view">
              {(['change', 'after', 'before'] as SurfaceMode[]).map((value) => <Button key={value} variant={mode === value ? 'primary' : 'outline'} aria-pressed={mode === value} disabled={!analysis || (analysisMode === 'single' && value !== 'after')} onClick={() => onModeChange(value)}>{modeLabels[value]}</Button>)}
            </div>
            <label className="terrain-exaggeration"><span>Vertical exaggeration <b>{exaggeration.toFixed(1)}×</b></span><Slider aria-label="Vertical exaggeration" min={0.5} max={3} step={0.1} value={[exaggeration]} onValueChange={(value) => onExaggerationChange(value[0])} /></label>
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <Popover.Root open={openTool === 'map'} onOpenChange={(open) => setOpenTool(open ? 'map' : null)}>
          <Popover.Trigger asChild><Button className="terrain-tool-button" variant="outline" aria-label={t('basemap')} title={t('basemap')}><Layers3 size={18} /></Button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="terrain-tool-popover" side="right" align="start" sideOffset={10}>
            <div className="terrain-popover-heading">{t('basemap')}</div>
            <div className="terrain-popover-actions" role="group" aria-label={t('basemap')}>
              <Button variant={baseLayer === 'theme' ? 'primary' : 'outline'} aria-pressed={baseLayer === 'theme'} onClick={() => onBasemapChange('theme')}>{t('basemap_theme')}</Button>
              <Button variant={baseLayer === 'satellite' ? 'primary' : 'outline'} aria-pressed={baseLayer === 'satellite'} onClick={() => onBasemapChange('satellite')}>{t('basemap_satellite')}</Button>
            </div>
            <span className="map-theme-note">{t('map_theme_follows_app')}</span>
            <div className="map-toggle"><span>{t('analysis_mesh_overlay')}</span><Switch checked={showDem} onCheckedChange={onShowDemChange} aria-label={t('analysis_mesh_overlay')} /></div>
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <Popover.Root open={openTool === 'view'} onOpenChange={(open) => setOpenTool(open ? 'view' : null)}>
          <Popover.Trigger asChild><Button className="terrain-tool-button" variant="outline" aria-label="View controls" title="View controls"><Compass size={18} /></Button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="terrain-tool-popover" side="right" align="start" sideOffset={10}>
            <div className="terrain-popover-heading">View controls</div>
            <div className="pitch-switch"><Button variant="outline" onClick={() => setPitch(-90)}>{t('top_view')}</Button><Button variant="outline" onClick={() => setPitch(-37)}>{t('three_d_view')}</Button></div>
            <label className="map-opacity"><span>{t('mesh_opacity')}</span><Slider aria-label={t('mesh_opacity')} min={0.25} max={1} step={0.05} value={[opacity]} onValueChange={(value) => onOpacityChange(value[0])} /></label>
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <Popover.Root open={openTool === 'export'} onOpenChange={(open) => setOpenTool(open ? 'export' : null)}>
          <Popover.Trigger asChild><Button className="terrain-tool-button" variant="outline" aria-label="Export and reset" title="Export and reset"><Download size={18} /></Button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="terrain-tool-popover" side="right" align="start" sideOffset={10}>
            <div className="terrain-popover-heading">Export &amp; workspace</div>
            <Button variant="outline" disabled={!analysis} onClick={onExportMesh}>Export terrain mesh (.glb)</Button>
            <Button variant="outline" disabled={!analysis} onClick={onExportAnalysis}>Export analysis (.json)</Button>
            {isDemo && <Button variant="outline" onClick={onRestoreDemo}><RotateCcw size={15} /> Restore illustrative demo</Button>}
            <Popover.Close asChild><Button variant="outline"><X size={15} /> Close</Button></Popover.Close>
          </Popover.Content></Popover.Portal>
        </Popover.Root>
      </div>
    </div>
    {isDemo && <span className="map-demo-tag">Illustrative synthetic DEM</span>}
  </div>;
}
