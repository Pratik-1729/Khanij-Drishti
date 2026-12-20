export type SurfaceMode = 'change' | 'after' | 'before' | 'slope' | 'hillshade';

export interface TerrainGrid {
  width: number;
  height: number;
  elevation_m: (number | null)[][];
  before_elevation_m: (number | null)[][];
  removed_m: (number | null)[][];
  fill_m: (number | null)[][];
  change_m: (number | null)[][];
  removed_fraction?: (number | null)[][];
  fill_fraction?: (number | null)[][];
  removed_max_m?: (number | null)[][];
  fill_max_m?: (number | null)[][];
  valid_cell_count?: number[][];
  coordinates: [number, number][][];
  bounds: [number, number, number, number] | null;
}

export interface TerrainRegion {
  id: string;
  kind: 'cut' | 'fill';
  area_m2: number;
  volume_m3: number;
  mean_excess_depth: number;
  max_excess_depth: number;
  center: { longitude: number; latitude: number };
  preview_cells: number;
}

export interface TerrainAnalysis {
  job_id?: string;
  job_access_token?: string;
  source_assets?: { asset_id: string; role?: string; filename: string; sha256: string; size_bytes: number; access_token: string }[];
  grid: TerrainGrid;
  metrics: {
    potential_removed_m3: number;
    potential_fill_m3: number;
    changed_area_m2: number;
    max_cut_m: number;
    min_elevation_m: number;
    max_elevation_m: number;
    valid_cells: number;
    pixel_area_m2: number;
    min_change_threshold_m: number;
  };
  crs: string;
  quality_note: string;
  provenance?: {
    prepared_crs: string;
    grid_width: number;
    grid_height: number;
    reprojected_or_resampled?: boolean;
    sources: { crs: string | null; width: number; height: number; valid_cells: number;
      nodata_cells: number; valid_fraction: number; vertical_units: string | null;
      vertical_datum: string | null }[];
  };
  regions?: { resolution: [number, number]; connectivity: 8; cut: TerrainRegion[]; fill: TerrainRegion[] };
  quality?: {
    common_grid_cells?: number;
    common_valid_cells?: number;
    common_valid_fraction?: number;
    no_data_or_non_overlap_cells?: number;
    valid_fraction?: number;
    vertical_reference_verified: boolean;
    volume_interpretation: { status: string; can_interpret_as_surveyed_volume: boolean; reasons: string[] };
  };
}
