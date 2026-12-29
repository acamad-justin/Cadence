import { createProjectSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, timedOk, readJsonBody } from '@/lib/http';

export async function GET() {
  const startedAt = performance.now();
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const authenticatedAt = performance.now();
    const projects = await repo.listProjects(actor);
    return timedOk(projects, startedAt, authenticatedAt, actor);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = createProjectSchema.parse(body);
    const project = await repo.createProject(parsed, actor);
    return created(project);
  } catch (error) {
    return handleApiError(error);
  }
}
