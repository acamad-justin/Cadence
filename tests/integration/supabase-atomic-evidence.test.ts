import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import type { TaskDetail, WorkspaceMember } from '@/domain/types';
import { SupabaseCadenceRepository } from '@/db/supabase-repository';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { DEMO_IDS } from '@/db/seed-data';

const actor = { id: 'dev', workspaceRole: 'member' } as WorkspaceMember;
const task = {
  id: 'task',
  projectId: 'project',
  status: 'in_progress',
  primaryOwnerId: actor.id,
  reviewerId: 'reviewer',
  qaOwnerId: 'qa',
  isBlocked: false,
  dependencies: [],
  supporters: [],
  linkCount: 0,
  projectRequireReviewEvidence: true,
} as unknown as TaskDetail;
const evidenceLink = { label: 'PR #42', url: 'https://github.com/example/cadence/pull/42' };
const submissionSummary = 'Implemented and tested the endpoint.';

function makeRepository(rpcError: { message: string; code: string } | null) {
  const rpc = vi.fn().mockResolvedValue({ error: rpcError });
  const from = vi.fn();
  const repository = new SupabaseCadenceRepository({ rpc, from } as unknown as SupabaseClient);
  vi.spyOn(repository, 'getTaskDetail').mockResolvedValueOnce(task).mockResolvedValue({ ...task, status: 'review' });
  vi.spyOn(repository, 'getProjectRole').mockResolvedValue('developer');
  const addLink = vi.spyOn(repository, 'addLink');
  return { repository, rpc, from, addLink };
}

describe('Supabase atomic review submission', () => {
  it('sends evidence and transition in one RPC, then reads the updated task', async () => {
    const { repository, rpc, from, addLink } = makeRepository(null);
    const result = await repository.transitionTask(task.id, 'review', '', actor, { evidenceLink, submissionSummary });
    expect(result.status).toBe('review');
    expect(rpc).toHaveBeenCalledExactlyOnceWith('cadence_transition_task', {
      p_task_id: task.id,
      p_target_status: 'review',
      p_note: '',
      p_allow_dependency_override: false,
      p_submission_summary: submissionSummary,
      p_evidence_label: evidenceLink.label,
      p_evidence_url: evidenceLink.url,
    });
    expect(addLink).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it('does not insert evidence separately when the database rejects a stale transition', async () => {
    const { repository, rpc, from, addLink } = makeRepository({ code: '23514', message: 'Task changed concurrently.' });
    await expect(repository.transitionTask(task.id, 'review', '', actor, { evidenceLink, submissionSummary }))
      .rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(addLink).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(repository.getTaskDetail).toHaveBeenCalledTimes(1);
  });

  it('rejects evidence outside review submission and invalid evidence before any RPC', async () => {
    const { repository, rpc } = makeRepository(null);
    await expect(repository.transitionTask(task.id, 'ready', '', actor, { evidenceLink }))
      .rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    await expect(repository.transitionTask(task.id, 'review', '', actor, {
      evidenceLink: { label: 'Unsafe link', url: 'javascript:alert(1)' },
      submissionSummary,
    })).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('matches SQLite validation and records review evidence and check-in together', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    try {
      const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
      const dev = await repo.createMember({ displayName: 'Dev', email: 'atomic-dev@team.local', workspaceRole: 'member' }, admin);
      const project = await repo.createProject({ key: 'EV', name: 'Evidence', summary: 'Review evidence regression' }, admin);
      await repo.upsertProjectMember(project.id, dev.id, 'backend', admin);
      await repo.updateProject(project.id, { requireReviewEvidence: true }, admin);
      const item = await repo.createTask({
        projectId: project.id, title: 'Atomic evidence work', status: 'ready', primaryOwnerId: dev.id, reviewerId: admin.id,
      }, admin);
      await expect(repo.transitionTask(item.id, 'in_progress', '', dev, { evidenceLink }))
        .rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
      await repo.transitionTask(item.id, 'in_progress', '', dev);
      await expect(repo.transitionTask(item.id, 'review', '', dev, {
        evidenceLink: { label: 'Bad', url: 'javascript:alert(1)' },
        submissionSummary,
      })).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
      const unchanged = (await repo.getTaskDetail(item.id, dev))!;
      expect(unchanged.status).toBe('in_progress');
      expect(unchanged.links).toHaveLength(0);
      expect(unchanged.checkins).toHaveLength(0);
      const submitted = await repo.transitionTask(item.id, 'review', '', dev, { evidenceLink, submissionSummary });
      expect(submitted.status).toBe('review');
      expect(submitted.links).toHaveLength(1);
      expect(submitted.links[0]?.url).toBe(evidenceLink.url);
      expect(submitted.checkins[0]?.evidenceUrl).toBe(evidenceLink.url);
    } finally {
      repo.close();
    }
  });
});
