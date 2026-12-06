import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * End-to-end smoke test for the garden.
 *
 * Every `/api/*` call is stubbed with `page.route()`: the suite must exercise the
 * real UI (routing, rendering, interaction, optimistic state) without a database
 * or an embedding provider. Assertions target accessible names and roles, so a
 * purely cosmetic refactor cannot break them while a semantic regression can.
 */

const USER = {
  id: 'user-1',
  email: 'gardener@example.com',
  displayName: '园丁',
  createdAt: '2026-01-01T00:00:00.000Z',
};

function note(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'note-1',
    authorId: USER.id,
    authorName: USER.displayName,
    title: '向量检索的直觉',
    body: '把每一段文字压成一个方向，方向相近就意味着意思相近。',
    tags: ['检索'],
    visibility: 'public',
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  };
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

interface StubOptions {
  notes?: ReturnType<typeof note>[];
  createStatus?: number;
  createBody?: unknown;
}

/**
 * Installs the default API stub. The SSE endpoint is aborted on purpose: the
 * client treats a broken stream as "reconnect later", so an abort here proves the
 * feed still works while the live channel is down.
 */
async function stubApi(page: Page, options: StubOptions = {}) {
  const feed = options.notes ?? [note()];

  await page.route('**/api/auth/me', (route) => json(route, { user: USER }));
  await page.route('**/api/events', (route) => route.abort());

  await page.route('**/api/notes?**', (route) => {
    if (route.request().method() === 'POST') return route.fallback();
    return json(route, { items: feed, nextCursor: null });
  });

  await page.route('**/api/notes', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    if (options.createStatus && options.createStatus >= 400) {
      return json(
        route,
        options.createBody ?? {
          error: {
            code: 'unavailable',
            message: '服务暂不可用',
            requestId: 'test',
          },
        },
        options.createStatus,
      );
    }
    const payload = route.request().postDataJSON() as { title?: string; body: string; tags?: string[] };
    return json(route, {
      note: note({
        id: 'note-new',
        title: payload.title ?? null,
        body: payload.body,
        tags: payload.tags ?? [],
      }),
      related: [],
    });
  });

  await page.route('**/api/search?**', (route) => {
    const url = new URL(route.request().url());
    const query = url.searchParams.get('q') ?? '';
    return json(route, {
      hits: [
        {
          note: note({ id: 'note-hit', title: '近邻图与 HNSW' }),
          score: 0.82,
          signals: { vectorScore: 0.82, fusedScore: 0.82, vectorRank: 0 },
          reason: `与「${query}」共享语义方向`,
        },
      ],
    });
  });
}

test.describe('garden feed', () => {
  test('creates a note through the composer and shows it in the feed', async ({ page }) => {
    await stubApi(page);
    await page.goto('/');

    await expect(page.getByRole('article', { name: '向量检索的直觉' })).toBeVisible();

    // Scoped to the composer so a note's own tag list cannot satisfy the label.
    const composer = page.getByRole('form', { name: '写一条新笔记' });
    await composer.getByLabel('标题').fill('今天学到的一件事');
    await composer.getByLabel('内容').fill('语义相似不等于字面相似。');
    await composer.getByLabel('标签').fill('检索, 笔记');

    const submit = page.getByRole('button', { name: '收录笔记' });
    await expect(submit).toBeEnabled();
    await submit.click();

    const created = page.getByRole('article', { name: '今天学到的一件事' });
    await expect(created).toBeVisible();
    await expect(created).toContainText('语义相似不等于字面相似。');
    // The tag chips are derived from the free-text input, not submitted as-is.
    await expect(created.getByRole('list', { name: '标签' })).toContainText('#检索');
  });

  test('rolls the optimistic row back and reports the failure', async ({ page }) => {
    await stubApi(page, { createStatus: 503 });
    await page.goto('/');

    const composer = page.getByRole('form', { name: '写一条新笔记' });
    await composer.getByLabel('内容').fill('这条不该留在列表里');
    await composer.getByRole('button', { name: '收录笔记' }).click();

    await expect(composer.getByRole('alert')).toContainText('服务暂不可用');
    await expect(page.getByRole('article', { name: '这条不该留在列表里' })).toHaveCount(0);
    // The draft survives a failed submit: retrying must not need a retype.
    await expect(composer.getByLabel('内容')).toHaveValue('这条不该留在列表里');
  });

  test('restores a note in place when deletion fails', async ({ page }) => {
    await stubApi(page, {
      notes: [note(), note({ id: 'note-2', title: '第二条', body: '另一条笔记' })],
    });
    await page.route('**/api/notes/*', (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      return json(
        route,
        { error: { code: 'internal', message: '删除失败', requestId: 'test' } },
        500,
      );
    });

    await page.goto('/');
    const first = page.getByRole('article', { name: '向量检索的直觉' });
    await first.getByRole('button', { name: /删除笔记/ }).click();
    await first.getByRole('button', { name: '确认删除' }).click();

    // Optimistically gone, then restored at its original position with an error.
    await expect(page.getByText('删除失败')).toBeVisible();
    const articles = page.getByRole('article');
    await expect(articles).toHaveCount(2);
    await expect(articles.first()).toHaveAccessibleName('向量检索的直觉');
  });

  test('searches with an explicit mode and explains the match', async ({ page }) => {
    await stubApi(page);
    await page.goto('/');

    await page.getByRole('radio', { name: '语义' }).check();
    await expect(page.getByRole('radio', { name: '语义' })).toBeChecked();
    await page.getByRole('searchbox', { name: '搜索笔记' }).fill('近邻图');

    const results = page.getByRole('region', { name: '搜索结果' });
    await expect(results.getByText('近邻图与 HNSW')).toBeVisible();

    await results.getByRole('button', { name: '为什么匹配' }).click();
    await expect(results.getByText(/共享语义方向/)).toBeVisible();
  });
});

test.describe('knowledge graph', () => {
  test('renders nodes and edge count from the API projection', async ({ page }) => {
    await page.route('**/api/auth/me', (route) => json(route, { user: USER }));
    await page.route('**/api/graph', (route) =>
      json(route, {
        notes: [
          { ...note({ id: 'a', title: '甲' }), x: -1, y: 0, cluster: 0 },
          { ...note({ id: 'b', title: '乙' }), x: 0, y: 1, cluster: 0 },
          { ...note({ id: 'c', title: '丙' }), x: 1, y: -1, cluster: 1 },
        ],
        edges: [{ sourceId: 'a', targetId: 'b', weight: 0.9 }],
        layout: {
          count: 3,
          nNeighbors: 2,
          minDist: 0.1,
          seed: 42,
          generatedAt: '2026-01-02T00:00:00.000Z',
          degraded: false,
          truncated: false,
        },
      }),
    );

    await page.goto('/graph');

    await expect(page.getByRole('heading', { name: '知识图谱' })).toBeVisible();
    await expect(page.getByText('3 节点')).toBeVisible();
    await expect(page.getByText('1 连接')).toBeVisible();
    // The canvas is a WebGL surface: assert the sigma-generated canvas exists and
    // is announced to assistive tech, rather than trying to read pixels.
    await expect(page.getByTestId('graph-canvas')).toBeVisible();
    await expect(page.getByTestId('graph-canvas').locator('canvas').first()).toBeVisible();
  });

  test('explains the empty state when there are too few notes', async ({ page }) => {
    await page.route('**/api/auth/me', (route) => json(route, { user: USER }));
    await page.route('**/api/graph', (route) =>
      json(route, {
        notes: [{ ...note({ id: 'a' }), x: 0, y: 0, cluster: 0 }],
        edges: [],
        layout: {
          count: 1,
          nNeighbors: 2,
          minDist: 0.1,
          seed: 42,
          generatedAt: '2026-01-02T00:00:00.000Z',
          degraded: true,
          truncated: false,
        },
      }),
    );

    await page.goto('/graph');
    await expect(page.getByText('还没有足够的笔记来绘制图谱')).toBeVisible();
  });
});

test.describe('authentication', () => {
  test('shows the wrong-password error instead of sign-in', async ({ page }) => {
    await page.route('**/api/auth/me', (route) =>
      json(
        route,
        { error: { code: 'unauthorized', message: '未登录', requestId: 'test' } },
        401,
      ),
    );
    await page.route('**/api/auth/login', (route) =>
      json(
        route,
        { error: { code: 'unauthorized', message: '凭据无效', requestId: 'test' } },
        401,
      ),
    );

    await page.goto('/login');
    await page.getByLabel('邮箱').fill('gardener@example.com');
    await page.getByLabel('密码').fill('wrong-password');
    await page.getByRole('button', { name: '登录' }).click();

    await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText('邮箱或密码不正确');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('shows the duplicate-email error when registering', async ({ page }) => {
    await page.route('**/api/auth/me', (route) =>
      json(route, { error: { code: 'unauthorized', message: '未登录', requestId: 'test' } }, 401),
    );
    await page.route('**/api/auth/register', (route) =>
      json(route, { error: { code: 'conflict', message: '已存在', requestId: 'test' } }, 409),
    );

    await page.goto('/login');
    await page.getByRole('tab', { name: '注册' }).click();
    await page.getByLabel('邮箱').fill('gardener@example.com');
    await page.getByLabel('密码').fill('a-good-password');
    await page.getByRole('button', { name: '创建账号' }).click();

    await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText('这个邮箱已经注册过了');
  });
});
