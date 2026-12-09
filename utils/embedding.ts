// Model weights download on first use; the note itself stays in the browser
// until the author explicitly posts it to their configured Supabase.
import type { FeatureExtractionPipeline } from '@xenova/transformers';

let extractor: Promise<FeatureExtractionPipeline> | undefined;
async function load() {
  const { env, pipeline } = await import('@xenova/transformers');
  env.allowLocalModels = false;
  return pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
}

export async function embed(text: string): Promise<number[]> {
  extractor ??= load().catch(error => { extractor = undefined; throw error; });
  const result = await (await extractor)(text, { pooling: 'mean', normalize: true });
  const values = Array.from(result.data, Number);
  if (values.length !== 384 || !values.every(Number.isFinite)) throw new Error('向量生成失败');
  return values;
}
