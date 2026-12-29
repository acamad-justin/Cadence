'use client';

import Link from 'next/link';

import { useSession } from '@/components/shell/SessionProvider';
import { EmptyState, LoadingState } from '@/components/ui/StateViews';
import { SetupWizard } from '@/features/onboarding/SetupWizard';

export default function SetupPage() {
  const { session, loading } = useSession();

  if (loading) return <LoadingState label="Loading setup wizard..." />;

  const role = session?.actor?.workspaceRole;
  const canManage = role === 'admin' || role === 'lead';

  if (!canManage) {
    return (
      <div className="max-w-xl mx-auto py-8">
        <EmptyState
          title="Setup is managed by workspace Admins and Leads"
          description="Ask your workspace Admin or Lead if changes are needed."
          action={
            <Link href="/" className="cadence-btn-secondary text-xs">
              Return to Overview
            </Link>
          }
        />
      </div>
    );
  }

  return <SetupWizard revisit />;
}
