'use client';

/**
 * Sigma v4 canvas.
 *
 * The component owns the imperative object's lifecycle (create, resize,
 * re-theme, kill) while React owns selection and hover *state*. Layout is never
 * computed here: x/y come from the API projection, so opening the graph is O(n)
 * regardless of node count. Those two facts are what keep 5k nodes smooth.
 *
 * The reducer closures read mutable refs rather than props, because Sigma caches
 * display data and only recomputes on `refresh()`. Rebuilding the instance on every
 * hover would throw away the WebGL program and the camera.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Sigma from 'sigma';
import type { GraphPayload } from '@/src/domain/types';
import { buildGraph, type EdgeAttributes, type NodeAttributes } from './build-graph';
import type { GraphPalette } from './palette';

interface GraphCanvasProps {
  payload: GraphPayload;
  palette: GraphPalette;
  reduceMotion: boolean;
  /** Node whose neighbours should be emphasised, or null for none. */
  focusId: string | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onUnavailable: () => void;
  onReady: (stats: { nodes: number; edges: number }) => void;
}

/**
 * How many labels sigma may draw per square grid cell. Calibrated so labels stop
 * colliding long before the eye does.
 */
function labelDensityFor(order: number): number {
  if (order <= 200) return 0.7;
  if (order <= 800) return 0.35;
  if (order <= 2000) return 0.12;
  return 0.03;
}

export function GraphCanvas({
  payload,
  palette,
  reduceMotion,
  focusId,
  selectedId,
  onSelect,
  onUnavailable,
  onReady,
}: GraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sigmaRef = useRef<Sigma<NodeAttributes, EdgeAttributes> | null>(null);
  const focusRef = useRef<string | null>(focusId);
  const selectedRef = useRef<string | null>(selectedId);
  const callbacks = useRef({ onSelect, onReady, onUnavailable });
  const [dimmed, setDimmed] = useState(false);

  // Sigma's listeners are registered once; they must call the latest props
  // without causing the instance to be torn down and recreated.
  useEffect(() => {
    callbacks.current = { onSelect, onReady, onUnavailable };
  }, [onSelect, onReady, onUnavailable]);

  const built = useMemo(() => buildGraph(payload, palette), [payload, palette]);

  const neighbourCache = useMemo(() => {
    const map = new Map<string, Set<string>>();
    built.graph.forEachNode((node) => {
      map.set(node, new Set(built.graph.neighbors(node)));
    });
    return map;
  }, [built]);

  useEffect(() => {
    focusRef.current = focusId;
    selectedRef.current = selectedId;
    sigmaRef.current?.refresh();
  }, [focusId, selectedId]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const graph = built.graph;
    let instance: Sigma<NodeAttributes, EdgeAttributes>;
    try {
      instance = new Sigma(graph, container, {
        settings: {
          // Label density has to fall as the garden grows, or 5k nodes turn into
          // an unreadable smear of text. Hover always reveals the hovered label,
          // so nothing becomes unreachable.
          labelDensity: labelDensityFor(graph.order),
          labelGridCellSize: graph.order > 1000 ? 140 : 70,
          labelRenderedSizeThreshold: 6,
          hideEdgesOnMove: graph.order > 1500,
          hideLabelsOnMove: graph.order > 1500,
          enableEdgeEvents: false,
          minCameraRatio: 0.05,
          maxCameraRatio: 8,
        },
        nodeReducer: (key, data) => {
          const focus = focusRef.current;
          if (!focus) return { labelVisibility: data.label === null ? 'hidden' : 'auto' };
          const neighbours = neighbourCache.get(focus);
          const isSelf = key === focus;
          const isNeighbour = neighbours?.has(key) ?? false;
          const isSelected = key === selectedRef.current;
          if (isSelf || isNeighbour || isSelected) {
            return { zIndex: isSelf || isSelected ? 3 : 2, labelVisibility: 'visible' };
          }
          return { color: palette.nodeDim, zIndex: 1, labelVisibility: 'hidden' };
        },
        edgeReducer: (key, data) => {
          const focus = focusRef.current;
          if (!focus) return data;
          const [source, target] = graph.extremities(key);
          const touches = source === focus || target === focus;
          return touches ? { color: palette.node, zIndex: 2 } : { color: palette.edge, zIndex: 1 };
        },
      });
    } catch {
      // Sigma throws when WebGL2 is unavailable; the parent swaps in the fallback.
      callbacks.current.onUnavailable();
      return;
    }

    sigmaRef.current = instance;
    callbacks.current.onReady({ nodes: graph.order, edges: graph.size });
    // Development-only marker: makes construction cost measurable without
    // shipping a console call in production code.


    instance.on('enterNode', () => {
      container.style.cursor = 'pointer';
      setDimmed(true);
    });
    instance.on('leaveNode', () => {
      container.style.cursor = 'grab';
      setDimmed(false);
    });
    instance.on('clickNode', ({ node }) => callbacks.current.onSelect(node));
    instance.on('clickStage', () => callbacks.current.onSelect(null));

    // Sigma already frames the whole graph on construction; any extra camera
    // move here would fight that and, because camera state is in *framed graph*
    // coordinates rather than raw x/y, would aim the viewport at empty space.

    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(container);

    return () => {
      observer.disconnect();
      instance.kill();
      sigmaRef.current = null;
    };
  }, [built, neighbourCache, palette]);

  // Focus a specific node. The raw x/y in the payload are graph coordinates;
  // the camera speaks framed-graph coordinates (normalised to [0,1]), so the
  // point must be converted before it is handed to `animate`.
  useEffect(() => {
    const instance = sigmaRef.current;
    if (!instance || !focusId) return;
    const graph = built.graph;
    if (!graph.hasNode(focusId)) return;
    const attrs = graph.getNodeAttributes(focusId);
    const framed = instance.graphToFramedGraph({ x: attrs.x, y: attrs.y });
    void instance
      .getCamera()
      .animate({ x: framed.x, y: framed.y, ratio: 0.45 }, { duration: reduceMotion ? 0 : 450 });
  }, [focusId, built, reduceMotion]);

  return (
    <div
      ref={containerRef}
      data-testid="graph-canvas"
      role="application"
      aria-label={`笔记语义图谱，共 ${built.graph.order} 个节点、${built.graph.size} 条连接${
        dimmed ? '，已聚焦一个节点' : ''
      }`}
      aria-describedby="graph-help"
      className="h-full w-full"
      style={{ touchAction: 'none' }}
    />
  );
}
