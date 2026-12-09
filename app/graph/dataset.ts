export interface PointInput { id: number; content: string; embedding: number[] }

// Deliberately hand-authored examples, not learned embeddings or user records.
export const fixture: PointInput[] = [
  ['校准桌面上的手部追踪', [1, .1, .05]], ['用注视方向预测下一个物体', [.98, .08, .1]],
  ['比较深度相机与手部轨迹', [.91, .15, .04]], ['为安静自习混合雨声', [.05, 1, .12]],
  ['设计图书馆沉浸式声景', [.09, .95, .15]], ['在专注计时器中渐弱背景音', [.12, .92, .07]],
  ['为论文推荐增加意图标签', [.1, .05, 1]], ['评估序列推荐的时间切分', [.12, .09, .96]],
  ['比较召回策略与阅读收藏', [.04, .14, .93]],
].map(([content, embedding], index) => ({id: index + 1, content: content as string, embedding: embedding as number[]}));

export function readPoints(rows: {id: number; content: string; embedding: unknown}[], dimensions = 384): PointInput[] {
  return rows.flatMap(({id, content, embedding}) => {
    if (typeof embedding === 'string') {
      try { embedding = JSON.parse(embedding); } catch { return []; }
    }
    if (!Array.isArray(embedding) || embedding.length !== dimensions ||
        !embedding.every(n => typeof n === 'number' && Number.isFinite(n)) ||
        !embedding.some(n => n !== 0)) return [];
    return [{ id, content, embedding }];
  });
}
