import * as Cesium from 'cesium';

const configuredArcgisKey = (import.meta.env.VITE_ARCGIS_API_KEY as string | undefined)?.trim();
// Accept accidental copy-paste of the whole .env assignment as the value, while keeping URLs clean.
const arcgisKey = configuredArcgisKey?.replace(/^VITE_ARCGIS_API_KEY\s*=\s*/i, '').trim();

export const ARCGIS_KEY_CONFIGURED = Boolean(arcgisKey);
export const ESRI_IMAGERY_CREDIT = 'Powered by Esri · Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community';
export const OPEN_IMAGERY_CREDIT = 'Sentinel-2 cloudless · © EOX IT Services GmbH';

/** Modern Esri streets when keyed; otherwise use open street tiles. Both drape over real 3D elevation. */
export function createThemeImageryProvider(theme: 'light' | 'dark', onError?: () => void) {
  const useArcGisStreets = theme === 'light' && Boolean(arcgisKey);
  const useArcGisDark = theme === 'dark' && Boolean(arcgisKey);
  const provider = new Cesium.UrlTemplateImageryProvider({
    url: useArcGisStreets
      ? `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}?token=${encodeURIComponent(arcgisKey!)}`
      : useArcGisDark
        ? `https://ibasemaps-api.arcgis.com/arcgis/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}?token=${encodeURIComponent(arcgisKey!)}`
        : theme === 'dark'
          ? 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'
          : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    credit: theme === 'dark' ? 'Dark gray basemap © Esri and data providers' : useArcGisStreets ? 'Street basemap © Esri and data providers' : '© OpenStreetMap contributors',
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    // ArcGIS dark basemap has detailed Indian coverage to level 16; overzoom beyond it.
    maximumLevel: useArcGisStreets ? 23 : theme === 'dark' ? 16 : 19,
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

function sampleBilinear(pixels: Uint8ClampedArray, size: number, x: number, y: number) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(size - 1, x0 + 1), y1 = Math.min(size - 1, y0 + 1);
  const tx = x - x0, ty = y - y0;
  const sample = (px: number, py: number) => {
    const offset = (py * size + px) * 4;
    return pixels[offset] * 256 + pixels[offset + 1] + pixels[offset + 2] / 256 - 32768;
  };
  const top = sample(x0, y0) * (1 - tx) + sample(x1, y0) * tx;
  const bottom = sample(x0, y1) * (1 - tx) + sample(x1, y1) * tx;
  return top * (1 - ty) + bottom * ty;
}

/** Global open Terrarium DEM; tiles beyond z15 are upsampled from their z15 parent. */
export async function createGlobalTerrainProvider(): Promise<Cesium.TerrainProvider> {
  const width = 65, height = 65, maxDataLevel = 15;
  return new Cesium.CustomHeightmapTerrainProvider({
    width,
    height,
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    credit: 'Terrain data © AWS Open Data and source providers',
    callback: async (x, y, level) => {
      const dataLevel = Math.min(level, maxDataLevel);
      const scale = 2 ** (level - dataLevel);
      const dataX = Math.floor(x / scale), dataY = Math.floor(y / scale);
      const response = await fetch(`https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${dataLevel}/${dataX}/${dataY}.png`);
      if (!response.ok) throw new Error(`Elevation tile request failed (${response.status}).`);
      const bitmap = await createImageBitmap(await response.blob());
      const size = bitmap.width;
      const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
      if (!context) {
        bitmap.close();
        throw new Error('Could not decode the elevation tile.');
      }
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const pixels = context.getImageData(0, 0, size, size).data;
      const tileOffsetX = x - dataX * scale, tileOffsetY = y - dataY * scale;
      const heights = new Float32Array(width * height);
      for (let row = 0; row < height; row += 1) {
        const pixelY = (tileOffsetY + row / (height - 1)) / scale * (size - 1);
        for (let col = 0; col < width; col += 1) {
          const pixelX = (tileOffsetX + col / (width - 1)) / scale * (size - 1);
          heights[row * width + col] = sampleBilinear(pixels, size, pixelX, pixelY);
        }
      }
      return heights;
    },
  });
}
