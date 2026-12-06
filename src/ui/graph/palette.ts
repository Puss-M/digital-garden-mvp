/**
 * Colours for the graph.
 *
 * Sigma parses colours itself and does not understand `var(...)`, so the palette
 * has to be concrete hex values. Two variants keep contrast acceptable in either
 * scheme without re-instantiating the whole canvas on a media change.
 */
export type Scheme = 'light' | 'dark';

export interface GraphPalette {
  background: string;
  node: string;
  nodeDim: string;
  edge: string;
  label: string;
  clusters: string[];
}

const CLUSTERS_LIGHT = [
  '#2c6a4c',
  '#2f5f8a',
  '#8a5a12',
  '#7d3f6d',
  '#3d6b6b',
  '#6b4a2f',
  '#4a5a2c',
  '#5c4a7d',
];

const CLUSTERS_DARK = [
  '#74c39a',
  '#79aede',
  '#d8ae62',
  '#c98cb8',
  '#7fc4c4',
  '#c39a74',
  '#a2b96f',
  '#a894d8',
];

export const LIGHT_PALETTE: GraphPalette = {
  background: '#f6f7f3',
  node: '#2c6a4c',
  nodeDim: '#c2c8bd',
  edge: '#dee2d9',
  label: '#151a17',
  clusters: CLUSTERS_LIGHT,
};

export const DARK_PALETTE: GraphPalette = {
  background: '#0d100e',
  node: '#74c39a',
  nodeDim: '#3a423c',
  edge: '#262c27',
  label: '#e7eae4',
  clusters: CLUSTERS_DARK,
};

export function paletteFor(scheme: Scheme): GraphPalette {
  return scheme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;
}

/**
 * Cluster ids are assigned by the layout engine and are not guaranteed to be
 * compact, so they are folded through the palette length. A negative or absurd id
 * still lands on a valid colour.
 */
export function clusterColor(cluster: number, palette: GraphPalette): string {
  if (!Number.isFinite(cluster)) return palette.node;
  const index = Math.abs(Math.trunc(cluster)) % palette.clusters.length;
  return palette.clusters[index];
}
