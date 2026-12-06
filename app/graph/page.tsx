import type { Metadata } from 'next';
import { GraphView } from '@/src/ui/graph/GraphView';

export const metadata: Metadata = {
  title: '知识图谱',
  description: '把你的笔记投影成一张可探索的语义地图：节点是想法，连线是相近程度。',
};

export default function GraphPage() {
  return <GraphView />;
}
