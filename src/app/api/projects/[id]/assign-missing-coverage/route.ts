import { z } from 'zod';
import { validateAssignmentProposal, type AssignmentResult } from '@/domain/bulk-assignment';
import { requireAuthenticatedContext } from '@/lib/auth';
import { errorResponse, handleApiError, ok, readJsonBody } from '@/lib/http';

const rowSchema = z.object({
  taskId: z.string().min(1),
  expectedUpdatedAt: z.string().min(1),
  primaryOwnerId: z.string().min(1).optional(),
  reviewerId: z.string().min(1).optional(),
  qaOwnerId: z.string().min(1).optional(),
}).strict();
const schema = z.object({ rows: z.array(rowSchema).min(1).max(200) }).strict();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const workspace = await repo.getProjectWorkspace(id, actor);
    if (!workspace) return errorResponse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    if (!workspace.permissions.canManageProject) return errorResponse(403, 'FORBIDDEN', 'Only project managers can assign missing coverage.');
    const { rows } = schema.parse(await readJsonBody(request));
    if (new Set(rows.map(row => row.taskId)).size !== rows.length) {
      return errorResponse(400, 'DUPLICATE_TASK', 'Each task must occur only once in the assignment preview.');
    }
    const results: AssignmentResult[] = [];
    for (const row of rows) {
      try {
        const detail = await repo.getTaskDetail(row.taskId, actor);
        if (!detail || detail.projectId !== id) {
          results.push({ taskId: row.taskId, applied: false, message: 'Task is unavailable in this project.' });
          continue;
        }
        const error = validateAssignmentProposal(detail, row, detail.projectMembers);
        if (error) {
          results.push({ taskId: row.taskId, applied: false, message: error });
          continue;
        }
        const { taskId, ...input } = row;
        await repo.updateTask(taskId, input, actor);
        results.push({ taskId, applied: true, message: 'Assignments saved.' });
      } catch {
        // A later failure may occur after the assignment itself is saved (e.g. history).
        // Read back, never silently claim that a failed response left the row unchanged.
        const detail = await repo.getTaskDetail(row.taskId, actor).catch(() => null);
        const saved = detail?.projectId === id && (!row.primaryOwnerId || detail.primaryOwnerId === row.primaryOwnerId)
          && (!row.reviewerId || detail.reviewerId === row.reviewerId) && (!row.qaOwnerId || detail.qaOwnerId === row.qaOwnerId);
        results.push({ taskId: row.taskId, applied: Boolean(saved), message: saved ? 'Selected assignments are saved. Refresh for the latest history.' : 'Could not verify all assignments. Refresh before trying again.' });
      }
    }
    return ok(results);
  } catch (error) {
    return handleApiError(error);
  }
}
