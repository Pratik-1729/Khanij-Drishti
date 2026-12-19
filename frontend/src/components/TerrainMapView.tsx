import { useEffect, useRef } from 'react';
import maplibregl, { type CustomLayerInterface, type Map as MLMap, type CustomRenderMethodInput } from 'maplibre-gl';
import * as THREE from 'three';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { SurfaceMode, TerrainAnalysis } from './TerrainWorkbench';

const DEM_TILEJSON = import.meta.env.VITE_TERRAIN_DEM_TILEJSON
  ?? 'https://demotiles.maplibre.org/terrain-tiles/tiles.json';
const DEM_ENCODING = import.meta.env.VITE_TERRAIN_DEM_ENCODING === 'terrarium' ? 'terrarium' : 'mapbox';

type BaseLayer = 'satellite' | 'streets';

interface Props {
  analysis: TerrainAnalysis;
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

function geoBounds(analysis: TerrainAnalysis): [[number, number], [number, number]] | null {
  const coordinates = analysis.grid.coordinates.flat().filter((point) => point && Number.isFinite(point[0]) && Number.isFinite(point[1]));
  if (!coordinates.length) return null;
  const longitudes = coordinates.map((point) => point[0]);
  const latitudes = coordinates.map((point) => point[1]);
  return [[Math.min(...longitudes), Math.min(...latitudes)], [Math.max(...longitudes), Math.max(...latitudes)]];
}

function sceneCenter(analysis: TerrainAnalysis): [number, number] {
  const bounds = geoBounds(analysis);
  if (!bounds) return [79.63, 21.105];
  return [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2];
}

function terrainColor(mode: SurfaceMode, grid: TerrainAnalysis['grid'], row: number, col: number,
  elevationMin: number, elevationMax: number): THREE.Color {
  if (mode === 'change') {
    const cut = grid.removed_m[row][col] ?? 0;
    const fill = grid.fill_m[row][col] ?? 0;
    if (fill > 0.1) return new THREE.Color('#2367a5').lerp(new THREE.Color('#7ed8e8'), Math.min(fill / 5, 1));
    if (cut <= 0.1) return new THREE.Color('#73958a');
    if (cut < 2) return new THREE.Color('#e9d66a').lerp(new THREE.Color('#f1a352'), cut / 2);
    return new THREE.Color('#f1a352').lerp(new THREE.Color('#c84436'), Math.min((cut - 2) / 8, 1));
  }

  const surface = mode === 'before' ? grid.before_elevation_m : grid.elevation_m;
  const value = surface[row][col] ?? elevationMin;
  const range = Math.max(elevationMax - elevationMin, 1);
  const amount = THREE.MathUtils.clamp((value - elevationMin) / range, 0, 1);
  if (amount < 0.45) return new THREE.Color('#406e5c').lerp(new THREE.Color('#a3a66f'), amount / 0.45);
  return new THREE.Color('#a3a66f').lerp(new THREE.Color('#ddd0b0'), (amount - 0.45) / 0.55);
}

function makeTerrainLayer(analysis: TerrainAnalysis, mode: SurfaceMode, exaggeration: number, opacity: number): CustomLayerInterface {
  let renderer: THREE.WebGLRenderer | null = null;
  let meshGeometry: THREE.BufferGeometry | null = null;
  let boundaryGeometry: THREE.BufferGeometry | null = null;
  let scene: THREE.Scene | null = null;
  const camera = new THREE.Camera();
  const modelMatrix = new THREE.Matrix4();
  const { grid } = analysis;
  const surface = mode === 'before' ? grid.before_elevation_m : grid.elevation_m;
  const validElevations = surface.flat().filter((value): value is number => value !== null && Number.isFinite(value));
  const elevationMin = Math.min(...validElevations);
  const elevationMax = Math.max(...validElevations);
  const baseElevation = elevationMin;
  const center = sceneCenter(analysis);
  const origin = maplibregl.MercatorCoordinate.fromLngLat(center, baseElevation);
  const mercatorScale = origin.meterInMercatorCoordinateUnits();

  return {
    id: 'dem-threejs-surface',
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      const width = grid.width;
      const height = grid.height;
      const coordinates = grid.coordinates;
      if (!coordinates) return;
      const positions = new Float32Array(width * height * 3);
      const colors = new Float32Array(width * height * 3);
      const indices: number[] = [];
      const outline: THREE.Vector3[] = [];

      for (let row = 0; row < height; row += 1) {
        for (let col = 0; col < width; col += 1) {
          const index = row * width + col;
          const ll = coordinates[row]?.[col];
          const zValue = surface[row]?.[col];
          const elevation = zValue ?? baseElevation;
          if (ll && zValue !== null && zValue !== undefined) {
            const projected = maplibregl.MercatorCoordinate.fromLngLat(ll, 0);
            const east = (projected.x - origin.x) / mercatorScale;
            const north = -(projected.y - origin.y) / mercatorScale;
            positions[index * 3] = east;
            positions[index * 3 + 1] = (elevation - baseElevation) * exaggeration;
            positions[index * 3 + 2] = north;
            const color = terrainColor(mode, grid, row, col, elevationMin, elevationMax);
            colors[index * 3] = color.r;
            colors[index * 3 + 1] = color.g;
            colors[index * 3 + 2] = color.b;
          }
          if (row < height - 1 && col < width - 1) {
            const a = index, b = index + 1, c = index + width, d = index + width + 1;
            if ([surface[row]?.[col], surface[row]?.[col + 1], surface[row + 1]?.[col], surface[row + 1]?.[col + 1]]
              .every((value) => value !== null && value !== undefined)) {
              indices.push(a, c, b, b, c, d);
            }
          }
        }
      }

      const perimeter: number[][] = [];
      for (let col = 0; col < width; col += 1) perimeter.push([0, col]);
      for (let row = 1; row < height; row += 1) perimeter.push([row, width - 1]);
      for (let col = width - 2; col >= 0; col -= 1) perimeter.push([height - 1, col]);
      for (let row = height - 2; row > 0; row -= 1) perimeter.push([row, 0]);
      for (const [row, col] of perimeter) {
        const index = row * width + col;
        outline.push(new THREE.Vector3(positions[index * 3], positions[index * 3 + 1] + 0.2, positions[index * 3 + 2]));
      }

      meshGeometry = new THREE.BufferGeometry();
      meshGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      meshGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      meshGeometry.setIndex(indices);
      meshGeometry.computeVertexNormals();
      const mesh = new THREE.Mesh(meshGeometry, new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthWrite: opacity > 0.95,
      }));
      mesh.name = 'DEM comparison surface';
      scene = new THREE.Scene();
      scene.add(mesh);
      if (outline.length > 2) {
        boundaryGeometry = new THREE.BufferGeometry().setFromPoints(outline);
        scene.add(new THREE.LineLoop(boundaryGeometry,
          new THREE.LineBasicMaterial({ color: '#006b8f', transparent: true, opacity: 0.95 })));
      }

      // Convert local east/up/north metres to MapLibre's mercator x/south/z coordinates.
      modelMatrix.set(
        mercatorScale, 0, 0, origin.x,
        0, 0, -mercatorScale, origin.y,
        0, mercatorScale, 0, origin.z,
        0, 0, 0, 1,
      );
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true, alpha: true });
      renderer.autoClear = false;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    },
    render(_gl, args: CustomRenderMethodInput) {
      if (!renderer || !scene) return;
      camera.projectionMatrix.fromArray(args.modelViewProjectionMatrix).multiply(modelMatrix);
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      camera.matrixWorld.identity();
      camera.matrixWorldInverse.identity();
      renderer.resetState();
      renderer.render(scene, camera);
      renderer.resetState();
    },
    onRemove() {
      meshGeometry?.dispose();
      boundaryGeometry?.dispose();
      scene?.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.LineLoop) {
          if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
          else object.material.dispose();
        }
      });
      renderer?.dispose();
      renderer = null;
      scene = null;
    },
  };
}

export function TerrainMapView({ analysis, mode, exaggeration, opacity, baseLayer, showDem,
  isDemo, onBasemapChange, onShowDemChange, onOpacityChange, onMapError }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const loadedRef = useRef(false);
  const propsRef = useRef({ analysis, mode, exaggeration, opacity, baseLayer, showDem, isDemo, onMapError });
  propsRef.current = { analysis, mode, exaggeration, opacity, baseLayer, showDem, isDemo, onMapError };

  useEffect(() => {
    if (!host.current) return;
    const map = new maplibregl.Map({
      container: host.current,
      center: sceneCenter(analysis),
      zoom: 12.7,
      pitch: 61,
      bearing: -18,
      maxPitch: 78,
      minZoom: 5,
      maxZoom: 19,
      style: {
        version: 8,
        sources: {
          streets: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256,
            attribution: '© OpenStreetMap contributors' },
          satellite: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256, maxzoom: 18, attribution: 'Imagery © Esri' },
          terrainDem: { type: 'raster-dem', url: DEM_TILEJSON, tileSize: 256, maxzoom: 14, encoding: DEM_ENCODING },
        },
        layers: [
          { id: 'streets-base', type: 'raster', source: 'streets', layout: { visibility: 'none' } },
          { id: 'satellite-base', type: 'raster', source: 'satellite' },
        ],
      },
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 120 }), 'bottom-left');
    mapRef.current = map;
    map.on('load', () => {
      loadedRef.current = true;
      try { map.setTerrain({ source: 'terrainDem', exaggeration: 1.15 }); }
      catch { propsRef.current.onMapError('3D basemap terrain is unavailable; the DEM overlay remains active.'); }
      const current = propsRef.current;
      if (current.showDem) map.addLayer(makeTerrainLayer(current.analysis, current.mode, current.exaggeration, current.opacity));
      map.setLayoutProperty('streets-base', 'visibility', current.baseLayer === 'streets' ? 'visible' : 'none');
      map.setLayoutProperty('satellite-base', 'visibility', current.baseLayer === 'satellite' ? 'visible' : 'none');
    });
    map.on('error', (event) => {
      const message = event.error?.message ?? '';
      if (/terrain|dem|tiles\.json/i.test(message)) propsRef.current.onMapError('The terrain basemap could not be loaded. Configure a DEM tile source or continue with the surface overlay.');
    });

    return () => {
      loadedRef.current = false;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    if (map.getLayer('dem-threejs-surface')) map.removeLayer('dem-threejs-surface');
    if (showDem) map.addLayer(makeTerrainLayer(analysis, mode, exaggeration, opacity));
  }, [analysis, mode, exaggeration, opacity, showDem]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    map.setLayoutProperty('streets-base', 'visibility', baseLayer === 'streets' ? 'visible' : 'none');
    map.setLayoutProperty('satellite-base', 'visibility', baseLayer === 'satellite' ? 'visible' : 'none');
  }, [baseLayer]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const bounds = geoBounds(analysis);
    if (bounds) map.fitBounds(bounds, { padding: 90, duration: 1000, pitch: 61, bearing: -18 });
  }, [analysis]);

  const setPitch = (pitch: number) => mapRef.current?.easeTo({ pitch, duration: 500 });

  return <div className="terrain-map-wrap" id="terrain-map-target">
    <div className="terrain-map" ref={host} aria-label="Interactive 3D geospatial comparison map. Use the map controls to pan, zoom, rotate, and change the basemap." role="region" tabIndex={0} />
    <div className="map-control-stack" aria-label="Map display controls">
      <div className="map-control-label">Basemap</div>
      <div className="base-switch">
        <button className={baseLayer === 'satellite' ? 'active' : ''} onClick={() => onBasemapChange('satellite')}>Satellite</button>
        <button className={baseLayer === 'streets' ? 'active' : ''} onClick={() => onBasemapChange('streets')}>Street</button>
      </div>
      <label className="map-toggle"><input type="checkbox" checked={showDem} onChange={(event) => onShowDemChange(event.target.checked)} /> DEM overlay</label>
      <div className="pitch-switch">
        <button onClick={() => setPitch(0)}>2D</button>
        <button onClick={() => setPitch(61)}>3D</button>
      </div>
      <label className="map-opacity">Overlay opacity <input aria-label="Overlay opacity" type="range" min="0.25" max="1" step="0.05" value={opacity} onChange={(event) => onOpacityChange(Number(event.target.value))} /></label>
    </div>
    {isDemo && <span className="map-demo-tag">Illustrative synthetic DEM</span>}
    <div className="map-legend">
      <strong>{mode === 'change' ? 'Surface change' : mode === 'before' ? 'Before survey' : 'After survey'}</strong>
      {mode === 'change' ? <><span><i className="legend-cut" />Potential cut</span><span><i className="legend-fill" />Potential fill</span></> : <span>Elevation surface · metres</span>}
    </div>
  </div>;
}
