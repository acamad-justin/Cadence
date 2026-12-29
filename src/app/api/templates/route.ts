import { createTemplateSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, ok, readJsonBody } from '@/lib/http';

export async function GET() {
  try {
    const { repo } = await requireAuthenticatedContext();
    const templates = await repo.listTemplates();
    return ok(templates);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = createTemplateSchema.parse(body);
    const template = await repo.createTemplate(parsed, actor);
    return created(template);
  } catch (error) {
    return handleApiError(error);
  }
}
