'use client';

import { useSession } from '@/components/shell/SessionProvider';
import { LoadingState } from '@/components/ui/StateViews';
import { ExecutiveDashboard } from '@/features/dashboard/ExecutiveDashboard';
import { MyWorkView } from '@/features/my-work/MyWorkView';

export function HomeRouter() {
  const { session, loading } = useSession();

  if (loading && !session) {
    return <LoadingState label="Loading workspace..." />;
  }

  if (session?.actor?.workspaceRole === 'member') {
    return <MyWorkView />;
  }

  return <ExecutiveDashboard />;
}
