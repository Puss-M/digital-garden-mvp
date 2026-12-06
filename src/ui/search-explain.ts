/**
 * Turns a `SearchHit`'s raw signals into labelled rows for the "why matched"
 * panel. Only signals the retriever actually produced are shown, so a keyword-only
 * search does not display empty vector columns.
 */
import type { SearchHit } from '@/src/domain/types';
import { scorePercent } from './format';

export interface SignalRow {
  label: string;
  value: string;
}

export function explainSignals(hit: SearchHit): SignalRow[] {
  const { signals } = hit;
  const rows: SignalRow[] = [];

  if (signals.vectorScore !== undefined) {
    const rank = signals.vectorRank !== undefined ? ` · 第 ${signals.vectorRank + 1} 近` : '';
    rows.push({ label: '向量相似度', value: `${scorePercent(signals.vectorScore)}${rank}` });
  }
  if (signals.keywordScore !== undefined) {
    const rank = signals.keywordRank !== undefined ? ` · 第 ${signals.keywordRank + 1} 位` : '';
    rows.push({ label: '关键词得分', value: `${signals.keywordScore.toFixed(3)}${rank}` });
  }
  rows.push({ label: '融合得分', value: scorePercent(signals.fusedScore) });
  if (signals.mmrPenalty !== undefined) {
    rows.push({ label: '去重惩罚', value: signals.mmrPenalty.toFixed(3) });
  }
  return rows;
}
