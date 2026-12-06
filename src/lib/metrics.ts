/**
 * Minimal Prometheus text-format registry.
 *
 * prom-client is a dependency for something we can express in ~60 lines: three
 * metric families and a renderer. Keeping it in-process also means the same
 * registry works under Next's route-handler isolation without a global.
 *
 * Label cardinality is bounded by construction: routes are the literal paths we
 * register (never the raw URL), and statuses are HTTP codes.
 */

type Labels = Record<string, string>;

function labelKey(labels: Labels): string {
  // Sorted so `{a,b}` and `{b,a}` are the same series — otherwise a client that
  // builds labels in a different order splits one metric into two.
  return Object.keys(labels)
    .sort()
    .map((k) => `${k}="${labels[k].replace(/["\\\n]/g, '_')}"`)
    .join(',');
}

class Counter {
  private readonly series = new Map<string, number>();
  constructor(
    readonly name: string,
    readonly help: string,
  ) {}
  inc(labels: Labels = {}, value = 1): void {
    const key = labelKey(labels);
    this.series.set(key, (this.series.get(key) ?? 0) + value);
  }
  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const [labels, value] of this.series) {
      lines.push(`${this.name}${labels ? `{${labels}}` : ''} ${value}`);
    }
    return lines.join('\n');
  }
}

class Gauge {
  private readonly series = new Map<string, number>();
  constructor(
    readonly name: string,
    readonly help: string,
  ) {}
  set(value: number, labels: Labels = {}): void {
    this.series.set(labelKey(labels), value);
  }
  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} gauge`];
    for (const [labels, value] of this.series) {
      lines.push(`${this.name}${labels ? `{${labels}}` : ''} ${value}`);
    }
    return lines.join('\n');
  }
}

export const metrics = {
  httpRequests: new Counter('dg_http_requests_total', 'HTTP requests by route and status.'),
  httpDurationSum: new Counter('dg_http_request_duration_seconds_sum', 'Sum of request durations.'),
  httpDurationCount: new Counter('dg_http_request_duration_seconds_count', 'Count of timed requests.'),
  notesTotal: new Gauge('dg_notes_total', 'Visible notes at last scrape.'),
  embeddingFailures: new Counter('dg_embedding_failures_total', 'Embedding provider failures.'),
};

/** Observation helper so call sites stay one line and label order is irrelevant. */
export function observeRequest(route: string, status: number, durationMs: number): void {
  const labels = { route, status: String(status) };
  metrics.httpRequests.inc(labels);
  metrics.httpDurationCount.inc({ route });
  metrics.httpDurationSum.inc({ route }, durationMs / 1000);
}

export function renderMetrics(): string {
  return [
    metrics.httpRequests.render(),
    metrics.httpDurationSum.render(),
    metrics.httpDurationCount.render(),
    metrics.notesTotal.render(),
    metrics.embeddingFailures.render(),
  ].join('\n\n');
}

/** Test hook: series accumulation is process-global, so tests reset explicitly. */
export function resetMetricsForTests(): void {
  for (const metric of Object.values(metrics)) {
    // Reaching into the private map is acceptable inside the owning module.
    (metric as unknown as { series: Map<string, number> }).series.clear();
  }
}
