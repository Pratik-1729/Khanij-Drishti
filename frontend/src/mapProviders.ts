import * as Cesium from 'cesium';
import { MapterhornTerrainProvider } from '@bertt/cesium-mapterhorn-provider';

const arcgisKey = (import.meta.env.VITE_ARCGIS_API_KEY as string | undefined)?.trim();

export const ARCGIS_KEY_CONFIGURED = Boolean(arcgisKey);
export const ESRI_IMAGERY_CREDIT = 'Powered by Esri · Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community';
export const OPEN_IMAGERY_CREDIT = 'Sentinel-2 cloudless · © EOX IT Services GmbH';

/** Key-free street basemaps; the dark CARTO tiles include labels and attribution. */
export function createThemeImageryProvider(theme: 'light' | 'dark', onError?: () => void) {
  const provider = new Cesium.UrlTemplateImageryProvider({
    url: theme === 'dark'
      ? 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png'
      : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    credit: theme === 'dark' ? '© OpenStreetMap contributors © CARTO' : '© OpenStreetMap contributors',
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    maximumLevel: 19,
  });
  if (onError) provider.errorEvent.addEventListener(onError);
  return provider;
}

/** Prefer keyed ArcGIS imagery when configured; otherwise use open global Sentinel-2 coverage. */
export function createSatelliteImageryProvider(onError?: () => void) {
  const provider = arcgisKey
    ? new Cesium.UrlTemplateImageryProvider({
      url: `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=${encodeURIComponent(arcgisKey)}`,
      credit: ESRI_IMAGERY_CREDIT,
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      maximumLevel: 23,
    })
    : new Cesium.UrlTemplateImageryProvider({
      url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg',
      credit: OPEN_IMAGERY_CREDIT,
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      // The open Sentinel-2 mosaic stops at z14; Cesium then overzooms instead of requesting missing tiles.
      maximumLevel: 14,
    });
  if (onError) provider.errorEvent.addEventListener(onError);
  return provider;
}

/** Public global terrain for the overview maps; the terrain studio replaces this with local DEM terrain. */
export function createGlobalTerrainProvider(onError?: () => void) {
  const provider = new MapterhornTerrainProvider({
    url: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp',
    maxLevel: 17,
    heightmapResolution: 65,
    credit: 'Terrain data © Mapterhorn and source providers',
  });
  if (onError) provider.errorEvent.addEventListener(onError);
  return provider;
}
