import type { Metadata } from 'next';
import { GardenFeed } from '@/src/ui/GardenFeed';

export const metadata: Metadata = {
  title: '信息流',
};

/**
 * The feed is a client island: the garden's data is per-viewer and live, so
 * rendering it on the server would only duplicate the work behind a cookie read.
 */
export default function HomePage() {
  return <GardenFeed />;
}
