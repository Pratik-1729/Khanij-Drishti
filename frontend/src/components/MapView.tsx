import { useEffect, useRef } from 'react';
import * as Cesium from 'cesium';
import { LocateFixed, Minus, Plus, Rotate3D } from 'lucide-react';
import { Button } from './ui/Button';
import { createGlobalTerrainProvider, createSatelliteImageryProvider } from '../mapProviders';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type { FeatureCollection, MultiPolygon, Point, Polygon } from 'geojson';
import { fileUrl, type AlertProps, type AoiProps, type Layer, type PermitProps } from '../api';
import { STATUS_COLOR } from '../format';

export type Basemap = 'theme' | 'satellite';
export type MapTheme = 'light' | 'dark';
export interface LayerToggles { aois: boolean; permits: boolean; alerts: boolean }

interface Props {
  aois: FeatureCollection<Polygon, AoiProps> | null;
  permits: FeatureCollection<MultiPolygon, PermitProps> | null;
  alerts: FeatureCollection<Point, AlertProps> | null;
  imagery: Layer | null;
  basemap: Basemap;
  theme: MapTheme;
  toggles: LayerToggles;
  selectedAlertId: string | null;
  selectedAoi: string | null;
  onSelectAlert: (id: string) => void;
  onSelectAoi: (id: string) => void;
  onMapError: (message: string) => void;
}

const INDIA: [number, number, number, number] = [68, 7, 97.5, 35.5];

function baseProvider(base: Basemap, theme: MapTheme, onError?: () => void) {
  if (base === 'satellite') return createSatelliteImageryProvider(onError);
  return new Cesium.UrlTemplateImageryProvider({
    url: theme === 'dark'
      ? 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'
      : 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    credit: 'Basemap © Esri',
    maximumLevel: 19,
  });
}

function darkReferenceProvider() {
  return new Cesium.UrlTemplateImageryProvider({
    url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    credit: 'Labels © Esri',
    maximumLevel: 19,
  });
}

function removeEntities(viewer: Cesium.Viewer, prefixes: string[]) {
  const remove = viewer.entities.values.filter((entity) => prefixes.some((prefix) => String(entity.id).startsWith(prefix)));
  remove.forEach((entity) => viewer.entities.remove(entity));
}

export function MapView(p: Props) {
  const container = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const imageryRef = useRef<Cesium.ImageryLayer | null>(null);
  const darkReferenceRef = useRef<Cesium.ImageryLayer | null>(null);
  const selectedImageryRef = useRef<Cesium.ImageryLayer | null>(null);
  const handlers = useRef(p);
  handlers.current = p;
  const lastError = useRef(0);

  useEffect(() => {
    if (!container.current) return;
    let viewer: Cesium.Viewer;
    const onTileError = () => {
      const now = Date.now();
      if (now - lastError.current < 8000) return;
      lastError.current = now;
      handlers.current.onMapError('Map imagery or terrain is unavailable. Map overlays remain usable; check the network or switch basemaps.');
    };
    const globalTerrain = createGlobalTerrainProvider(() => {
      if (viewerRef.current && !viewerRef.current.isDestroyed() && viewerRef.current.terrainProvider === globalTerrain) {
        viewerRef.current.terrainProvider = new Cesium.EllipsoidTerrainProvider();
      }
      onTileError();
    });
    try {
      viewer = new Cesium.Viewer(container.current, {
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
        skyBox: false,
        skyAtmosphere: false,
        requestRenderMode: false,
      });
    } catch (error) {
      p.onMapError(error instanceof Error ? error.message : 'The interactive map could not be initialized.');
      return;
    }
    viewerRef.current = viewer;
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString(handlers.current.theme === 'dark' ? '#101214' : '#e9efeb');
    viewer.scene.backgroundColor = Cesium.Color.fromCssColorString(handlers.current.theme === 'dark' ? '#101214' : '#e9efeb');
    viewer.scene.globe.enableLighting = false;
    viewer.scene.globe.showGroundAtmosphere = false;
    viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, 1.5);
    imageryRef.current = viewer.imageryLayers.addImageryProvider(baseProvider(handlers.current.basemap, handlers.current.theme, onTileError));
    if (handlers.current.basemap === 'theme' && handlers.current.theme === 'dark') {
      darkReferenceRef.current = viewer.imageryLayers.addImageryProvider(darkReferenceProvider());
    }

    const resizeObserver = new ResizeObserver(() => viewer.resize());
    resizeObserver.observe(container.current);
    const click = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    click.setInputAction((movement: { position: Cesium.Cartesian2 }) => {
      const picked = viewer.scene.pick(movement.position);
      const entityId = picked?.id?.id ?? picked?.id;
      if (typeof entityId !== 'string') return;
      if (entityId.startsWith('alert:')) handlers.current.onSelectAlert(entityId.slice(6));
      if (entityId.startsWith('aoi:')) handlers.current.onSelectAoi(entityId.slice(4));
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    viewer.camera.setView({ destination: Cesium.Rectangle.fromDegrees(...INDIA) });
    return () => {
      resizeObserver.disconnect();
      click.destroy();
      if (!viewer.isDestroyed()) viewer.destroy();
      viewerRef.current = null;
      imageryRef.current = null;
      darkReferenceRef.current = null;
      selectedImageryRef.current = null;
    };
  }, [p.onMapError]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    if (imageryRef.current) viewer.imageryLayers.remove(imageryRef.current, true);
    if (darkReferenceRef.current) viewer.imageryLayers.remove(darkReferenceRef.current, true);
    darkReferenceRef.current = null;
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString(p.theme === 'dark' ? '#101214' : '#e9efeb');
    viewer.scene.backgroundColor = Cesium.Color.fromCssColorString(p.theme === 'dark' ? '#101214' : '#e9efeb');
    imageryRef.current = viewer.imageryLayers.addImageryProvider(baseProvider(p.basemap, p.theme, () => {
      const now = Date.now();
      if (now - lastError.current < 8000) return;
      lastError.current = now;
      p.onMapError('Map imagery is unavailable. Map overlays remain usable; check the network or switch basemaps.');
    }));
    if (p.basemap === 'theme' && p.theme === 'dark') {
      darkReferenceRef.current = viewer.imageryLayers.addImageryProvider(darkReferenceProvider());
    }
  }, [p.basemap, p.theme, p.onMapError]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    if (selectedImageryRef.current) viewer.imageryLayers.remove(selectedImageryRef.current, true);
    selectedImageryRef.current = null;
    const layer = p.imagery;
    if (!layer?.bounds) return;
    const [west, south, east, north] = layer.bounds;
    const provider = new Cesium.SingleTileImageryProvider({
      url: fileUrl(layer.url),
      rectangle: Cesium.Rectangle.fromDegrees(west, south, east, north),
    });
    selectedImageryRef.current = viewer.imageryLayers.addImageryProvider(provider);
    selectedImageryRef.current.alpha = 0.82;
    provider.errorEvent.addEventListener(() => p.onMapError('The selected image layer could not be loaded. Try another acquisition or check the API file service.'));
  }, [p.imagery, p.onMapError]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    removeEntities(viewer, ['aoi:', 'permit:', 'alert:']);
    const bounds: number[] = [];
    if (p.aois && p.toggles.aois) {
      for (const feature of p.aois.features) {
        const ring = feature.geometry.coordinates[0];
        const positions = Cesium.Cartesian3.fromDegreesArray(ring.flat());
        const id = feature.properties.aoi_id;
        const color = p.selectedAoi === id ? Cesium.Color.fromCssColorString('#f59e0b') : Cesium.Color.fromCssColorString('#2876d1');
        viewer.entities.add({
          id: `aoi:${id}`,
          name: `${feature.properties.district} · ${feature.properties.commodity}`,
          polygon: { hierarchy: positions, material: color.withAlpha(0.2), outline: true, outlineColor: color, outlineWidth: 2, height: 0 },
          properties: { kind: 'aoi', id },
        });
        for (const point of ring) bounds.push(point[0], point[1]);
      }
    }
    if (p.permits && p.toggles.permits) {
      for (const feature of p.permits.features) {
        feature.geometry.coordinates.forEach((polygon, polygonIndex) => {
          const ring = polygon[0];
          viewer.entities.add({
            id: `permit:${feature.properties.permit_id}:${polygonIndex}`,
            name: `Permit ${feature.properties.permit_id}`,
            polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(ring.flat()), material: Cesium.Color.fromCssColorString('#16a34a').withAlpha(0.16), outline: true, outlineColor: Cesium.Color.fromCssColorString('#15803d'), outlineWidth: 1, height: 0 },
          });
          for (const point of ring) bounds.push(point[0], point[1]);
        });
      }
    }
    if (p.alerts && p.toggles.alerts) {
      for (const feature of p.alerts.features) {
        const [lon, lat] = feature.geometry.coordinates;
        const alert = feature.properties;
        const colorKey = alert.status.toLowerCase().includes('issued') ? 'issued' : alert.status.toLowerCase().includes('verif') ? 'pending' : 'review';
        const color = Cesium.Color.fromCssColorString(STATUS_COLOR[colorKey]);
        const selected = alert.alert_id === p.selectedAlertId;
        viewer.entities.add({
          id: `alert:${alert.alert_id}`,
          name: `${alert.alert_id} · ${alert.district}`,
          position: Cesium.Cartesian3.fromDegrees(lon, lat, 20),
          point: { pixelSize: selected ? 16 : 11, color, outlineColor: Cesium.Color.WHITE, outlineWidth: 2, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND },
          label: selected ? { text: alert.alert_id, font: '12px sans-serif', pixelOffset: new Cesium.Cartesian2(0, -20), fillColor: Cesium.Color.WHITE, outlineColor: Cesium.Color.BLACK, outlineWidth: 3, style: Cesium.LabelStyle.FILL_AND_OUTLINE } : undefined,
          properties: { kind: 'alert', id: alert.alert_id },
        });
        bounds.push(lon, lat);
      }
    }

    const selectedFeature = p.alerts?.features.find((item) => item.properties.alert_id === p.selectedAlertId);
    if (selectedFeature) {
      const [lon, lat] = selectedFeature.geometry.coordinates;
      viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lon, lat, 18_000), duration: 0.8 });
    } else if (p.selectedAoi && p.aois) {
      const selected = p.aois.features.find((feature) => feature.properties.aoi_id === p.selectedAoi);
      if (selected) {
        const ring = selected.geometry.coordinates[0];
        const xs = ring.map((point) => point[0]), ys = ring.map((point) => point[1]);
        viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)), duration: 0.8 });
      }
    } else if (bounds.length) {
      const xs = bounds.filter((_, index) => index % 2 === 0), ys = bounds.filter((_, index) => index % 2 === 1);
      viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)), duration: 0.7 });
    }
  }, [p.aois, p.permits, p.alerts, p.selectedAlertId, p.selectedAoi, p.toggles]);

  const zoom = (direction: 'in' | 'out') => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    const amount = Math.max(500, viewer.camera.positionCartographic.height * 0.3);
    viewer.camera[direction === 'in' ? 'zoomIn' : 'zoomOut'](amount);
  };
  const toggleTilt = () => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    const camera = viewer.camera;
    camera.flyTo({
      destination: camera.positionWC,
      orientation: { heading: camera.heading, pitch: camera.pitch > -Math.PI / 3 ? -Math.PI / 2 : -Math.PI / 4, roll: 0 },
      duration: 0.45,
    });
  };
  const resetView = () => viewerRef.current?.camera.flyTo({
    destination: Cesium.Rectangle.fromDegrees(...INDIA),
    orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
    duration: 0.65,
  });

  return <div className="map cesium-operations-shell" role="region" aria-label="Interactive operations map with alert and permit overlays">
    <div ref={container} className="cesium-operations-map" tabIndex={0} />
    <div className="map-nav-controls" role="toolbar" aria-label="Map navigation"
      onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()}>
      <Button variant="outline" aria-label="Zoom in" title="Zoom in" onClick={() => zoom('in')}><Plus size={17} /></Button>
      <Button variant="outline" aria-label="Zoom out" title="Zoom out" onClick={() => zoom('out')}><Minus size={17} /></Button>
      <Button variant="outline" aria-label="Tilt 3D view" title="Tilt 3D view" onClick={toggleTilt}><Rotate3D size={17} /></Button>
      <Button variant="outline" aria-label="Reset view to India" title="Reset view to India" onClick={resetView}><LocateFixed size={17} /></Button>
    </div>
  </div>;
}
