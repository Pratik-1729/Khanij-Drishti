import { useEffect, useRef } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type { SurfaceMode, TerrainAnalysis } from './TerrainWorkbench';

type BaseLayer = 'satellite' | 'streets';

interface Props {
  analysis: TerrainAnalysis | null;
  mode: SurfaceMode;
  exaggeration: number;
  opacity: number;
  baseLayer: BaseLayer;
  showDem: boolean;
  isDemo: boolean;
  onBasemapChange: (base: BaseLayer) => void;
  onShowDemChange: (show: boolean) => void;
  onOpacityChange: (opacity: number) => void;
  onMapError: (message: string) => void;
}

const CUT = ['#e5cf55', '#eda844', '#e7763d', '#c83d37'];
const FILL = ['#2367a5', '#318db8', '#4db6cb', '#94e5e6'];
const ELEVATION = ['#426d5b', '#648664', '#89976b', '#b3a66c', '#d0bb83', '#e4d8b8'];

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

function makeMesh(analysis: TerrainAnalysis, mode: SurfaceMode, exaggeration: number, opacity: number) {
  const { grid } = analysis;
  const surface = mode === 'before' ? grid.before_elevation_m : grid.elevation_m;
  const valid = surface.flat().filter((value): value is number => value !== null && Number.isFinite(value));
  const baseElevation = valid.length ? Math.min(...valid) : 0;
  const elevationMax = valid.length ? Math.max(...valid) : 1;
  const vertexCache: (Cesium.Cartesian3 | null)[][] = Array.from({ length: grid.height }, () => Array(grid.width).fill(null));
  const getVertex = (row: number, col: number) => {
    const cached = vertexCache[row]?.[col];
    if (cached) return cached;
    const ll = grid.coordinates[row]?.[col];
    const z = surface[row]?.[col];
    if (!ll || z === null || z === undefined || !Number.isFinite(z)) return null;
    const raised = baseElevation + (z - baseElevation) * exaggeration;
    const point = Cesium.Cartesian3.fromDegrees(ll[0], ll[1], raised);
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
      const triangles = [[0, 2, 1], [1, 2, 3]];
      for (const triangle of triangles) {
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

function imageryProvider(base: BaseLayer, onError: () => void) {
  const provider = new Cesium.UrlTemplateImageryProvider({
    url: base === 'streets'
      ? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
      : 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    credit: base === 'streets' ? '© OpenStreetMap contributors' : 'Imagery © Esri',
    maximumLevel: base === 'streets' ? 19 : 18,
  });
  provider.errorEvent.addEventListener(onError);
  return provider;
}

export function CesiumTerrainView({ analysis, mode, exaggeration, opacity, baseLayer, showDem, isDemo,
  onBasemapChange, onShowDemChange, onOpacityChange, onMapError }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const propsRef = useRef({ analysis, mode, exaggeration, opacity, baseLayer, showDem, onMapError });
  propsRef.current = { analysis, mode, exaggeration, opacity, baseLayer, showDem, onMapError };
  const meshRef = useRef<Cesium.Primitive | null>(null);
  const imageryRef = useRef<Cesium.ImageryLayer | null>(null);
  const lastError = useRef(0);

  useEffect(() => {
    if (!host.current) return;
    let viewer: Cesium.Viewer;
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
        terrainProvider: new Cesium.EllipsoidTerrainProvider(),
        skyBox: false,
        skyAtmosphere: false,
        requestRenderMode: false,
      });
    } catch (error) {
      onMapError(error instanceof Error ? error.message : 'The 3D scene could not be initialized in this browser.');
      return;
    }
    viewerRef.current = viewer;
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#d5e0df');
    viewer.scene.globe.enableLighting = false;
    viewer.scene.globe.showGroundAtmosphere = false;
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
      imageryRef.current = viewer.imageryLayers.addImageryProvider(imageryProvider(propsRef.current.baseLayer, reportTileError));
      imageryRef.current.alpha = 1;
    } catch {
      handleError();
    }

    return () => {
      resizeObserver.disconnect();
      if (!viewer.isDestroyed()) viewer.destroy();
      viewerRef.current = null;
      meshRef.current = null;
      imageryRef.current = null;
    };
  }, [onMapError]);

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
        const points = analysis.grid.coordinates.flat().filter((point): point is [number, number] => !!point && Number.isFinite(point[0]) && Number.isFinite(point[1]));
        if (points.length) {
          const xs = points.map((point) => point[0]), ys = points.map((point) => point[1]);
          const west = Math.min(...xs), east = Math.max(...xs), south = Math.min(...ys), north = Math.max(...ys);
          const distance = Math.max((east - west) * 111_000, (north - south) * 111_000) * 2.5;
          viewer.camera.flyTo({
            destination: Cesium.Cartesian3.fromDegrees((west + east) / 2, (south + north) / 2, distance),
            orientation: { heading: Cesium.Math.toRadians(0), pitch: Cesium.Math.toRadians(-37), roll: 0 },
            duration: 0.8,
          });
        }
        viewer.scene.requestRender();
      } catch (error) {
        onMapError(error instanceof Error ? `Could not render the elevation mesh: ${error.message}` : 'Could not render this elevation mesh.');
      }
    }
  }, [analysis, mode, exaggeration, opacity, showDem, onMapError]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    try {
      if (imageryRef.current) viewer.imageryLayers.remove(imageryRef.current, true);
      const reportTileError = () => {
        if (Date.now() - lastError.current < 8000) return;
        lastError.current = Date.now();
        onMapError('Selected basemap tiles are unavailable. The elevation mesh remains visible; try the other basemap.');
      };
      imageryRef.current = viewer.imageryLayers.addImageryProvider(imageryProvider(baseLayer, reportTileError));
    } catch {
      onMapError('Selected basemap could not be initialized. Try the other basemap; your elevation mesh is still shown.');
    }
  }, [baseLayer, onMapError]);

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
    <div className="map-control-stack" aria-label="Map display controls">
      <div className="map-control-label">Basemap</div>
      <div className="base-switch">
        <button className={baseLayer === 'satellite' ? 'active' : ''} onClick={() => onBasemapChange('satellite')}>Satellite</button>
        <button className={baseLayer === 'streets' ? 'active' : ''} onClick={() => onBasemapChange('streets')}>Street</button>
      </div>
      <label className="map-toggle"><input type="checkbox" checked={showDem} onChange={(event) => onShowDemChange(event.target.checked)} /> Elevation mesh</label>
      <div className="pitch-switch">
        <button onClick={() => setPitch(-90)}>Top view</button>
        <button onClick={() => setPitch(-37)}>3D view</button>
      </div>
      <label className="map-opacity">Mesh opacity <input aria-label="Mesh opacity" type="range" min="0.25" max="1" step="0.05" value={opacity} onChange={(event) => onOpacityChange(Number(event.target.value))} /></label>
    </div>
    {isDemo && <span className="map-demo-tag">Illustrative synthetic DEM</span>}
  </div>;
}
