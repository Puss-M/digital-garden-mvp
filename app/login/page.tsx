import type { Metadata } from 'next';
import { LoginForm } from '@/src/ui/LoginForm';

export const metadata: Metadata = {
  title: '登录',
  robots: { index: false, follow: false },
};

export default function LoginPage() {
  return <LoginForm />;
}
