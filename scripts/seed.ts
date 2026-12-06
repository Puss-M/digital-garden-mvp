/**
 * Seed the garden with realistic demo data.
 *
 *   npm run db:migrate && npx tsx scripts/seed.ts
 *
 * Creates one demo user and ~60 notes spread across five coherent clusters
 * (mixed Chinese/English) so the graph and search have something to show.
 * Idempotent: if the demo user already exists, notes are left alone and the
 * existing counts are printed. Safe to run repeatedly.
 *
 * -------------------------------------------------------------------------
 * ASSUMPTION ABOUT src/db (data-layer agent's public API)
 * -------------------------------------------------------------------------
 * This file is written against the factory the data layer is expected to
 * expose:  `createDataLayer(config)` returning at least
 *     { db: SqlClient; notes: NoteRepository }
 * and an optional `close()`. `NoteRepository.create` is the port method from
 * src/domain/ports.ts. If the real factory differs (name, config shape, or the
 * return keys), only the `openLayer()` shim below needs changing — everything
 * else uses the documented ports.
 *
 * User creation has no port (there is no UserRepository in ports.ts), so it is
 * done with parameterised SQL against the canonical schema in
 * db/migrations/0001_init.sql. The password hash matches docs/SECURITY.md:
 * `scrypt$N$r$p$<salt-base64>$<hash-base64>` (delegated to src/server/password).
 */
import { createDataLayer } from '../src/db/index';
import { hashPassword } from '../src/server/password';
import type { NoteRepository, SqlClient } from '../src/domain/ports';
import type { Visibility } from '../src/domain/types';
import { deterministicEmbedding } from '../src/domain/embedding';

const DEMO = {
  email: 'demo@example.com',
  password: 'demo-password-123',
  displayName: 'Demo Gardener',
} as const;

/** The minimum surface this script needs from the data layer. */
interface Layer {
  db: SqlClient;
  notes: NoteRepository;
  close?: () => Promise<void>;
}

function openLayer(): Promise<Layer> {
  // See the ASSUMPTION block above. Cast is confined to this one boundary.
  return createDataLayer({}) as unknown as Promise<Layer>;
}


interface SeedNote {
  title: string;
  body: string;
  tags: string[];
  visibility?: Visibility;
}

const CLUSTERS: Record<string, SeedNote[]> = {
  '向量检索': [
    { title: 'pgvector 与 HNSW', body: 'pgvector 通过 HNSW 索引实现近似最近邻搜索，ef_search 控制召回与延迟的取舍。', tags: ['pgvector', 'hnsw'] },
    { title: 'HNSW vs IVF', body: 'HNSW 建图慢但查询快，IVF 更省内存；本项目的规模适合 HNSW。', tags: ['hnsw', 'ivf'] },
    { title: 'Cosine vs inner product', body: '归一化后余弦相似度与内积等价，但未归一化时二者排序不同。', tags: ['向量检索'] },
    { title: 'Embedding 维度', body: 'bge-m3 输出 1024 维；维度越高语义越细，但存储和计算成本也越高。', tags: ['embedding'] },
    { title: 'Hybrid search', body: '向量召回擅长语义，关键词擅长精确 token，用 RRF 融合两者。', tags: ['检索', 'rrf'] },
    { title: 'RRF explained', body: 'Reciprocal Rank Fusion 只用排名不用分数，因此对分数尺度不敏感。', tags: ['rrf'] },
    { title: 'MMR 去冗余', body: 'Maximal Marginal Relevance 在相关性与多样性之间取平衡，减少近重复结果。', tags: ['mmr'] },
    { title: 'ANN 的召回率', body: '近似索引会损失少量召回，换取亚线性查询时间，需要评估 nDCG 监控。', tags: ['ann'] },
    { title: 'Chinese tokenization', body: 'tsvector 的 simple 词典无法切分中文，需要 trigram 相似度兜底。', tags: ['中文', '检索'] },
    { title: 'Vector quantization', body: 'PQ 与 SQ 可以压缩向量降低内存，代价是精度下降。', tags: ['量化'] },
    { title: 'Rerank 的价值', body: '召回后用 cross-encoder 重排能显著提升 nDCG，但延迟更高。', tags: ['rerank'] },
    { title: 'Embedding cache', body: '对重复文本缓存向量可以省去重复推理开销。', tags: ['embedding', 'cache'] },
  ],
  '前端性能': [
    { title: 'Web Worker 渲染', body: '把 UMAP 计算放进 Web Worker，主线程保持 60fps 不卡顿。', tags: ['worker', '性能'] },
    { title: 'React 并发渲染', body: 'useTransition 让非紧急更新让位给输入，避免输入框卡顿。', tags: ['react'] },
    { title: '乐观更新', body: '请求返回前先更新 UI，失败再回滚，感知延迟接近零。', tags: ['ux', '性能'] },
    { title: 'Code splitting', body: '按路由和组件拆分 bundle，首屏只加载必要代码。', tags: ['bundle'] },
    { title: '图片优化', body: '用 next/image 做尺寸与格式优化，避免布局抖动。', tags: ['图片'] },
    { title: 'Layout shift', body: '为图片和异步内容预留尺寸，降低 CLS。', tags: ['cls'] },
    { title: 'Virtual list', body: '长列表只渲染可视区域，DOM 节点数保持恒定。', tags: ['虚拟列表'] },
    { title: 'Memo 的边界', body: '过度 useMemo 反而增加开销，先测量再优化。', tags: ['react', '性能'] },
    { title: 'Font display swap', body: 'font-display: swap 避免文字不可见，牺牲一点布局稳定。', tags: ['字体'] },
    { title: 'Prefetch', body: '预取可能访问的路由，缩短导航等待。', tags: ['预取'] },
    { title: 'Streaming SSR', body: '流式渲染让首字节更早到达，改善 TTFB 感知。', tags: ['ssr'] },
    { title: 'Bundle analyzer', body: '用 analyzer 定位体积热点，优先砍掉最大的依赖。', tags: ['bundle'] },
  ],
  '数据库': [
    { title: 'Keyset 分页', body: '游标分页按 (created_at,id) 定位，避免 OFFSET 深翻页。', tags: ['分页', 'sql'] },
    { title: '事务隔离级别', body: 'read committed 是默认；需要可重复读时显式提升并理解代价。', tags: ['事务'] },
    { title: '索引选择性', body: '高选择性列上的索引收益最大，低选择性列往往不如全表扫描。', tags: ['索引'] },
    { title: 'Generated column', body: 'tsvector 用生成列维护，永远不会与 body 脱节。', tags: ['sql'] },
    { title: 'GIN vs GiST', body: 'GIN 适合包含查询与全文检索，GiST 适合范围与近邻。', tags: ['索引'] },
    { title: 'Connection pooling', body: '应用侧连接池要小，多实例时前置 PgBouncer。', tags: ['连接池'] },
    { title: 'Migration 幂等', body: '迁移脚本用 if not exists，重复执行安全。', tags: ['迁移'] },
    { title: 'JSONB 索引', body: '对 jsonb 的常用路径建表达式索引，避免每次全扫。', tags: ['jsonb'] },
    { title: 'EXPLAIN ANALYZE', body: '先看实际执行计划再优化，别凭直觉加索引。', tags: ['性能'] },
    { title: '约束即文档', body: 'check 约束把业务规则写进 schema，比注释更可靠。', tags: ['sql'] },
    { title: '软删除的代价', body: '软删除会让所有查询都带过滤条件，且索引膨胀。', tags: ['设计'] },
    { title: 'WAL 与持久性', body: 'synchronous_commit 影响持久性与吞吐的取舍。', tags: ['wal'] },
  ],
  '烘焙': [
    { title: '酸面团起种', body: '天然酵母需要稳定的温度与规律喂养，24 小时一次比较稳。', tags: ['面包', '酵母'] },
    { title: ' hydration 含水量', body: '含水量越高组织越开放，但整形难度也越大。', tags: ['面包'] },
    { title: '法棍割包', body: '割包角度决定耳朵张开程度，刀要快、角度要浅。', tags: ['法棍'] },
    { title: '黄油打发', body: '室温黄油打发到颜色发白体积膨胀，是曲奇酥松的关键。', tags: ['甜点'] },
    { title: '马卡龙裙边', body: '晾皮到不粘手再入炉，蛋白霜要打到硬性发泡。', tags: ['马卡龙'] },
    { title: '可颂开酥', body: '黄油与面团硬度一致，折叠时不易断油。', tags: ['可颂'] },
    { title: '戚风塌陷', body: '出炉立刻倒扣，蛋白霜消泡或炉温过低都会塌。', tags: ['蛋糕'] },
    { title: '焦糖化', body: '糖在 160℃ 左右开始焦糖化，颜色越深苦味越重。', tags: ['甜点'] },
    { title: '天然酵种酸度', body: '低温长时间发酵酸味更明显，适合乡村面包。', tags: ['酵母'] },
    { title: '烤箱蒸汽', body: '前 15 分钟蒸汽让表皮延展，之后干烤上色。', tags: ['面包'] },
    { title: '塔皮盲烤', body: '压重物盲烤防止底部鼓起，出炉前刷蛋液封层。', tags: ['塔'] },
    { title: '巧克力调温', body: '调温让可可脂稳定结晶，成品有光泽且不易化。', tags: ['巧克力'] },
  ],
  '分布式系统': [
    { title: 'CAP 定理', body: '分区发生时必须在一致性与可用性之间取舍。', tags: ['cap'] },
    { title: '幂等设计', body: '用幂等键让重试安全，是分布式写入的基本功。', tags: ['幂等'] },
    { title: '最终一致', body: '接受短暂不一致，用后台对账收敛到一致。', tags: ['一致性'] },
    { title: '分布式锁', body: '基于租约的锁要处理持有者崩溃，靠 TTL 自动释放。', tags: ['锁'] },
    { title: '消息至少一次', body: '至少一次投递要求消费端幂等，否则会重复处理。', tags: ['消息'] },
    { title: 'Saga 模式', body: '长事务拆成补偿步骤，失败时按逆序回滚。', tags: ['saga'] },
    { title: '时钟与顺序', body: '物理时钟不可靠，逻辑时钟或混合时钟更适合定序。', tags: ['时钟'] },
    { title: '选主', body: 'Raft 用多数派投票选主，避免脑裂。', tags: ['raft'] },
    { title: '背压', body: '下游变慢时上游要降速，否则队列无限增长。', tags: ['背压'] },
    { title: '可观测性', body: '日志、指标、追踪三件套定位分布式问题。', tags: ['监控'] },
    { title: '重试退避', body: '指数退避加抖动，避免重试风暴打垮下游。', tags: ['重试'] },
    { title: '数据分区', body: '按哈希分区均匀分布，但范围查询会变复杂。', tags: ['分区'] },
  ],
};

async function ensureDemoUser(db: SqlClient): Promise<{ id: string; created: boolean }> {
  const existing = await db.query<{ id: string }>(
    'select id from users where lower(email) = lower($1)',
    [DEMO.email],
  );
  if (existing.rows.length > 0) {
    return { id: existing.rows[0].id, created: false };
  }
  const hash = await hashPassword(DEMO.password);
  const inserted = await db.query<{ id: string }>(
    `insert into users (email, display_name, password_hash)
     values ($1, $2, $3)
     returning id`,
    [DEMO.email, DEMO.displayName, hash],
  );
  return { id: inserted.rows[0].id, created: true };
}

async function countNotes(db: SqlClient, authorId: string): Promise<number> {
  const r = await db.query<{ c: number }>(
    'select count(*)::int as c from notes where author_id = $1',
    [authorId],
  );
  return r.rows[0]?.c ?? 0;
}

async function main(): Promise<void> {
  const layer = await openLayer();
  try {
    const { id: userId, created } = await ensureDemoUser(layer.db);

    if (!created) {
      const existing = await countNotes(layer.db, userId);
      if (existing > 0) {
        console.log(
          `[seed] demo user ${DEMO.email} already exists with ${existing} notes — nothing to do.`,
        );
        return;
      }
      console.log(`[seed] demo user ${DEMO.email} exists but has no notes — filling in.`);
    }

    let total = 0;
    const perCluster: Record<string, number> = {};
    for (const [cluster, notes] of Object.entries(CLUSTERS)) {
      perCluster[cluster] = notes.length;
      for (const n of notes) {
        // Embed deterministically so the seeded garden is searchable offline.
        const embedding = deterministicEmbedding(`${n.title}\n${n.body}`);
        await layer.notes.create({
          authorId: userId,
          authorName: DEMO.displayName,
          title: n.title,
          body: n.body,
          tags: n.tags,
          visibility: n.visibility ?? 'public',
          embedding,
        });
        total += 1;
      }
    }

    console.log(`[seed] demo user: ${DEMO.email} (${created ? 'created' : 'existing'})`);
    console.log(`[seed] inserted ${total} notes across ${Object.keys(CLUSTERS).length} clusters:`);
    for (const [cluster, n] of Object.entries(perCluster)) {
      console.log(`  - ${cluster}: ${n}`);
    }
    console.log('[seed] login with demo@example.com / demo-password-123');
  } finally {
    if (layer.close) await layer.close();
    else await layer.db.close();
  }
}

main().catch((err: unknown) => {
  console.error('[seed] failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
