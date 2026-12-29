import { z } from 'zod';

const safeHttpUrl = z
  .string()
  .trim()
  .url('Enter a valid URL starting with http:// or https://')
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Only http:// and https:// URLs are allowed');

const optionalDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format')
  .nullable()
  .optional();

export const workspaceRoleSchema = z.enum(['admin', 'lead', 'member', 'viewer']);

export const onboardingStepSchema = z.enum(['workspace', 'team', 'project', 'responsibilities', 'completed']);

export const phaseStatusSchema = z.enum(['planned', 'active', 'blocked', 'completed']);

export const estimateUnitSchema = z.enum(['hours', 'days', 'weeks']);

export const updateOnboardingSchema = z.object({
  step: onboardingStepSchema,
  projectId: z.string().trim().nullable().optional(),
  complete: z.boolean().optional(),
});

export const updateMemberProfileSchema = z.object({
  displayName: z.string().trim().min(2, 'Display name must be at least 2 characters').max(80).optional(),
  title: z.string().trim().max(80).optional(),
  workspaceRole: workspaceRoleSchema.optional(),
});

export const createRoleSlotSchema = z.object({
  name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(60),
  description: z.string().trim().max(300).optional().default(''),
});

export const updateRoleSlotSchema = z.object({
  name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(60).optional(),
  description: z.string().trim().max(300).optional(),
  displayOrder: z.coerce.number().int().min(0).max(500).optional(),
});

export const assignRoleSlotSchema = z.object({
  memberId: z.string().trim().min(1, 'Select a team member'),
});

export const assignRoleSlotTasksSchema = z.object({
  memberId: z.string().trim().min(1, 'Select a team member'),
  taskIds: z.array(z.string().trim().min(1)).min(1, 'Select at least one waiting task'),
});

export const createPhaseSchema = z.object({
  title: z.string().trim().min(2, 'Phase title must be at least 2 characters').max(100),
  objective: z.string().trim().max(600).optional().default(''),
  estimatedTimespan: z.string().trim().max(60).optional().default(''),
  startDate: optionalDate,
  targetDate: optionalDate,
  priority: z.enum(['urgent', 'high', 'medium', 'low']).optional().default('medium'),
  status: phaseStatusSchema.optional().default('planned'),
  dependsOnPhaseIds: z.array(z.string().trim().min(1)).optional().default([]),
});

export const updatePhaseSchema = z.object({
  title: z.string().trim().min(2, 'Phase title must be at least 2 characters').max(100).optional(),
  objective: z.string().trim().max(600).optional(),
  estimatedTimespan: z.string().trim().max(60).optional(),
  startDate: optionalDate,
  targetDate: optionalDate,
  priority: z.enum(['urgent', 'high', 'medium', 'low']).optional(),
  status: phaseStatusSchema.optional(),
  dependsOnPhaseIds: z.array(z.string().trim().min(1)).optional(),
});

export const reorderPhasesSchema = z.object({
  phaseIds: z.array(z.string().trim().min(1)).min(1),
});

export const projectRoleSchema = z.enum([
  'project_lead',
  'backend',
  'frontend',
  'database',
  'qa',
  'designer',
  'flexible',
  'developer',
  'intern',
  'qa_lead',
  'reviewer',
  'stakeholder',
]);

const optionalEstimatedHours = z.preprocess((value) => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  return value;
}, z.coerce.number().min(0.5, 'Minimum estimate is 0.5h').max(160, 'Maximum estimate is 160h').nullable().optional());

export const taskStatusSchema = z.enum(['backlog', 'ready', 'in_progress', 'review', 'qa', 'done']);

export const taskPrioritySchema = z.enum(['urgent', 'high', 'medium', 'low']);

export const availabilityStatusSchema = z.enum(['available', 'focused', 'limited', 'out_of_office']);

export const projectStatusSchema = z.enum(['active', 'on_hold', 'completed', 'archived']);

export const projectLifecycleStageSchema = z.enum(['planning', 'ready_to_launch', 'active', 'completed']);

export const projectSetupStepSchema = z.enum([
  'details',
  'responsibilities',
  'phases',
  'tasks',
  'readiness',
  'launch',
]);

export const evidenceKindSchema = z.enum(['github_pr', 'github_issue', 'figma', 'google_doc', 'url']);

export const createProjectSchema = z.object({
  key: z
    .string()
    .trim()
    .min(2, 'Project key must be 2 to 8 characters')
    .max(8, 'Project key must be 2 to 8 characters')
    .regex(/^[A-Za-z0-9]+$/, 'Project key must contain letters or numbers only')
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2, 'Project name is required').max(80),
  summary: z.string().trim().min(4, 'Add a short project summary').max(400),
  targetDate: optionalDate,
});

export const updateProjectSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  summary: z.string().trim().min(4).max(400).optional(),
  status: projectStatusSchema.optional(),
  targetDate: optionalDate,
  lifecycleStage: projectLifecycleStageSchema.optional(),
  setupStep: projectSetupStepSchema.optional(),
  completeSetup: z.boolean().optional(),
  requireReviewEvidence: z.boolean().optional(),
});

export const upsertProjectMemberSchema = z.object({
  memberId: z.string().trim().min(1, 'Select a member'),
  projectRole: projectRoleSchema,
});

export const createMilestoneSchema = z.object({
  title: z.string().trim().min(2, 'Milestone title is required').max(100),
  description: z.string().trim().max(400).optional().default(''),
  targetDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
  status: z.enum(['planned', 'active', 'completed']).optional().default('planned'),
});

export const createTaskSchema = z.object({
  projectId: z.string().trim().min(1, 'Select a project'),
  milestoneId: z.string().trim().nullable().optional(),
  phaseId: z.string().trim().nullable().optional(),
  responsibleRoleId: z.string().trim().nullable().optional(),
  supportingRoleIds: z.array(z.string().trim().min(1)).optional().default([]),
  title: z.string().trim().min(3, 'Title must be at least 3 characters').max(140),
  description: z.string().trim().max(2000).optional().default(''),
  acceptanceCriteria: z.string().trim().max(2000).optional().default(''),
  status: z.enum(['backlog', 'ready', 'in_progress']).optional().default('backlog'),
  priority: taskPrioritySchema.optional().default('medium'),
  primaryOwnerId: z.string().trim().nullable().optional(),
  supporterIds: z.array(z.string().trim().min(1)).optional().default([]),
  reviewerId: z.string().trim().nullable().optional(),
  qaOwnerId: z.string().trim().nullable().optional(),
  estimatedHours: optionalEstimatedHours,
  estimateUnit: estimateUnitSchema.optional().default('hours'),
  dueDate: optionalDate,
  dependsOnTaskIds: z.array(z.string().trim().min(1)).optional().default([]),
  initialLink: z
    .object({
      label: z.string().trim().min(2, 'Link label is required').max(100),
      url: safeHttpUrl,
    })
    .nullable()
    .optional(),
});

export const updateTaskSchema = z.object({
  milestoneId: z.string().trim().nullable().optional(),
  phaseId: z.string().trim().nullable().optional(),
  responsibleRoleId: z.string().trim().nullable().optional(),
  supportingRoleIds: z.array(z.string().trim().min(1)).optional(),
  title: z.string().trim().min(3).max(140).optional(),
  description: z.string().trim().max(2000).optional(),
  acceptanceCriteria: z.string().trim().max(2000).optional(),
  priority: taskPrioritySchema.optional(),
  primaryOwnerId: z.string().trim().nullable().optional(),
  supporterIds: z.array(z.string().trim().min(1)).optional(),
  reviewerId: z.string().trim().nullable().optional(),
  qaOwnerId: z.string().trim().nullable().optional(),
  estimatedHours: optionalEstimatedHours,
  estimateUnit: estimateUnitSchema.optional(),
  dueDate: optionalDate,
});

export const transitionTaskSchema = z.object({
  targetStatus: taskStatusSchema,
  note: z.string().trim().max(800).optional().default(''),
  allowDependencyOverride: z.boolean().optional().default(false),
  submissionSummary: z.string().trim().max(800).optional(),
  evidenceLink: z
    .object({
      label: z.string().trim().min(2, 'Link label is required').max(100),
      url: safeHttpUrl,
    })
    .nullable()
    .optional(),
});

export const requestCoverageSchema = z.object({
  gate: z.enum(['reviewer', 'qa', 'both']),
  note: z.string().trim().max(400).optional().default(''),
});

export const projectPlanSchema = z.object({
  roles: z
    .array(
      z.object({
        name: z.string().trim().min(2).max(60),
        description: z.string().trim().max(300).optional().default(''),
      })
    )
    .max(30)
    .default([]),
  phases: z
    .array(
      z.object({
        refKey: z.string().trim().max(80).optional(),
        title: z.string().trim().min(2).max(100),
        objective: z.string().trim().max(600).optional().default(''),
        estimatedTimespan: z.string().trim().max(60).optional().default(''),
        priority: taskPrioritySchema.optional().default('medium'),
        dependsOn: z.array(z.string().trim().max(100)).optional().default([]),
      })
    )
    .max(30)
    .default([]),
  tasks: z
    .array(
      z.object({
        refKey: z.string().trim().max(80).optional(),
        title: z.string().trim().min(3).max(140),
        phaseRef: z.string().trim().max(100).optional(),
        responsibleRole: z.string().trim().max(60).optional(),
        supportingRoles: z.array(z.string().trim().max(60)).optional().default([]),
        priority: taskPrioritySchema.optional().default('medium'),
        description: z.string().trim().max(2000).optional().default(''),
        acceptanceCriteria: z.string().trim().max(2000).optional().default(''),
        estimatedHours: optionalEstimatedHours,
        estimateUnit: estimateUnitSchema.optional().default('hours'),
        dependsOn: z.array(z.string().trim().max(140)).optional().default([]),
      })
    )
    .max(120)
    .default([]),
});

export const createTemplateSchema = z.object({
  name: z.string().trim().min(2, 'Template name must be at least 2 characters').max(100),
  description: z.string().trim().max(500).optional().default(''),
  sourceProjectId: z.string().trim().min(1).optional(),
  plan: projectPlanSchema.optional(),
});

export const applyProjectPlanSchema = z.object({
  templateId: z.string().trim().min(1).optional(),
  plan: projectPlanSchema.optional(),
  dryRun: z.boolean().optional().default(false),
});

export const updateBlockerSchema = z.discriminatedUnion('isBlocked', [
  z.object({
    isBlocked: z.literal(true),
    reason: z.string().trim().min(4, 'Blocker reason is required (at least 4 characters)').max(500),
    ownerId: z.string().trim().min(1, 'Assign an owner responsible for clearing this blocker'),
    nextAction: z.string().trim().min(4, 'Describe the next action to unblock').max(500),
  }),
  z.object({
    isBlocked: z.literal(false),
    resolutionNote: z.string().trim().max(500).optional().default(''),
  }),
]);

export const addDependencySchema = z.object({
  dependsOnTaskId: z.string().trim().min(1, 'Select a prerequisite task'),
});

export const addLinkSchema = z.object({
  label: z.string().trim().min(2, 'Label is required').max(100),
  url: safeHttpUrl,
  kind: evidenceKindSchema.optional(),
});

export const createCheckinSchema = z.object({
  summary: z.string().trim().min(4, 'Write a short progress update').max(800),
  nextAction: z.string().trim().min(3, 'Specify the next action').max(400),
  evidenceUrl: safeHttpUrl.or(z.literal('')).nullable().optional(),
  blocker: z
    .object({
      reason: z.string().trim().min(4, 'Blocker reason is required').max(500),
      ownerId: z.string().trim().min(1, 'Select a blocker owner'),
      nextAction: z.string().trim().min(4, 'Next action is required').max(500),
    })
    .nullable()
    .optional(),
});

export const updateAvailabilitySchema = z.object({
  availabilityStatus: availabilityStatusSchema,
  weeklyCapacityHours: z.coerce.number().min(0, 'Capacity cannot be negative').max(60, 'Maximum weekly capacity is 60h'),
  availabilityNote: z.string().trim().max(240).optional().default(''),
});

export const createInvitationSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').transform((v) => v.toLowerCase()),
  workspaceRole: workspaceRoleSchema,
});

export const createMemberSchema = z.object({
  displayName: z.string().trim().min(2, 'Display name must be at least 2 characters').max(80),
  email: z.string().trim().email('Enter a valid email address').transform((v) => v.toLowerCase()),
  title: z.string().trim().max(80).optional().default(''),
  workspaceRole: workspaceRoleSchema,
  availabilityStatus: availabilityStatusSchema.optional().default('available'),
  weeklyCapacityHours: z.coerce.number().min(0, 'Capacity cannot be negative').max(60, 'Maximum weekly capacity is 60h').optional().default(32),
  availabilityNote: z.string().trim().max(240).optional().default(''),
});

export const switchDemoActorSchema = z.object({
  memberId: z.string().trim().min(1, 'Select a demo persona'),
});
