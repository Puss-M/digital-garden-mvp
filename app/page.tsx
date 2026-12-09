import { redirect } from 'next/navigation';
import { configured } from '../utils/supabase';
import LiveFeed from './LiveFeed';

export default function Home() {
  if (!configured) redirect('/graph?demo=1');
  return <LiveFeed />;
}
