import { useEffect, useRef } from 'react';
import maplibregl, { type GeoJSONSource, type Map as MLMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { FeatureCollection, MultiPolygon, Point, Polygon } from 'geojson';
import { fileUrl, type AlertProps, type AoiProps, type Layer, type PermitProps } from '../api';
import { STATUS_COLOR } from '../format';

export type Basemap = 'streets' | 'satellite';
export interface LayerToggles { aois: boolean; permits: boolean; alerts: boolean }

interface Props {
  aois: FeatureCollection<Polygon, AoiProps> | null;
  permits: FeatureCollection<MultiPolygon, PermitProps> | null;
  alerts: FeatureCollection<Point, AlertProps> | null;
  imagery: Layer | null;
  basemap: Basemap;
  toggles: LayerToggles;
  selectedAlertId: string | null;
  selectedAoi: string | null;
  onSelectAlert: (id: string) => void;
  onSelectAoi: (id: string) => void;
  onMapError: (message: string) => void;
}

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };
const INDIA: [number, number, number, number] = [68, 7, 97.5, 35.5];

// Status colours drive the alert circles; keep in sync with format.ts.
const statusColor: maplibregl.ExpressionSpecification = [
  'case',
  ['in', 'notice issued', ['get', 'status']], STATUS_COLOR.issued,
  ['in', 'verified', ['get', 'status']], STATUS_COLOR.pending,
  STATUS_COLOR.review,
];

export function MapView(p: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const ready = useRef(false);
  const pending = useRef<((m: MLMap) => void)[]>([]);
  const handlers = useRef(p);
  handlers.current = p;

  // Create the map once and track container-size changes caused by the split pane.
  useEffect(() => {
    const mapContainer = container.current;
    if (!mapContainer) return;
    const map = new maplibregl.Map({
      container: mapContainer,
      bounds: INDIA,
      style: {
        version: 8,
        glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
        sources: {
          streets: { type: 'raster', tileSize: 256, maxzoom: 19,
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], attribution: '© OpenStreetMap contributors' },
          satellite: { type: 'raster', tileSize: 256, maxzoom: 18,
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
            attribution: 'Imagery © Esri' },
        },
        layers: [
          { id: 'streets', type: 'raster', source: 'streets' },
          { id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility: 'none' } },
        ],
      },
    });
    map.addControl(new maplibregl.NavigationControl(), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
    mapRef.current = map;
    const resizeObserver = new ResizeObserver(() => map.resize());
    resizeObserver.observe(mapContainer);
    requestAnimationFrame(() => map.resize());
    map.on('error', () => {
      handlers.current.onMapError('Map tiles or a map resource could not be loaded. Check the basemap provider and network; AOI and alert records remain available in the queue.');
    });

    map.on('load', () => {
      map.addSource('aois', { type: 'geojson', data: EMPTY });
      map.addSource('permits', { type: 'geojson', data: EMPTY });
      map.addSource('alerts', { type: 'geojson', data: EMPTY });

      map.addLayer({ id: 'aoi-fill', type: 'fill', source: 'aois',
        paint: { 'fill-color': '#2563eb', 'fill-opacity': ['case', ['>', ['get', 'alert_count'], 4], 0.12, 0.05] } });
      map.addLayer({ id: 'aoi-line', type: 'line', source: 'aois',
        paint: { 'line-color': '#2563eb', 'line-width': 2, 'line-dasharray': [2, 1] } });
      map.addLayer({ id: 'aoi-label', type: 'symbol', source: 'aois', maxzoom: 9,
        layout: { 'text-field': ['concat', ['get', 'district'], '\n', ['to-string', ['get', 'alert_count']], ' ⚠'],
                  'text-size': 12, 'text-font': ['Open Sans Semibold'], 'text-anchor': 'top', 'text-offset': [0, 0.8] },
        paint: { 'text-color': '#1e3a8a', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
      map.addLayer({ id: 'permit-fill', type: 'fill', source: 'permits', minzoom: 9,
        paint: { 'fill-color': '#16a34a', 'fill-opacity': 0.18 } });
      map.addLayer({ id: 'permit-line', type: 'line', source: 'permits', minzoom: 9,
        paint: { 'line-color': '#15803d', 'line-width': 1.5 } });
      map.addLayer({ id: 'alert-halo', type: 'circle', source: 'alerts', filter: ['==', ['get', 'alert_id'], ''],
        paint: { 'circle-radius': 16, 'circle-color': '#facc15', 'circle-opacity': 0.5 } });
      map.addLayer({ id: 'alert-circle', type: 'circle', source: 'alerts',
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 4, 10, 8],
                 'circle-color': statusColor, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });

      map.on('click', 'alert-circle', (e) => {
        const id = e.features?.[0]?.properties?.alert_id;
        if (id) handlers.current.onSelectAlert(id);
      });
      map.on('click', 'aoi-fill', (e) => {
        if (map.queryRenderedFeatures(e.point, { layers: ['alert-circle'] }).length) return;
        const id = e.features?.[0]?.properties?.aoi_id;
        if (id) handlers.current.onSelectAoi(id);
      });
      for (const l of ['alert-circle', 'aoi-fill']) {
        map.on('mouseenter', l, () => { map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', l, () => { map.getCanvas().style.cursor = ''; });
      }
      ready.current = true;
      pending.current.splice(0).forEach((fn) => fn(map));
    });
    return () => { ready.current = false; resizeObserver.disconnect(); map.remove(); mapRef.current = null; };
  }, []);

  // Run fn now if the map is loaded, else once it is.
  const whenReady = (fn: (m: MLMap) => void) => {
    const m = mapRef.current;
    if (!m) return;
    if (ready.current) fn(m); else pending.current.push(fn);
  };

  useEffect(() => whenReady((m) => (m.getSource('aois') as GeoJSONSource).setData(p.aois ?? EMPTY)), [p.aois]);
  useEffect(() => whenReady((m) => (m.getSource('permits') as GeoJSONSource).setData(p.permits ?? EMPTY)), [p.permits]);
  useEffect(() => whenReady((m) => (m.getSource('alerts') as GeoJSONSource).setData(p.alerts ?? EMPTY)), [p.alerts]);

  useEffect(() => whenReady((m) => {
    m.setLayoutProperty('streets', 'visibility', p.basemap === 'streets' ? 'visible' : 'none');
    m.setLayoutProperty('satellite', 'visibility', p.basemap === 'satellite' ? 'visible' : 'none');
  }), [p.basemap]);

  useEffect(() => whenReady((m) => {
    const vis = (on: boolean) => (on ? 'visible' : 'none');
    for (const l of ['aoi-fill', 'aoi-line', 'aoi-label']) m.setLayoutProperty(l, 'visibility', vis(p.toggles.aois));
    for (const l of ['permit-fill', 'permit-line']) m.setLayoutProperty(l, 'visibility', vis(p.toggles.permits));
    for (const l of ['alert-circle', 'alert-halo']) m.setLayoutProperty(l, 'visibility', vis(p.toggles.alerts));
  }), [p.toggles]);

  // Satellite image overlay (PNG + bounds), drawn under permits and alerts.
  useEffect(() => whenReady((m) => {
    if (m.getLayer('imagery')) m.removeLayer('imagery');
    if (m.getSource('imagery')) m.removeSource('imagery');
    const lyr = p.imagery;
    if (!lyr?.bounds) return;
    const [x0, y0, x1, y1] = lyr.bounds;
    m.addSource('imagery', { type: 'image', url: fileUrl(lyr.url),
      coordinates: [[x0, y1], [x1, y1], [x1, y0], [x0, y0]] });
    m.addLayer({ id: 'imagery', type: 'raster', source: 'imagery', paint: { 'raster-opacity': 0.9 } }, 'aoi-fill');
  }), [p.imagery]);

  // Highlight and fly to the selected alert.
  useEffect(() => whenReady((m) => {
    m.setFilter('alert-halo', ['==', ['get', 'alert_id'], p.selectedAlertId ?? '']);
    const f = p.alerts?.features.find((x) => x.properties.alert_id === p.selectedAlertId);
    if (f) m.flyTo({ center: f.geometry.coordinates as [number, number], zoom: 13.5, speed: 1.6 });
  }), [p.selectedAlertId]);

  // Fly to the selected area, or back to India.
  useEffect(() => whenReady((m) => {
    const f = p.aois?.features.find((x) => x.properties.aoi_id === p.selectedAoi);
    if (f) {
      const ring = f.geometry.coordinates[0];
      const xs = ring.map((c) => c[0]), ys = ring.map((c) => c[1]);
      m.fitBounds([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], { padding: 40, speed: 1.6 });
    } else if (p.selectedAoi === null) {
      m.fitBounds(INDIA, { speed: 1.6 });
    }
  }), [p.selectedAoi]);

  return <div ref={container} className="map" />;
}
