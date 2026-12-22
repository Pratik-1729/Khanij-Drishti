import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import * as Cesium from 'cesium';
import { Minus, Plus } from 'lucide-react';
import type { Feature, FeatureCollection, Geometry, MultiPolygon, Polygon } from 'geojson';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { createSatelliteImageryProvider, createThemeImageryProvider } from '../mapProviders';
import type { Bounds } from './GeoCanvas';
import { useI18n } from '../i18n';
import type { CandidateProps } from '../api';

export type SwipeBasemap = 'theme' | 'satellite';
interface Img { url: string; bounds: Bounds }

/**
 * 2D before/after swipe on a real basemap. The basemap runs under both halves; the "before" scene is
 * drawn left of the divider and the "after" scene plus the change mask right of it (Cesium imagery split).
 * Lease, audit ring and candidates are vector entities above both halves.
 */
export function SwipeMap({ theme, basemap, bounds, before, after, mask, showMask, lease, ring, candidates, selected,
  onSelect, split, onSplit, beforeLabel, afterLabel, onFail }: {
  theme: 'light' | 'dark'; basemap: SwipeBasemap; bounds: Bounds;
  before: Img | null; after: Img | null; mask: Img | null; showMask: boolean;
  lease: Geometry | null; ring: Geometry | null;
  candidates: FeatureCollection<Polygon | MultiPolygon, CandidateProps> | null;
  selected: string | null; onSelect: (id: string) => void;
  split: number; onSplit: (v: number) => void; beforeLabel: string; afterLabel: string; onFail: (msg: string) => void;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const baseRef = useRef<Cesium.ImageryLayer | null>(null);
  const sceneLayers = useRef<Cesium.ImageryLayer[]>([]);
  const maskRef = useRef<Cesium.ImageryLayer | null>(null);
  const selectRef = useRef(onSelect); selectRef.current = onSelect;
  const failRef = useRef(onFail); failRef.current = onFail;
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!host.current) return;
    let viewer: Cesium.Viewer;
    try {
      viewer = new Cesium.Viewer(host.current, {
        animation: false, baseLayerPicker: false, baseLayer: false, fullscreenButton: false, geocoder: false,
        homeButton: false, infoBox: false, navigationHelpButton: false, sceneModePicker: false, selectionIndicator: false,
        timeline: false, skyBox: false, skyAtmosphere: false, requestRenderMode: true,
        sceneMode: Cesium.SceneMode.SCENE2D, mapProjection: new Cesium.WebMercatorProjection(),
      });
    } catch (e) {
      failRef.current(e instanceof Error ? e.message : 'Map could not start');
      return;
    }
    viewerRef.current = viewer;
    viewer.scene.screenSpaceCameraController.enableRotate = false;
    viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, 1.5);
    const click = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    click.setInputAction((m: { position: Cesium.Cartesian2 }) => {
      const id = viewer.scene.pick(m.position)?.id?.id;
      if (typeof id === 'string' && id.startsWith('cand:')) selectRef.current(id.slice(5).split('#')[0]);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    const ro = new ResizeObserver(() => { viewer.resize(); viewer.scene.requestRender(); });
    ro.observe(host.current);
    setReady(true);
    return () => { ro.disconnect(); click.destroy(); if (!viewer.isDestroyed()) viewer.destroy(); viewerRef.current = null; setReady(false); };
  }, []);

  // Basemap and background colour follow the theme / basemap switch.
  useEffect(() => {
    const v = viewerRef.current; if (!v || v.isDestroyed()) return;
    if (baseRef.current) v.imageryLayers.remove(baseRef.current, true);
    const bg = Cesium.Color.fromCssColorString(theme === 'dark' ? '#101214' : '#e9efeb');
    v.scene.backgroundColor = bg; v.scene.globe.baseColor = bg;
    baseRef.current = v.imageryLayers.addImageryProvider(basemap === 'satellite' ? createSatelliteImageryProvider() : createThemeImageryProvider(theme), 0);
    v.scene.requestRender();
  }, [ready, theme, basemap]);

  // Before / after scenes and the change mask, split at the divider.
  useEffect(() => {
    const v = viewerRef.current; if (!v || v.isDestroyed()) return;
    let live = true;
    sceneLayers.current.forEach((l) => v.imageryLayers.remove(l, true)); sceneLayers.current = [];
    if (maskRef.current) { v.imageryLayers.remove(maskRef.current, true); maskRef.current = null; }
    const add = (img: Img, dir: Cesium.SplitDirection, alpha = 1) => {
      const layer = Cesium.ImageryLayer.fromProviderAsync(
        Cesium.SingleTileImageryProvider.fromUrl(img.url, { rectangle: Cesium.Rectangle.fromDegrees(...img.bounds) }), {});
      layer.splitDirection = dir; layer.alpha = alpha;
      if (live) v.imageryLayers.add(layer);
      layer.readyEvent.addEventListener(() => v.scene.requestRender());
      return layer;
    };
    if (before) sceneLayers.current.push(add(before, Cesium.SplitDirection.LEFT));
    if (after) sceneLayers.current.push(add(after, Cesium.SplitDirection.RIGHT));
    if (mask) maskRef.current = add(mask, Cesium.SplitDirection.RIGHT, 0.85);
    return () => { live = false; };
  }, [ready, before?.url, after?.url, mask?.url]);

  useEffect(() => {
    const v = viewerRef.current; if (!v || v.isDestroyed()) return;
    if (maskRef.current) maskRef.current.show = showMask;
    v.scene.splitPosition = split / 100;
    v.scene.requestRender();
  }, [ready, showMask, split, mask?.url]);

  // Vector layers: audit ring, lease, candidates.
  useEffect(() => {
    const v = viewerRef.current; if (!v || v.isDestroyed()) return;
    v.entities.removeAll();
    const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
    const leaseC = Cesium.Color.fromCssColorString(css('--lease-line', '#176B62'));
    const outC = Cesium.Color.fromCssColorString(css('--destructive', '#C74646'));
    const inC = Cesium.Color.fromCssColorString(css('--info', '#3978B8'));
    const selC = Cesium.Color.fromCssColorString(css('--accent', '#F2B62B'));
    const ringC = Cesium.Color.fromCssColorString(theme === 'dark' ? '#C9D1CD' : '#3D4A45');
    if (ring) rings(ring).forEach((r, i) => v.entities.add({ id: `ring#${i}`, polyline: { positions: r, width: 1.5,
      material: new Cesium.PolylineDashMaterialProperty({ color: ringC, dashLength: 12 }) } }));
    if (lease) polys(lease).forEach((h, i) => v.entities.add({ id: `lease#${i}`,
      polygon: { hierarchy: h, material: leaseC.withAlpha(0.12) },
      polyline: { positions: [...h.positions, h.positions[0]], width: 2.5, material: leaseC } }));
    candidates?.features.forEach((f: Feature<Polygon | MultiPolygon, CandidateProps>) => {
      const p = f.properties; const isSel = p.candidate_id === selected; const base = p.location === 'outside' ? outC : inC;
      const rejected = p.review_status === 'rejected';
      polys(f.geometry).forEach((h, i) => v.entities.add({ id: `cand:${p.candidate_id}#${i}`,
        polygon: { hierarchy: h, material: base.withAlpha(rejected ? 0.05 : 0.32) },
        polyline: { positions: [...h.positions, h.positions[0]], width: isSel ? 3.5 : 2,
          material: isSel ? selC : p.review_status === 'needs_review'
            ? new Cesium.PolylineDashMaterialProperty({ color: base, dashLength: 10 }) : base } }));
    });
    v.scene.requestRender();
  }, [ready, lease, ring, candidates, selected, theme]);

  useEffect(() => {
    const v = viewerRef.current; if (!v || v.isDestroyed()) return;
    v.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(...bounds), duration: 0.6 });
  }, [ready, bounds[0], bounds[1], bounds[2], bounds[3]]);

  const zoom = (dir: 1 | -1) => {
    const v = viewerRef.current; if (!v) return;
    const h = v.camera.positionCartographic.height;
    if (dir > 0) v.camera.zoomIn(h * 0.4); else v.camera.zoomOut(h * 0.6);
    v.scene.requestRender();
  };

  // Divider: drag anywhere on the handle, or use arrow keys when it has focus.
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const box = host.current?.getBoundingClientRect(); if (!box) return;
    const move = (x: number) => onSplit(Math.max(0, Math.min(100, ((x - box.left) / box.width) * 100)));
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    move(e.clientX);
    const el = e.currentTarget;
    const onMove = (ev: globalThis.PointerEvent) => move(ev.clientX);
    const stop = () => { el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerup', stop); };
    el.addEventListener('pointermove', onMove); el.addEventListener('pointerup', stop);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === 'ArrowLeft') { onSplit(Math.max(0, split - step)); e.preventDefault(); }
    if (e.key === 'ArrowRight') { onSplit(Math.min(100, split + step)); e.preventDefault(); }
    if (e.key === 'Home') onSplit(0); if (e.key === 'End') onSplit(100);
  };

  return <div className="swipe-map">
    <div ref={host} className="swipe-map-canvas" />
    <div className="swipe-divider" style={{ left: `${split}%` }}>
      <div className="swipe-handle" role="slider" tabIndex={0} aria-label={t('swipe')} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(split)} onPointerDown={drag} onKeyDown={key}><span /><span /></div>
    </div>
    <span className="swipe-label left">{beforeLabel}</span>
    <span className="swipe-label right">{afterLabel}</span>
    <div className="swipe-zoom" role="group" aria-label={t('zoom_to')}>
      <button type="button" onClick={() => zoom(1)} aria-label="Zoom in"><Plus size={16} /></button>
      <button type="button" onClick={() => zoom(-1)} aria-label="Zoom out"><Minus size={16} /></button>
    </div>
  </div>;
}

function ringToCart(ring: number[][]) { return ring.map(([x, y]) => Cesium.Cartesian3.fromDegrees(x, y)); }
function polys(g: Geometry): Cesium.PolygonHierarchy[] {
  const one = (coords: number[][][]) => new Cesium.PolygonHierarchy(ringToCart(coords[0]), coords.slice(1).map((h) => new Cesium.PolygonHierarchy(ringToCart(h))));
  if (g.type === 'Polygon') return [one(g.coordinates)];
  if (g.type === 'MultiPolygon') return g.coordinates.map(one);
  return [];
}
function rings(g: Geometry): Cesium.Cartesian3[][] {
  if (g.type === 'Polygon') return g.coordinates.map(ringToCart);
  if (g.type === 'MultiPolygon') return g.coordinates.flatMap((p) => p.map(ringToCart));
  return [];
}
