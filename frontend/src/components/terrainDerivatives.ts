import type { TerrainAnalysis } from './terrainTypes';

export interface TerrainDerivatives {
  slope: (number | null)[][];
  hillshade: (number | null)[][];
}

/** Estimate slope angle and 315°/45° hillshade from the compact aligned After grid. */
export function deriveTerrain(analysis: TerrainAnalysis): TerrainDerivatives {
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
  const altitude = Math.PI / 4;
  const azimuth = 315 * Math.PI / 180;
  for (let row = 0; row < grid.height; row += 1) {
    for (let col = 0; col < grid.width; col += 1) {
      if (sample(row, col) === null) continue;
      const eastGradient = gradient(row, col, 'x');
      const southGradient = gradient(row, col, 'y');
      const northGradient = -southGradient;
      slope[row][col] = Math.atan(Math.hypot(eastGradient, northGradient)) * 180 / Math.PI;
      const normalLength = Math.sqrt(eastGradient ** 2 + northGradient ** 2 + 1);
      const illumination = (-eastGradient * Math.cos(altitude) * Math.sin(azimuth)
        - northGradient * Math.cos(altitude) * Math.cos(azimuth) + Math.sin(altitude)) / normalLength;
      hillshade[row][col] = Math.max(0, Math.min(255, Math.round(illumination * 255)));
    }
  }
  return { slope, hillshade };
}
