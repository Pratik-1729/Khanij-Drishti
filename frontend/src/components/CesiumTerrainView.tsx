import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { useI18n } from '../i18n';
import { Activity, Compass, Crosshair, Layers3, MapPinned, Mountain, RotateCcw } from 'lucide-react';
import { Button } from './ui/Button';
import { Popover } from './ui/Popover';
import type { SurfaceMode, TerrainAnalysis, TerrainRegion } from './TerrainWorkbench';
import { createGlobalTerrainProvider, createSatelliteImageryProvider, createThemeImageryProvider } from '../mapProviders';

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
  hasPair: boolean;
  focusCoordinate: { longitude: number; latitude: number; height: number; key: number } | null;
  candidateRegions: TerrainRegion[];
  filteredRegions: TerrainRegion[];
  matchingRegionCount: number;
  minRegionAreaHa: number;
  minRegionExcessDepth: number;
  onMinRegionAreaChange: (value: number) => void;
  onMinRegionDepthChange: (value: number) => void;
  onFocusRegion: (region: TerrainRegion) => void;
  onModeChange: (mode: SurfaceMode) => void;
  onBasemapChange: (base: BaseLayer) => void;
  onMapError: (message: string) => void;
}

const CUT = ['#e5cf55', '#eda844', '#e7763d', '#c83d37'];
const FILL = ['#2367a5', '#318db8', '#4db6cb', '#94e5e6'];
const ELEVATION = ['#426d5b', '#648664', '#89976b', '#b3a66c', '#d0bb83', '#e4d8b8'];
const SLOPE_RAMP = ['#2c7bb6', '#abd9e9', '#ffffbf', '#fdae61', '#d7191c'];
type TerrainDerivatives = { slope: (number | null)[][]; hillshade: (number | null)[][] };

function deriveTerrain(analysis: TerrainAnalysis): TerrainDerivatives {
  const { grid } = analysis;
  const source = grid.elevation_m;
  const dx = grid.bounds ? Math.max((grid.bounds[2] - grid.bounds[0]) / grid.width, 0.01) : 1;
  const dy = grid.bounds ? Math.max((grid.bounds[3] - grid.bounds[1]) / grid.height, 0.01) : dx;
  const slope: (number | null)[][] = Array.from({ length: grid.height }, () => Array(grid.width).fill(null));
  const hillshade: (number | null)[][] = Array.from({ length: grid.height }, () => Array(grid.width).fill(null));
  const sample = (row: number, col: number): number | null => {
    const value = source[row]?.[col];
    return value !== null && value !== undefined && Number.isFinite(value) ? value : null;
  };
  const gradient = (row: number, col: number, axis: 'x' | 'y'): number => {
    const negative = axis === 'x' ? sample(row, col - 1) : sample(row - 1, col);
    const positive = axis === 'x' ? sample(row, col + 1) : sample(row + 1, col);
    const center = sample(row, col)!;
    const spacing = axis === 'x' ? dx : dy;
    if (negative !== null && positive !== null) return (positive - negative) / (2 * spacing);
    if (positive !== null) return (positive - center) / spacing;
    if (negative !== null) return (center - negative) / spacing;
    return 0;
  };
  const altitude = Cesium.Math.toRadians(45), azimuth = Cesium.Math.toRadians(315);
  for (let row = 0; row < grid.height; row += 1) {
    for (let col = 0; col < grid.width; col += 1) {
      const z = sample(row, col);
      if (z === null) continue;
      const eastGradient = gradient(row, col, 'x');
      const southGradient = gradient(row, col, 'y');
      const northGradient = -southGradient;
      slope[row][col] = Cesium.Math.toDegrees(Math.atan(Math.hypot(eastGradient, northGradient)));
      const normalLength = Math.sqrt(eastGradient ** 2 + northGradient ** 2 + 1);
      const illumination = (-eastGradient * Math.cos(altitude) * Math.sin(azimuth)
        - northGradient * Math.cos(altitude) * Math.cos(azimuth) + Math.sin(altitude)) / normalLength;
      hillshade[row][col] = Math.max(0, Math.min(255, Math.round(illumination * 255)));
    }
  }
  return { slope, hillshade };
}

function elevationSamples(analysis: TerrainAnalysis, mode: SurfaceMode) {
  const source = mode === 'before' ? analysis.grid.before_elevation_m : analysis.grid.elevation_m;
  // Keep one scale for both dates so the same color means the same elevation.
  const values = [...analysis.grid.before_elevation_m.flat(), ...analysis.grid.elevation_m.flat()]
    .filter((value): value is number => value !== null && Number.isFinite(value));
  return { source, min: values.length ? Math.min(...values) : 0, max: values.length ? Math.max(...values) : 1 };
}

function elevationUnitLabel(analysis: TerrainAnalysis): string {
  const units = analysis.provenance?.sources.map((source) => source.vertical_units?.trim().toLowerCase());
  const taggedMetres = !!units?.length && units.every((unit) => unit && ['m', 'metre', 'metres', 'meter', 'meters'].includes(unit));
  return taggedMetres ? 'm' : 'units unverified';
}

type AnalysisTool = 'off' | 'point' | 'profile';
type ProfilePoint = { distanceM: number; longitude: number; latitude: number; before: number | null; after: number | null };
type PointInspection = { longitude: number; latitude: number; before: number | null; after: number | null; change: number | null; status: string };

function nearestGridCell(analysis: TerrainAnalysis, longitude: number, latitude: number): { row: number; col: number } | null {
  const { coordinates, width, height } = analysis.grid;
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  let bestRow = -1, bestCol = -1, bestDistance = Infinity;
  const cosine = Math.cos(Cesium.Math.toRadians(latitude));
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const point = coordinates[row]?.[col];
      if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
      west = Math.min(west, point[0]); east = Math.max(east, point[0]);
      south = Math.min(south, point[1]); north = Math.max(north, point[1]);
      const dx = (point[0] - longitude) * cosine;
      const dy = point[1] - latitude;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) { bestDistance = distance; bestRow = row; bestCol = col; }
    }
  }
  if (bestRow < 0) return null;
  const halfCellLon = (east - west) / Math.max(2 * (width - 1), 1);
  const halfCellLat = (north - south) / Math.max(2 * (height - 1), 1);
  if (longitude < west - halfCellLon || longitude > east + halfCellLon
    || latitude < south - halfCellLat || latitude > north + halfCellLat) return null;
  return { row: bestRow, col: bestCol };
}

function sampleGrid(grid: (number | null)[][], row: number, col: number): number | null {
  const value = grid[row]?.[col];
  return value !== null && value !== undefined && Number.isFinite(value) ? value : null;
}

function profilePath(points: ProfilePoint[], key: 'before' | 'after', min: number, max: number): string {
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

function elevationRampColor(value: number, min: number, max: number): string {
  const normalized = Math.max(0, Math.min(1, (value - min) / Math.max(max - min, 0.001)));
  // Quantize the continuous ramp enough to keep Cesium's per-color batches bounded,
  // without the six broad elevation bands that made the surface look like patches.
  const levels = 96;
  const scaled = Math.round(normalized * (levels - 1)) / (levels - 1) * (ELEVATION.length - 1);
  const index = Math.min(ELEVATION.length - 2, Math.floor(scaled));
  const low = Cesium.Color.fromCssColorString(ELEVATION[index]) ?? Cesium.Color.LIGHTGRAY;
  const high = Cesium.Color.fromCssColorString(ELEVATION[index + 1]) ?? Cesium.Color.WHITE;
  return Cesium.Color.lerp(low, high, scaled - index, new Cesium.Color()).toCssColorString();
}

function safeCellColor(analysis: TerrainAnalysis, mode: SurfaceMode, row: number, col: number,
  elevationMin: number, elevationMax: number, derivatives: TerrainDerivatives | null): string {
  const { grid } = analysis;
  if (mode === 'slope' && derivatives) {
    const degrees = derivatives.slope[row]?.[col] ?? 0;
    const index = Math.max(0, Math.min(SLOPE_RAMP.length - 1, Math.floor(degrees / 10)));
    return SLOPE_RAMP[index];
  }
  if (mode === 'hillshade' && derivatives) {
    const gray = Math.round(derivatives.hillshade[row]?.[col] ?? 0).toString(16).padStart(2, '0');
    return `#${gray}${gray}${gray}`;
  }
  if (mode === 'change') {
    const fill = grid.fill_m[row]?.[col] ?? 0;
    const cut = grid.removed_m[row]?.[col] ?? 0;
    if (fill > 0) return FILL[Math.min(3, Math.floor(Math.log2(fill + 1)))];
    if (cut > 0) return CUT[Math.min(3, Math.floor(Math.log2(cut + 1)))];
    return '#778b76';
  }
  const source = mode === 'before' ? grid.before_elevation_m : grid.elevation_m;
  const samples = [source[row]?.[col], source[row]?.[col + 1], source[row + 1]?.[col], source[row + 1]?.[col + 1]]
    .filter((sample): sample is number => sample !== null && sample !== undefined && Number.isFinite(sample));
  const value = samples.length ? samples.reduce((sum, sample) => sum + sample, 0) / samples.length : elevationMin;
  return elevationRampColor(value, elevationMin, elevationMax);
}

function makeMesh(analysis: TerrainAnalysis, mode: SurfaceMode, exaggeration: number, opacity: number) {
  const { grid } = analysis;
  const { source: surface, min: baseElevation, max: elevationMax } = elevationSamples(analysis, mode);
  const derivatives = mode === 'slope' || mode === 'hillshade' ? deriveTerrain(analysis) : null;
  const vertexCache: (Cesium.Cartesian3 | null)[][] = Array.from({ length: grid.height }, () => Array(grid.width).fill(null));
  const getVertex = (row: number, col: number) => {
    const cached = vertexCache[row]?.[col];
    if (cached) return cached;
    const ll = grid.coordinates[row]?.[col];
    const z = surface[row]?.[col];
    const validForLayer = mode === 'change' ? grid.change_m[row]?.[col] : z;
    if (!ll || z === null || z === undefined || !Number.isFinite(z)
      || validForLayer === null || validForLayer === undefined || !Number.isFinite(validForLayer)) return null;
    const raised = baseElevation + (z - baseElevation) * exaggeration;
    // A small lift avoids coincident-surface artifacts over the independent globe terrain.
    const point = Cesium.Cartesian3.fromDegrees(ll[0], ll[1], raised + 0.2);
    vertexCache[row][col] = point;
    return point;
  };

  const batches = new Map<string, { color: Cesium.Color; positions: number[]; indices: number[] }>();
  for (let row = 0; row < grid.height - 1; row += 1) {
    for (let col = 0; col < grid.width - 1; col += 1) {
      const corners = [getVertex(row, col), getVertex(row, col + 1), getVertex(row + 1, col), getVertex(row + 1, col + 1)];
      if (corners.some((point) => point === null)) continue;
      const colorHex = safeCellColor(analysis, mode, row, col, baseElevation, elevationMax, derivatives);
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

function imageryProvider(base: BaseLayer, theme: MapTheme, onError: () => void) {
  return base === 'satellite'
    ? createSatelliteImageryProvider(onError)
    : createThemeImageryProvider(theme, onError);
}

export function CesiumTerrainView({ analysis, mode, exaggeration, opacity, baseLayer, theme, showDem, isDemo, hasPair, focusCoordinate,
  candidateRegions, filteredRegions, matchingRegionCount, minRegionAreaHa, minRegionExcessDepth,
  onMinRegionAreaChange, onMinRegionDepthChange, onFocusRegion, onModeChange, onBasemapChange, onMapError }: Props) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const globalTerrainRef = useRef<Cesium.TerrainProvider | null>(null);
  const [openTool, setOpenTool] = useState<'map' | 'view' | 'surface' | 'regions' | null>(null);
  const propsRef = useRef({ analysis, mode, exaggeration, opacity, baseLayer, theme, showDem, onMapError });
  propsRef.current = { analysis, mode, exaggeration, opacity, baseLayer, theme, showDem, onMapError };
  const meshRef = useRef<Cesium.Primitive | null>(null);
  const imageryRef = useRef<Cesium.ImageryLayer | null>(null);
  const profileLineRef = useRef<Cesium.Entity | null>(null);
  const lastError = useRef(0);
  const [analysisTool, setAnalysisTool] = useState<AnalysisTool>('off');
  const [pointInspection, setPointInspection] = useState<PointInspection | null>(null);
  const [profile, setProfile] = useState<ProfilePoint[] | null>(null);
  const [profileStart, setProfileStart] = useState<{ longitude: number; latitude: number } | null>(null);
  const [toolNotice, setToolNotice] = useState('');

  useEffect(() => {
    if (!host.current) return;
    let viewer: Cesium.Viewer;
    let cancelled = false;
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
        requestRenderMode: false,
      });
    } catch (error) {
      onMapError(error instanceof Error ? error.message : 'The 3D scene could not be initialized in this browser.');
      return;
    }
    viewerRef.current = viewer;
    void createGlobalTerrainProvider().then((provider) => {
      if (cancelled || viewer.isDestroyed()) return;
      globalTerrainRef.current = provider;
      viewer.terrainProvider = provider;
      provider.errorEvent.addEventListener(() => {
        if (cancelled || viewer.isDestroyed() || viewer.terrainProvider !== provider) return;
        viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
        const now = Date.now();
        if (now - lastError.current >= 8000) {
          lastError.current = now;
          propsRef.current.onMapError('Open elevation tiles failed; using a smooth globe. Your uploaded DEM remains available for local analysis.');
        }
      });
    }).catch(() => {
      if (!cancelled && !viewer.isDestroyed()) {
        propsRef.current.onMapError('3D terrain could not be initialized; the uploaded DEM workflow remains available.');
      }
    });
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString(propsRef.current.theme === 'dark' ? '#101214' : '#e9efeb');
    viewer.scene.backgroundColor = Cesium.Color.fromCssColorString(propsRef.current.theme === 'dark' ? '#101214' : '#e9efeb');
    viewer.scene.globe.enableLighting = true;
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
    } catch {
      handleError();
    }

    return () => {
      cancelled = true;
      resizeObserver.disconnect();
      if (!viewer.isDestroyed()) viewer.destroy();
      viewerRef.current = null;
      globalTerrainRef.current = null;
      meshRef.current = null;
      imageryRef.current = null;
      profileLineRef.current = null;
    };
  }, [onMapError]);

  useEffect(() => {
    setAnalysisTool('off');
    setPointInspection(null);
    setProfile(null);
    setProfileStart(null);
    setToolNotice('');
    if (profileLineRef.current && viewerRef.current && !viewerRef.current.isDestroyed()) {
      viewerRef.current.entities.remove(profileLineRef.current);
      profileLineRef.current = null;
    }
  }, [analysis]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed() || analysisTool === 'off' || !analysis) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.canvas);
    handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      let worldPosition: Cesium.Cartesian3 | undefined;
      if (viewer.scene.pickPositionSupported) worldPosition = viewer.scene.pickPosition(event.position);
      worldPosition ??= viewer.camera.pickEllipsoid(event.position, viewer.scene.globe.ellipsoid) ?? undefined;
      if (!worldPosition) { setToolNotice('Click a visible point on the terrain.'); return; }
      const cartographic = Cesium.Cartographic.fromCartesian(worldPosition);
      const location = { longitude: Cesium.Math.toDegrees(cartographic.longitude), latitude: Cesium.Math.toDegrees(cartographic.latitude) };
      const cell = nearestGridCell(analysis, location.longitude, location.latitude);

      if (analysisTool === 'point') {
        if (!cell) {
          setPointInspection({ ...location, before: null, after: null, change: null, status: 'Outside DEM coverage' });
          setToolNotice('');
          return;
        }
        const before = sampleGrid(analysis.grid.before_elevation_m, cell.row, cell.col);
        const after = sampleGrid(analysis.grid.elevation_m, cell.row, cell.col);
        const change = hasPair ? sampleGrid(analysis.grid.change_m, cell.row, cell.col) : null;
        const threshold = analysis.metrics.min_change_threshold_m;
        const status = !hasPair ? (after === null ? 'NoData at this point' : 'Single DEM elevation')
          : change === null ? 'NoData / no common coverage'
            : change > threshold ? 'Potential cut · before higher'
              : change < -threshold ? 'Potential fill · after higher' : 'Within change threshold';
        setPointInspection({ ...location, before, after, change, status });
        setToolNotice('');
        return;
      }

      if (!cell) { setToolNotice('That point is outside the DEM. Click within the surface.'); return; }
      if (!profileStart) {
        setProfileStart(location);
        setToolNotice('Start point set. Click a second point to finish the profile.');
        return;
      }
      const start = Cesium.Cartographic.fromDegrees(profileStart.longitude, profileStart.latitude);
      const end = Cesium.Cartographic.fromDegrees(location.longitude, location.latitude);
      const geodesic = new Cesium.EllipsoidGeodesic(start, end);
      const horizontalDistance = geodesic.surfaceDistance;
      if (!Number.isFinite(horizontalDistance) || horizontalDistance < 1) {
        setToolNotice('Choose two points at least one metre apart.');
        return;
      }
      const coordinates = analysis.grid.coordinates;
      const cellDistances: number[] = [];
      if (coordinates[0]?.[0] && coordinates[0]?.[1]) {
        cellDistances.push(new Cesium.EllipsoidGeodesic(
          Cesium.Cartographic.fromDegrees(...coordinates[0][0]),
          Cesium.Cartographic.fromDegrees(...coordinates[0][1])).surfaceDistance);
      }
      if (coordinates[0]?.[0] && coordinates[1]?.[0]) {
        cellDistances.push(new Cesium.EllipsoidGeodesic(
          Cesium.Cartographic.fromDegrees(...coordinates[0][0]),
          Cesium.Cartographic.fromDegrees(...coordinates[1][0])).surfaceDistance);
      }
      const cellSize = Math.max(1, Math.min(...cellDistances.filter((distance) => distance > 0)));
      const sampleCount = Math.min(240, Math.max(2, Math.ceil(horizontalDistance / cellSize) + 1));
      const points: ProfilePoint[] = [];
      for (let index = 0; index < sampleCount; index += 1) {
        const fraction = index / (sampleCount - 1);
        const point = geodesic.interpolateUsingFraction(fraction);
        const longitude = Cesium.Math.toDegrees(point.longitude);
        const latitude = Cesium.Math.toDegrees(point.latitude);
        const sampleCell = nearestGridCell(analysis, longitude, latitude);
        points.push({
          distanceM: horizontalDistance * fraction, longitude, latitude,
          before: sampleCell ? sampleGrid(analysis.grid.before_elevation_m, sampleCell.row, sampleCell.col) : null,
          after: sampleCell ? sampleGrid(analysis.grid.elevation_m, sampleCell.row, sampleCell.col) : null,
        });
      }
      setProfile(points);
      setProfileStart(null);
      setToolNotice('Profile complete. Click again to start another line.');
      if (profileLineRef.current) viewer.entities.remove(profileLineRef.current);
      const linePositions = points.filter((point) => point.after !== null)
        .map((point) => Cesium.Cartesian3.fromDegrees(point.longitude, point.latitude, point.after! + 0.5));
      if (linePositions.length >= 2) profileLineRef.current = viewer.entities.add({
        polyline: {
          positions: linePositions,
          width: 3,
          material: Cesium.Color.fromCssColorString('#42d9e8') ?? Cesium.Color.CYAN,
        },
      });
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    return () => handler.destroy();
  }, [analysis, analysisTool, hasPair, profileStart]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    try {
      // Keep globe terrain and uploaded mesh as separate surfaces, but exaggerate
      // both with the same factor and DEM reference height so the map relief does
      // not appear vertically out of sync with the analysis surface.
      viewer.terrainProvider = globalTerrainRef.current ?? new Cesium.EllipsoidTerrainProvider();
      const referenceHeight = analysis ? elevationSamples(analysis, mode).min : 0;
      viewer.scene.verticalExaggeration = analysis ? exaggeration : 1;
      viewer.scene.verticalExaggerationRelativeHeight = referenceHeight;
      viewer.scene.globe.depthTestAgainstTerrain = !(analysis && showDem);
      viewer.scene.requestRender();
    } catch (error) {
      onMapError(error instanceof Error ? `Could not build 3D terrain context: ${error.message}` : 'Could not build 3D terrain context.');
      viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
    }
  }, [analysis, mode, exaggeration, showDem, onMapError]);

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
    if (!viewer || viewer.isDestroyed() || !focusCoordinate) return;
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(focusCoordinate.longitude, focusCoordinate.latitude, focusCoordinate.height),
      orientation: { heading: 0, pitch: Cesium.Math.toRadians(-48), roll: 0 },
      duration: 0.7,
    });
  }, [focusCoordinate]);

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
      viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString(theme === 'dark' ? '#101214' : '#e9efeb');
      viewer.scene.backgroundColor = Cesium.Color.fromCssColorString(theme === 'dark' ? '#101214' : '#e9efeb');
      imageryRef.current = viewer.imageryLayers.addImageryProvider(imageryProvider(baseLayer, theme, reportTileError));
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
  const clearProfile = () => {
    if (profileLineRef.current && viewerRef.current && !viewerRef.current.isDestroyed()) {
      viewerRef.current.entities.remove(profileLineRef.current);
      profileLineRef.current = null;
    }
    setProfile(null);
    setProfileStart(null);
    setToolNotice('');
  };
  const sharedElevationRange = analysis ? elevationSamples(analysis, mode) : null;
  const profileValues = profile?.flatMap((point) => hasPair ? [point.before, point.after] : [point.after])
    .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value)) ?? [];
  const profileMin = profileValues.length ? Math.min(...profileValues) : 0;
  const profileMax = profileValues.length ? Math.max(...profileValues) : 1;
  const verticalUnits = analysis ? elevationUnitLabel(analysis) : 'source units';

  return <div className="terrain-map-wrap" id="terrain-map-target">
    <div className="cesium-terrain-map" ref={host} aria-label="Interactive Cesium 3D elevation comparison scene. Use mouse or touch to pan, zoom, and rotate." role="region" tabIndex={0} />
    <div className="map-control-stack" aria-label={t('map_display_controls')}
      onPointerDown={(event) => event.stopPropagation()} onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}
      onMouseMove={(event) => event.stopPropagation()} onMouseUp={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()} onTouchMove={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
      <div className="terrain-map-toolbar" role="toolbar" aria-label="Terrain map tools">
        <Popover.Root open={openTool === 'map'} onOpenChange={(open) => setOpenTool(open ? 'map' : null)}>
          <Popover.Trigger asChild><Button className="terrain-tool-button" variant="outline" aria-label={t('basemap')} title={t('basemap')}><Layers3 size={15} /></Button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="terrain-tool-popover" side="right" align="start" sideOffset={10}>
            <div className="terrain-popover-heading">{t('basemap')}</div>
            <div className="terrain-popover-actions" role="group" aria-label={t('basemap')}>
              <Button variant={baseLayer === 'theme' ? 'primary' : 'outline'} aria-pressed={baseLayer === 'theme'} onClick={() => onBasemapChange('theme')}>{t('basemap_streets')}</Button>
              <Button variant={baseLayer === 'satellite' ? 'primary' : 'outline'} aria-pressed={baseLayer === 'satellite'} onClick={() => onBasemapChange('satellite')}>{t('basemap_satellite')}</Button>
            </div>
            <span className="map-theme-note">{t('basemap_streets_note')}</span>
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <Popover.Root open={openTool === 'view'} onOpenChange={(open) => setOpenTool(open ? 'view' : null)}>
          <Popover.Trigger asChild><Button className="terrain-tool-button" variant="outline" aria-label="View controls" title="View controls"><Compass size={15} /></Button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="terrain-tool-popover" side="right" align="start" sideOffset={10}>
            <div className="terrain-popover-heading">View controls</div>
            <div className="pitch-switch"><Button variant="outline" onClick={() => setPitch(-90)}>{t('top_view')}</Button><Button variant="outline" onClick={() => setPitch(-37)}>{t('three_d_view')}</Button></div>
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <Popover.Root open={openTool === 'surface'} onOpenChange={(open) => setOpenTool(open ? 'surface' : null)}>
          <Popover.Trigger asChild><Button className="terrain-tool-button" variant={openTool === 'surface' ? 'primary' : 'outline'}
            disabled={!analysis} aria-label="Surface display tools" title="Surface display tools"><Mountain size={15} /></Button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="terrain-tool-popover terrain-surface-popover" side="right" align="start" sideOffset={10}>
            <div className="terrain-popover-heading">Surface display</div>
            <p className="terrain-tool-card-description">Choose one visualization for the terrain mesh. Slope and hillshade use the After surface.</p>
            <div className="terrain-tool-mode-grid">
              {([{ mode: 'change', title: 'Cut / fill', description: 'Difference heatmap', disabled: !hasPair },
                { mode: 'after', title: 'After DEM', description: 'Elevation colors', disabled: !analysis },
                { mode: 'before', title: 'Before DEM', description: 'Earlier elevation', disabled: !hasPair },
                { mode: 'slope', title: 'Slope', description: 'Apparent angle', disabled: !analysis },
                { mode: 'hillshade', title: 'Hillshade', description: 'NW simulated light', disabled: !analysis}] as const).map((item) =>
                <button type="button" key={item.mode} className={`terrain-tool-mode-card${mode === item.mode ? ' active' : ''}`}
                  aria-pressed={mode === item.mode} disabled={item.disabled} onClick={() => {
                    onModeChange(item.mode); setOpenTool(null);
                  }}>
                  <b>{item.title}</b><small>{item.description}</small>
                </button>)}
            </div>
            {mode === 'slope' && <small className="terrain-region-caveat">Slope assumes compatible vertical and horizontal units; verify source metadata.</small>}
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <Popover.Root open={openTool === 'regions'} onOpenChange={(open) => setOpenTool(open ? 'regions' : null)}>
          <Popover.Trigger asChild><Button className="terrain-tool-button" variant={openTool === 'regions' ? 'primary' : 'outline'}
            disabled={!analysis || !hasPair || !analysis.regions || isDemo} aria-label="Candidate cut and fill regions"
            title="Candidate cut and fill regions"><MapPinned size={15} /></Button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="terrain-tool-popover terrain-region-popover" side="right" align="start" sideOffset={10}>
            <div className="terrain-popover-heading">Candidate regions · {candidateRegions.length} detected</div>
            <p className="terrain-tool-card-description">8-connected clusters on the compact preview grid. Adjacent features may merge; candidates are not surveyed boundaries.</p>
            <div className="terrain-region-filters">
              <label>Minimum area
                <select value={minRegionAreaHa} onChange={(event) => onMinRegionAreaChange(Number(event.target.value))}>
                  <option value={0}>No minimum</option><option value={0.01}>0.01 ha</option><option value={0.05}>0.05 ha</option>
                  <option value={0.1}>0.10 ha</option><option value={0.5}>0.50 ha</option><option value={1}>1.00 ha</option>
                </select>
              </label>
              <label>Min excess depth
                <span><input type="number" min="0" max="10" step="0.05" value={minRegionExcessDepth}
                  onChange={(event) => onMinRegionDepthChange(Number(event.target.value) || 0)} />
                  {analysis?.quality?.vertical_reference_verified ? 'm' : 'source units'}</span>
              </label>
            </div>
            {filteredRegions.length > 0 ? <ol className="terrain-region-list">
              {filteredRegions.map((region) => <li key={region.id} className={region.kind}>
                <div className="terrain-region-head"><b>{region.kind === 'cut' ? 'Potential cut' : 'Potential fill'} · {region.id.slice(-3)}</b>
                  <span>{(region.area_m2 / 10000).toFixed(2)} ha</span></div>
                <div className="terrain-region-stats"><span>Volume* <b>{region.volume_m3.toLocaleString('en-IN', { maximumFractionDigits: 0 })} m³</b></span>
                  <span>Mean / max excess <b>{region.mean_excess_depth.toFixed(2)} / {region.max_excess_depth.toFixed(2)}</b></span></div>
                <div className="terrain-region-head"><small>{region.center.latitude.toFixed(4)}° N, {region.center.longitude.toFixed(4)}° E</small>
                  <Button variant="outline" onClick={() => { onFocusRegion(region); setOpenTool(null); }}>Focus</Button></div>
              </li>)}
            </ol> : <p className="terrain-region-empty">No zones meet these filters.</p>}
            <small className="terrain-region-caveat">*Threshold-adjusted screening estimate. Confirm units, datum and co-registration; not a verified volume.</small>
            {matchingRegionCount > filteredRegions.length && <small className="terrain-region-caveat">Showing {filteredRegions.length} of {matchingRegionCount} matching zones by volume.</small>}
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <Button className="terrain-tool-button" variant={analysisTool === 'point' ? 'primary' : 'outline'}
          disabled={!analysis || !showDem} aria-pressed={analysisTool === 'point'} title="Inspect a DEM point"
          aria-label="Inspect a DEM point" onClick={() => {
            setAnalysisTool(analysisTool === 'point' ? 'off' : 'point');
            setProfileStart(null); setPointInspection(null);
            setToolNotice(analysisTool === 'point' ? '' : 'Click a point on the DEM to inspect its values.');
          }}><Crosshair size={15} /></Button>
        <Button className="terrain-tool-button" variant={analysisTool === 'profile' ? 'primary' : 'outline'}
          disabled={!analysis || !showDem} aria-pressed={analysisTool === 'profile'} title="Draw an elevation profile"
          aria-label="Draw an elevation profile" onClick={() => {
            setAnalysisTool(analysisTool === 'profile' ? 'off' : 'profile');
            setPointInspection(null); setProfileStart(null);
            setToolNotice(analysisTool === 'profile' ? '' : 'Click a start point, then an end point on the DEM.');
          }}><Activity size={15} /></Button>
      </div>
    </div>
    {analysis && showDem && <div className="terrain-interpretation-stack" aria-label="Terrain legend and inspection tools"
      onPointerDown={(event) => event.stopPropagation()} onPointerUp={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()} onMouseUp={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
      <section className="terrain-legend" aria-live="polite">
        {mode === 'change' && hasPair ? <>
          <b>Change heatmap · Before − After</b>
          <p>Before − After: positive = potential cut; negative = potential fill. Changes within the applied {analysis.metrics.min_change_threshold_m.toFixed(2)} {verticalUnits} threshold are neutral.</p>
          <div className="terrain-legend-group"><span>Potential cut · before higher</span><div className="terrain-legend-steps">
            {CUT.map((color, index) => <div key={color}><i style={{ backgroundColor: color }} /><small>{['0–<1', '1–<3', '3–<7', '≥7'][index]}</small></div>)}
          </div></div>
          <div className="terrain-legend-group"><span>Potential fill · after higher</span><div className="terrain-legend-steps">
            {FILL.map((color, index) => <div key={color}><i style={{ backgroundColor: color }} /><small>{['0–<1', '1–<3', '3–<7', '≥7'][index]}</small></div>)}
          </div></div>
          <div className="terrain-legend-foot"><i className="terrain-legend-neutral" />Within threshold <i className="terrain-legend-nodata" />NoData</div>
          <small className="terrain-legend-caveat">Color bands show amount beyond the threshold ({verticalUnits}). Verify vertical reference and co-registration; change is preliminary.</small>
        </> : mode === 'slope' ? <>
          <b>Apparent slope · After surface</b>
          <p>Angle derived from neighboring elevation samples; color classes are in degrees.</p>
          <div className="terrain-elevation-ramp" style={{ background: `linear-gradient(90deg, ${SLOPE_RAMP.join(', ')})` }} />
          <div className="terrain-ramp-labels"><span>0°</span><span>40°+</span></div>
          <small className="terrain-legend-caveat">Slope assumes elevation units are compatible with the projected metre grid. Verify vertical units and datum; values are screening estimates.</small>
        </> : mode === 'hillshade' ? <>
          <b>Hillshade · After surface</b>
          <p>Grayscale relief under simulated northwest light (315° azimuth, 45° altitude).</p>
          <div className="terrain-elevation-ramp" style={{ background: 'linear-gradient(90deg, #000000, #ffffff)' }} />
          <div className="terrain-ramp-labels"><span>Shadow</span><span>Lit</span></div>
          <small className="terrain-legend-caveat">Display-only shading; it does not alter elevations or indicate extraction.</small>
        </> : <>
          <b>{mode === 'before' ? 'Before surface' : 'After surface'} · elevation</b>
          <p>Color shows raster elevation, not change. Before and After share this scale.</p>
          <div className="terrain-elevation-ramp" style={{ background: `linear-gradient(90deg, ${ELEVATION.join(', ')})` }} />
          <div className="terrain-ramp-labels"><span>{sharedElevationRange?.min.toFixed(1)} {verticalUnits}</span><span>{sharedElevationRange?.max.toFixed(1)} {verticalUnits}</span></div>
          <small className="terrain-legend-caveat">Verify source vertical units and datum before interpreting heights.</small>
        </>}
      </section>

      {toolNotice && <div className="terrain-tool-notice" role="status">{toolNotice}</div>}
      {pointInspection && <section className="terrain-inspection-card" aria-live="polite">
        <div className="terrain-analysis-card-heading"><b>Point inspection</b><Button variant="outline" aria-label="Close point inspection" onClick={() => setPointInspection(null)}>×</Button></div>
        <span className="terrain-inspection-coords">{pointInspection.latitude.toFixed(5)}° N, {pointInspection.longitude.toFixed(5)}° E</span>
        <b>{pointInspection.status}</b>
        {hasPair ? <div className="terrain-inspection-values">
          <span>Before <b>{pointInspection.before === null ? 'NoData' : `${pointInspection.before.toFixed(2)} ${verticalUnits}`}</b></span>
          <span>After <b>{pointInspection.after === null ? 'NoData' : `${pointInspection.after.toFixed(2)} ${verticalUnits}`}</b></span>
          <span>Before − After <b>{pointInspection.change === null ? '—' : `${pointInspection.change > 0 ? '+' : ''}${pointInspection.change.toFixed(2)} ${verticalUnits}`}</b></span>
        </div> : <span>Elevation: {pointInspection.after === null ? 'NoData' : `${pointInspection.after.toFixed(2)} ${verticalUnits}`}</span>}
        {hasPair && <small>Positive difference indicates potential cut; negative indicates potential fill. Thresholded change is preliminary.</small>}
      </section>}
      {profile && <section className="terrain-profile-card" aria-live="polite">
        <div className="terrain-analysis-card-heading"><b>Elevation cross-section</b><Button variant="outline" aria-label="Clear profile" onClick={clearProfile}><RotateCcw size={13} /></Button></div>
        <svg viewBox="0 0 320 110" role="img" aria-label={hasPair ? 'Before and after elevation profile chart' : 'Elevation profile chart'}>
          <path d="M28 8V90H314" className="terrain-profile-axis" />
          <text x="2" y="13">{profileMax.toFixed(0)}</text><text x="2" y="89">{profileMin.toFixed(0)}</text>
          {hasPair && <path d={profilePath(profile, 'before', profileMin, profileMax)} className="terrain-profile-before" />}
          <path d={profilePath(profile, 'after', profileMin, profileMax)} className="terrain-profile-after" />
          <text x="28" y="105">0 m</text><text x="265" y="105">{((profile.at(-1)?.distanceM ?? 0) / 1000).toFixed(2)} km</text>
        </svg>
        <div className="terrain-profile-legend">{hasPair && <span><i className="profile-before-key" />Before</span>}<span><i className="profile-after-key" />{hasPair ? 'After' : 'Elevation'}</span></div>
        <small>{profile.length} samples · NoData gaps are left blank · {verticalUnits}</small>
      </section>}
    </div>}
    {isDemo && <span className="map-demo-tag">Illustrative synthetic DEM</span>}
  </div>;
}
