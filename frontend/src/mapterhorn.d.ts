declare module '@bertt/cesium-mapterhorn-provider' {
  import type { TerrainProvider } from 'cesium';

  export class MapterhornTerrainProvider extends TerrainProvider {
    constructor(options?: {
      url?: string;
      maxLevel?: number;
      heightmapResolution?: number;
      credit?: string;
    });
  }
}
