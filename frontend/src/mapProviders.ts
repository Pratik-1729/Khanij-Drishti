import * as Cesium from 'cesium';
import { MapterhornTerrainProvider } from '@bertt/cesium-mapterhorn-provider';

const configuredArcgisKey = (import.meta.env.VITE_ARCGIS_API_KEY as string | undefined)?.trim();
// Accept accidental copy-paste of the whole .env assignment as the value, while keeping URLs clean.
const arcgisKey = configuredArcgisKey?.replace(/^VITE_ARCGIS_API_KEY\s*=\s*/i, '').trim();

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

/** Prefer keyed ArcGIS World Imagery; otherwise use open global Sentinel-2 imagery. */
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
      // The open Sentinel-2 mosaic stops at z14; Cesium overzooms past that level.
      maximumLevel: 14,
    });
  if (onError) provider.errorEvent.addEventListener(onError);
  return provider;
}

/** Use Esri World Elevation when an API key is configured; keep a public global DEM fallback. */
export async function createGlobalTerrainProvider(): Promise<Cesium.TerrainProvider> {
  if (arcgisKey) {
    try {
      return await Cesium.ArcGISTiledElevationTerrainProvider.fromUrl(
        'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer',
        { token: arcgisKey },
      );
    } catch {
      // Keep the globe usable if the key lacks elevation access or the service is unavailable.
    }
  }
  return new MapterhornTerrainProvider({
    url: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp',
    maxLevel: 17,
    heightmapResolution: 65,
    credit: 'Terrain data © Mapterhorn and source providers',
  });
}
