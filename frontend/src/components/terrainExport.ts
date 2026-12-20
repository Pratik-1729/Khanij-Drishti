import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import type { SurfaceMode, TerrainAnalysis } from './TerrainWorkbench';

export function downloadTerrainGlb(analysis: TerrainAnalysis, mode: SurfaceMode, exaggeration: number) {
  const { grid } = analysis;
  const elevationGrid = mode === 'before' ? grid.before_elevation_m : grid.elevation_m;
  const values = elevationGrid.flat().filter((value): value is number => value !== null && Number.isFinite(value));
  if (!values.length) throw new Error('No valid terrain cells to export.');
  const min = Math.min(...values);
  const range = Math.max(Math.max(...values) - min, 1);
  const widthMetres = grid.bounds ? Math.abs(grid.bounds[2] - grid.bounds[0]) : grid.width;
  const depthMetres = grid.bounds ? Math.abs(grid.bounds[3] - grid.bounds[1]) : grid.height;
  const scale = Math.max(widthMetres, depthMetres, 1);
  const worldW = widthMetres / scale * 1000;
  const worldH = depthMetres / scale * 1000;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (let row = 0; row < grid.height; row += 1) {
    for (let col = 0; col < grid.width; col += 1) {
      const index = row * grid.width + col;
      const elevation = elevationGrid[row][col];
      positions.push((col / (grid.width - 1) - 0.5) * worldW,
        elevation === null ? 0 : (elevation - min) * exaggeration,
        (row / (grid.height - 1) - 0.5) * worldH);
      const cut = grid.removed_m[row][col] ?? 0;
      const fill = grid.fill_m[row][col] ?? 0;
      const color = mode === 'change'
        ? fill > 0.1 ? new THREE.Color('#3b91c4') : cut > 0.1 ? new THREE.Color('#e47b43') : new THREE.Color('#758b7f')
        : new THREE.Color('#71946a').lerp(new THREE.Color('#d1bf91'), Math.max(0, Math.min(1, ((elevation ?? min) - min) / range)));
      colors.push(color.r, color.g, color.b);
      if (row < grid.height - 1 && col < grid.width - 1) {
        const a = index, b = index + 1, c = index + grid.width, d = index + grid.width + 1;
        if ([elevationGrid[row][col], elevationGrid[row][col + 1], elevationGrid[row + 1][col], elevationGrid[row + 1][col + 1]]
          .every((value) => value !== null)) indices.push(a, c, b, b, c, d);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  mesh.name = 'KhanijDrishti DEM visualization mesh';
  mesh.userData = { sourceCrs: analysis.crs, displayMode: mode, note: 'Visualization derivative; not georeferenced or suitable for survey measurement.' };
  const exporter = new GLTFExporter();
  exporter.parse(mesh, (result) => {
    if (!(result instanceof ArrayBuffer)) return;
    const blob = new Blob([result], { type: 'model/gltf-binary' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'khanijdrishti-terrain.glb';
    anchor.click();
    URL.revokeObjectURL(url);
    geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  }, (error) => {
    console.error('Could not export terrain mesh', error);
    geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  }, { binary: true });
}
