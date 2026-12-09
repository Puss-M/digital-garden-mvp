# Digital Garden MVP

[![CI](https://github.com/Puss-M/digital-garden-mvp/actions/workflows/ci.yml/badge.svg)](https://github.com/Puss-M/digital-garden-mvp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-black.svg?logo=nextdotjs)](package.json)

数字花园 MVP：把笔记变成可探索的语义图谱 —— 灵感不再是列表，而是一张会生长的网络。

## 它做什么

- 🌱 **记录灵感**：输入一条想法，自动在浏览器本地生成 384 维语义向量（`all-MiniLM-L6-v2`，transformers.js，无需服务端 GPU）
- 🔗 **语义关联**：向量存入 Supabase `pgvector`，用余弦相似度找到"和我想法相近"的旧笔记，而不是字面匹配
- 🗺️ **降维可视化**：UMAP 在 Web Worker 中把高维向量压到二维平面，笔记聚成一簇簇"思想岛屿"（`/graph` 页面 + ClusterView）
- 💥 **灵感碰撞**：新旧想法距离足够近时触发提示，让花园自己"长出"连接

## 技术要点

| 层 | 选型 |
|---|---|
| 前端 | Next.js 16 (App Router) · TypeScript · Tailwind CSS |
| Embedding | `@xenova/transformers`（本地推理，零 API 成本） |
| 向量库 | Supabase Postgres + `pgvector` |
| 降维 | `umap-js`（`app/graph/umap.worker.ts` Web Worker） |

完整的技术架构与学习复盘见 [`docs/technical_summary.md`](docs/technical_summary.md)。

## 快速开始

```bash
npm ci
npm run dev
```

打开 <http://localhost:3000/graph?demo=1>。无需账号、模型下载或数据库：用鼠标、键盘 Tab 或触屏选择节点，查看九条虚构笔记如何投影到二维。样例向量是手工构造的，不是模型质量评测；图中的连线表示二维画布上的邻近，而非因果关系。未配置数据库时首页自动进入样例。

要连接自己的 Supabase，请在专用测试库中检查并应用 `supabase_schema.sql`，只使用虚构或愿意公开的笔记；此演示无用户认证，也不提供私密笔记。在 `.env.local` 配置 `NEXT_PUBLIC_SUPABASE_URL` 和 **匿名**密钥 `NEXT_PUBLIC_SUPABASE_ANON_KEY`，重启后访问 `/`。不要填入 service-role 密钥。真实图谱取最近 200 条公开笔记，只处理有效的 384 维向量。

## License

[MIT](LICENSE)

### 已配置项目的兼容边界

样例图谱与 SQL 无关。仅在**新建测试库**中使用本版 schema；不要把整份 SQL 当作已有生产库的迁移。它会在 `ideas` 表启用 RLS，给匿名用户增加公开读写策略，并新增按 `exclude_id` 排除自身的匹配函数。旧的策略和函数重载不会自动移除，请先审查；没有身份认证或滥用防护，勿公开开放写入。现有私有数据不会被自动迁移或转为公开。

旧页面曾调用服务端 `/api/embed`，与 384 维 schema 不一致。本版改用浏览器模型，移除该路由及其服务端 Token 依赖。调用旧 API 的外部客户端需单独适配。不同模型生成的向量即使维数相同也不可混比；请在独立数据集中重算后验证，不要截断或覆盖现有向量。初次下载模型需要联网，纯图谱样例不下载模型。
