import { cookies } from 'next/headers';

import { getDemoSqliteRepository, getRuntimeMode } from '@/db';
import { switchDemoActorSchema } from '@/domain/schemas';
import { DEMO_ACTOR_COOKIE } from '@/lib/auth';
import { errorResponse, handleApiError, ok, readJsonBody } from '@/lib/http';

export async function POST(request: Request) {
  try {
    if (getRuntimeMode() !== 'demo') {
      return errorResponse(403, 'DEMO_MODE_DISABLED', 'Persona switching is only available in local synthetic demo mode.');
    }

    const body = await readJsonBody(request);
    const parsed = switchDemoActorSchema.parse(body);
    const repo = getDemoSqliteRepository();
    const member = await repo.getMemberById(parsed.memberId);

    if (!member) {
      return errorResponse(404, 'MEMBER_NOT_FOUND', 'Selected demo persona does not exist.');
    }

    const cookieStore = await cookies();
    cookieStore.set(DEMO_ACTOR_COOKIE, member.id, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 14,
    });

    return ok({ actor: member });
  } catch (error) {
    return handleApiError(error);
  }
}
