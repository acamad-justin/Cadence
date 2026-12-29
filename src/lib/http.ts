import { NextResponse } from 'next/server';
import { ZodError } from 'zod';

import { isAppError } from '@/db/errors';

export function ok<T>(data: T, status = 200) {
  return NextResponse.json({ data }, { status });
}

export function created<T>(data: T) {
  return NextResponse.json({ data }, { status: 201 });
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  fieldErrors?: Record<string, string>,
  details?: Record<string, unknown>
) {
  return NextResponse.json(
    {
      error: {
        code,
        message,
        ...(fieldErrors ? { fieldErrors } : {}),
        ...(details ? { details } : {}),
      },
    },
    { status }
  );
}

export function handleApiError(error: unknown) {
  if (error instanceof ZodError) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of error.issues) {
      const pathKey = issue.path.join('.') || 'form';
      if (!fieldErrors[pathKey]) fieldErrors[pathKey] = issue.message;
    }
    const firstMessage = error.issues[0]?.message ?? 'Invalid request payload.';
    return errorResponse(400, 'VALIDATION_ERROR', firstMessage, fieldErrors);
  }

  if (isAppError(error)) {
    return errorResponse(error.status, error.code, error.message, undefined, error.details);
  }

  console.error('[cadence-api-error]', error);
  return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected server error occurred.');
}

export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new SyntaxError('Request body must be valid JSON.');
  }
}
