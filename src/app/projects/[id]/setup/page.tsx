import { Suspense } from 'react';
import { ProjectLaunchWizard } from '@/features/projects/ProjectLaunchWizard';
import { LoadingState } from '@/components/ui/StateViews';

export default async function ProjectSetupPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <Suspense fallback={<LoadingState label="Loading project setup..." />}>
      <ProjectLaunchWizard key={id} projectId={id} />
    </Suspense>
  );
}
