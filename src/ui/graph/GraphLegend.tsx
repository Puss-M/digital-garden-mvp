'use client';

/**
 * Legend, counts and the controls that go with the canvas.
 *
 * Kept in one small component so the graph page itself stays about data flow.
 * The legend shows the first few cluster colours present in the payload, which is
 * more useful than every possible colour the palette could produce.
 */
import { useMemo } from 'react';
import type { LayoutInfo, ProjectedNote } from '@/src/domain/types';
import { clusterColor, type GraphPalette } from './palette';
import { pill, type as t } from '../theme';

interface GraphLegendProps {
  notes: ProjectedNote[];
  palette: GraphPalette;
  nodes: number;
  edges: number;
  layout: LayoutInfo;
}

export function GraphLegend({ notes, palette, nodes, edges, layout }: GraphLegendProps) {
  const clusters = useMemo(() => {
    const seen = new Map<number, number>();
    for (const note of notes) {
      seen.set(note.cluster, (seen.get(note.cluster) ?? 0) + 1);
    }
    return [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [notes]);

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`${pill.base} ${pill.neutral} font-mono`}>{nodes} 节点</span>
        <span className={`${pill.base} ${pill.neutral} font-mono`}>{edges} 连接</span>
        <span className={`${t.small} text-ink-subtle`}>投影基于 {layout.count} 条笔记</span>
      </div>
      {layout.degraded || layout.truncated ? (
        <p className={`${t.small} text-warning`}>
          {layout.truncated
            ? '笔记数量超出投影上限，图谱只展示了其中一部分。'
            : '当前使用线性投影，簇的形状仅供参考。'}
        </p>
      ) : null}
      {clusters.length > 0 ? (
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="聚类图例">
          {clusters.map(([cluster, count]) => (
            <li key={cluster} className="flex items-center gap-1.5 text-[0.75rem] text-ink-muted">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: clusterColor(cluster, palette) }}
              />
              簇 {cluster}
              <span className="text-ink-subtle">· {count}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
