import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { DEMO_IDS } from '@/db/seed-data';
import { parseBulkPlanText, validateProjectPlan, EXAMPLE_REMEDIATION_PLAN } from '@/domain/templates';
import type { ProjectPlanPayload, ProjectPlanTask } from '@/domain/types';

const validTask = (refKey: string, title: string, dependsOn: string[] = []): ProjectPlanTask => ({
  refKey, title, dependsOn, priority: 'medium', estimatedHours: null,
});
const plan = (tasks: ProjectPlanTask[]): ProjectPlanPayload => ({ roles: [], phases: [], tasks });

describe('Bulk dependency integrity', () => {
  it('rejects circular Markdown and JSON plans, including title/ref-key aliases', () => {
    const markdown = parseBulkPlanText('# Sample phase\n- First task | after: Second task\n- Second task | after: First task');
    expect(validateProjectPlan(markdown.plan!).errors).toEqual(expect.arrayContaining([expect.stringMatching(/circular loop/i)]));
    const cyclic = plan([
      validTask('A', 'First task', ['B']),
      validTask('B', 'Second task', ['third task']),
      validTask('C', 'Third task', [' first TASK ']),
    ]);
    expect(validateProjectPlan(cyclic).errors).toEqual(expect.arrayContaining([expect.stringMatching(/circular loop/i)]));
    expect(validateProjectPlan(EXAMPLE_REMEDIATION_PLAN).errors).toEqual([]);
  });

  it('rejects self edges, duplicate aliases and references, and unknown prerequisites', () => {
    const invalidPlans = [
      [plan([validTask('A', 'First task', ['first TASK'])]), /itself/i],
      [plan([validTask('A', 'First task'), validTask('a', 'Second task')]), /ambiguous/i],
      [plan([validTask('A', 'First task'), validTask('first task', 'Second task')]), /ambiguous/i],
      [plan([validTask('A', 'First task'), validTask('B', 'FIRST TASK')]), /ambiguous/i],
      [plan([validTask('A', 'First task'), validTask('B', 'Second task', ['A', 'First task'])]), /repeats prerequisite/i],
      [plan([validTask('A', 'First task', ['missing'])]), /unknown prerequisite/i],
    ] as const;
    for (const [invalid, match] of invalidPlans) {
      expect(validateProjectPlan(invalid).errors).toEqual(expect.arrayContaining([expect.stringMatching(match)]));
    }
    const phases: ProjectPlanPayload = {
      roles: [], tasks: [],
      phases: [
        { title: 'First phase', refKey: 'x', dependsOn: ['y'], priority: 'medium' },
        { title: 'Second phase', refKey: 'y', dependsOn: ['First phase'], priority: 'medium' },
      ],
    };
    expect(validateProjectPlan(phases).errors).toEqual(expect.arrayContaining([expect.stringMatching(/circular loop/i)]));
    expect(validateProjectPlan({ ...phases, phases: [{ title: 'First phase', refKey: 'x', dependsOn: ['x'], priority: 'medium' }] }).errors).toEqual(expect.arrayContaining([expect.stringMatching(/itself/i)]));
    expect(validateProjectPlan({ ...plan([validTask('A', 'First task')]), tasks: [{ ...validTask('A', 'First task'), phaseRef: 'missing' }] }).errors).toEqual(expect.arrayContaining([expect.stringMatching(/unknown or ambiguous phase/i)]));
  });

  it('ignores bold headings and detail fields in Markdown instead of importing them as tasks', () => {
    const parsed = parseBulkPlanText('**Overview**\n# Sample phase\n- First task\n  **Acceptance criteria:** Test passed.\n* Second task');
    expect(parsed.plan?.tasks.map(task => task.title)).toEqual(['First task', 'Second task']);
  });

  it('does not create any rows or activity for invalid imports; applies a valid DAG', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    try {
      const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
      const project = await repo.createProject({ key: 'DAG', name: 'DAG', summary: 'Dependency import test' }, admin);
      const invalid: ProjectPlanPayload = {
        ...plan([validTask('a','First task',['b']), validTask('b','Second task',['a'])]),
        roles: [{ name: 'Uncreated role' }], phases: [{ title: 'Uncreated phase', priority: 'medium' }],
      };
      const before = await repo.getProjectWorkspace(project.id, admin);
      const preview = await repo.applyProjectPlan(project.id, { plan: invalid, dryRun: true }, admin);
      expect(preview.errors).toEqual(expect.arrayContaining([expect.stringMatching(/circular loop/i)]));
      const attempted = await repo.applyProjectPlan(project.id, { plan: invalid }, admin);
      expect(attempted.dryRun).toBe(true);
      expect(attempted.errors).not.toHaveLength(0);
      const after = await repo.getProjectWorkspace(project.id, admin);
      expect(after?.tasks).toEqual(before?.tasks);
      expect(after?.phases).toEqual(before?.phases);
      expect(await repo.listProjectRoleSlots(project.id)).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Uncreated role' })]));
      const applied = await repo.applyProjectPlan(project.id, { plan: plan([
        validTask('a', 'First task'), validTask('b', 'Second task', ['a']), validTask('c','Third task',['First task', 'b']),
      ]) }, admin);
      expect(applied.errors).toEqual([]);
      expect(applied.tasksCreated).toBe(3);
      expect(applied.dependenciesLinked).toBe(3);
    } finally { repo.close(); }
  });

  it('protects the stored graph on direct SQLite INSERT and UPDATE', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'cadence-dependency-guard-'));
    const filepath = path.join(directory, 'test.sqlite');
    const repo = new SqliteCadenceRepository(filepath, { seedIfEmpty: false });
    let database: DatabaseSync | undefined;
    try {
      const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
      const project = await repo.createProject({ key: 'RAW', name: 'Direct edge test', summary: 'Synthetic fixture' }, admin);
      const applied = await repo.applyProjectPlan(project.id, { plan: plan([
        validTask('a','First task',['b']), validTask('b','Second task',['c']), validTask('c','Third task'),
      ]) }, admin);
      expect(applied.dependenciesLinked).toBe(2);
      const workspace = (await repo.getProjectWorkspace(project.id, admin))!;
      const [a,b,c] = ['First task','Second task','Third task'].map(t => workspace.tasks.find(task => task.title === t)!.id);
      database = new DatabaseSync(filepath);
      const insert = database.prepare('INSERT INTO task_dependencies (task_id, depends_on_task_id, created_at) VALUES (?, ?, ?)');
      expect(() => insert.run(c!,a!,new Date().toISOString())).toThrow(/circular task dependency/i);
      expect(() => insert.run(c!,c!,new Date().toISOString())).toThrow(/itself/i);
      expect(() => database!.prepare('UPDATE task_dependencies SET task_id = ? WHERE task_id = ? AND depends_on_task_id = ?').run(c!,a!,b!)).toThrow(/circular task dependency/i);
      expect(database.prepare('SELECT COUNT(*) AS n FROM task_dependencies').get()?.n).toBe(2);
    } finally {
      database?.close();
      repo.close();
      rmSync(filepath, { force: true });
      rmSync(filepath + '-wal', { force: true });
      rmSync(filepath + '-shm', { force: true });
      rmdirSync(directory);
    }
  });
});
