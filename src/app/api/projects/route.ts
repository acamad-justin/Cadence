import { createProjectSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, ok, readJsonBody } from '@/lib/http';

export async function GET() {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const projects = await repo.listProjects(actor);
    return ok(projects);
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
