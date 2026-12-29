'use client';

import { useEffect, useState, type FormEvent } from 'react';

import { EXAMPLE_REMEDIATION_PLAN, parseBulkPlanText, validateProjectPlan } from '@/domain/templates';
import type { ProjectPlanApplyResult, ProjectPlanPayload, ProjectTemplate } from '@/domain/types';
import { apiRequest } from '@/lib/api-client';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { ProjectPlanPreview } from './ProjectPlanPreview';

interface ProjectTemplateModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  projectName: string;
  onApplied: () => void | Promise<void>;
}

const OUTLINE_PLACEHOLDER = `# Phase A: Release Blockers (2-3 weeks) [urgent]
- Audit authorization rules | role: Backend | priority: urgent | est: 8h
- Add migration safety checks | role: Database | priority: high | est: 6h | after: Audit authorization rules

# Phase B: Pilot Readiness (3-4 weeks) [high]
- Polish empty and mobile states | role: Frontend | priority: high | est: 8h | after: Audit authorization rules`;

export function ProjectTemplateModal({
  open,
  onClose,
  projectId,
  projectName,
  onApplied,
}: ProjectTemplateModalProps) {
  const [tab, setTab] = useState<'templates' | 'import'>('templates');
  const [templates, setTemplates] = useState<ProjectTemplate[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);

  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [rawInput, setRawInput] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ProjectPlanApplyResult | null>(null);
  const [previewPlan, setPreviewPlan] = useState<ProjectPlanPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    apiRequest<ProjectTemplate[]>('/api/templates')
      .then((list) => {
        if (!active) return;
        setTemplates(list);
        setError(null);
        setSuccess(null);
        setPreview(null);
        setSelectedTemplateId((current) => list.some((template) => template.id === current) ? current : (list[0]?.id ?? null));
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load templates.');
      })
      .finally(() => {
        if (active) setLoadingTemplates(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  const handleLoadExample = () => {
    setTab('import');
    setRawInput(JSON.stringify(EXAMPLE_REMEDIATION_PLAN, null, 2));
    setParseError(null);
    setPreview(null);
    setSuccess(null);
  };

  const handlePreview = async (source: { templateId?: string; plan?: ProjectPlanPayload }) => {
    setBusy(true);
    setError(null);
    setSuccess(null);
    setPreview(null);
    const plan = source.plan ?? templates.find((template) => template.id === source.templateId)?.plan;
    if (!plan) {
      setError('The selected plan is no longer available.');
      setBusy(false);
      return;
    }
    try {
      const result = await apiRequest<ProjectPlanApplyResult>(`/api/projects/${projectId}/apply-template`, {
        method: 'POST',
        body: JSON.stringify({ ...source, dryRun: true }),
      });
      setPreviewPlan(plan);
      setPreview(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to validate plan.');
    } finally {
      setBusy(false);
    }
  };

  const handleParseAndPreview = async (e: FormEvent) => {
    e.preventDefault();
    const { plan, error: pErr } = parseBulkPlanText(rawInput);
    if (pErr || !plan) {
      setParseError(pErr ?? 'Could not parse plan.');
      setPreview(null);
      return;
    }
    const localCheck = validateProjectPlan(plan);
    setParseError(localCheck.errors.length > 0 ? localCheck.errors[0]! : null);
    await handlePreview({ plan });
  };

  const handleConfirmApply = async () => {
    if (!preview || preview.errors.length || !previewPlan) return;
    setBusy(true);
    setError(null);
    try {
      const payload =
        tab === 'templates' && selectedTemplateId
          ? { templateId: selectedTemplateId, dryRun: false }
          : previewPlan
            ? { plan: previewPlan, dryRun: false }
            : null;
      if (!payload) return;
      const result = await apiRequest<ProjectPlanApplyResult>(`/api/projects/${projectId}/apply-template`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (result.dryRun || result.errors.length) {
        setPreview(result);
        setError(result.errors[0] ?? 'The plan was not applied. Review and retry.');
        return;
      }
      setSuccess(
        `Added ${result.rolesCreated} role(s), ${result.phasesCreated} phase(s), ${result.tasksCreated} task(s), and ${result.dependenciesLinked} task dependency link(s). ${result.autoAssignedTasks} task(s) automatically assigned to their responsible role teammate; ${result.tasksCreated - result.autoAssignedTasks} still need an owner. Reviewer and QA assignments remain separate.`
      );
      setPreview(null);
      if (tab === 'import') setRawInput('');
      await onApplied();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply plan.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Apply template or import plan"
      description={`Add reusable roles, phases, and tasks to ${projectName}. Individual owners and historical approvals are never copied.`}
      maxWidthClass="max-w-3xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2" style={{ borderBottom: '1px solid var(--border-default)' }}>
          <div className="flex gap-1" role="tablist">
            {(
              [
                ['templates', `Saved templates (${templates.length})`],
                ['import', 'Bulk plan / Import'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                disabled={busy}
                aria-selected={tab === key}
                onClick={() => {
                  setTab(key);
                  setPreview(null);
                  setError(null);
                }}
                className="px-3 py-2 text-xs font-medium cadence-tap-target"
                style={{
                  color: tab === key ? 'var(--accent-text)' : 'var(--ink-secondary)',
                  borderBottom: tab === key ? '2px solid var(--accent-fill)' : '2px solid transparent',
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <button type="button" disabled={busy} onClick={handleLoadExample} className="text-xs underline mb-1" style={{ color: 'var(--accent-text)' }}>
            Load phased remediation example
          </button>
        </div>

        {error ? (
          <p className="p-3 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)', border: '1px solid var(--status-danger-border)' }}>
            {error}
          </p>
        ) : null}
        {success ? (
          <p className="p-3 rounded text-xs" role="status" style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)', border: '1px solid var(--status-ok-border)' }}>
            {success}
          </p>
        ) : null}

        {!preview && (tab === 'templates' ? (
          <div className="space-y-3">
            {loadingTemplates ? (
              <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>Loading saved templates...</p>
            ) : templates.length === 0 ? (
              <div className="p-4 rounded text-xs space-y-2" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}>
                <p className="font-medium" style={{ color: 'var(--ink-primary)' }}>No saved templates yet.</p>
                <p style={{ color: 'var(--ink-secondary)' }}>
                  Save any existing project structure as a template from its header menu, or switch to Bulk plan / Import to preview a structured outline.
                </p>
              </div>
            ) : (
              <>
                <ul className="space-y-2">
                  {templates.map((tpl) => {
                    const selected = selectedTemplateId === tpl.id;
                    return (
                      <li key={tpl.id}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setSelectedTemplateId(tpl.id);
                            setPreview(null);
                          }}
                          className="w-full text-left p-3 rounded transition-colors"
                          style={{
                            backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                            border: `1px solid ${selected ? 'var(--accent-fill)' : 'var(--border-default)'}`,
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>{tpl.name}</span>
                            <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {tpl.plan.phases.length} phases · {tpl.plan.tasks.length} tasks
                            </span>
                          </div>
                          {tpl.description ? (
                            <p className="text-xs mt-1" style={{ color: 'var(--ink-secondary)' }}>{tpl.description}</p>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy || !selectedTemplateId}
                    onClick={() => selectedTemplateId && void handlePreview({ templateId: selectedTemplateId })}
                    className="cadence-btn-secondary text-xs"
                  >
                    {busy ? 'Validating...' : 'Preview changes'}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <form onSubmit={(e) => void handleParseAndPreview(e)} className="space-y-3">
            <div>
              <label htmlFor="bulk-plan-input" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Paste JSON plan or Markdown outline
              </label>
              <textarea
                id="bulk-plan-input"
                rows={8}
                disabled={busy}
                value={rawInput}
                onChange={(e) => {
                  setRawInput(e.target.value);
                  setPreview(null);
                  setParseError(null);
                }}
                placeholder={OUTLINE_PLACEHOLDER}
                className="cadence-input w-full text-xs font-mono-tabular"
              />
            </div>
            {parseError ? (
              <p className="text-xs" role="alert" style={{ color: 'var(--status-danger-text)' }}>{parseError}</p>
            ) : null}
            <div className="flex justify-end gap-2">
              <button type="submit" disabled={busy || !rawInput.trim()} className="cadence-btn-secondary text-xs">
                {busy ? 'Validating...' : 'Validate & preview'}
              </button>
            </div>
          </form>
        ))}

        {preview ? (
          <div className="p-4 rounded space-y-2.5" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-strong)' }}>
            <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>Import preview</h3>
            <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
              {preview.errors.length ? "Invalid plan. Proposed records: " : "This will create "}<strong>{preview.rolesCreated}</strong> new role slot(s), <strong>{preview.phasesCreated}</strong> phase(s), <strong>{preview.tasksCreated}</strong> task(s), and <strong>{preview.dependenciesLinked}</strong> task dependency link(s).
            </p>
            {preview.errors.length > 0 ? (
              <ul className="text-xs space-y-1 list-disc pl-4" style={{ color: 'var(--status-danger-text)' }}>
                {preview.errors.map((err, i) => <li key={i}>{err}</li>)}
              </ul>
            ) : null}
            {preview.warnings.length > 0 ? (
              <ul className="text-xs space-y-1 list-disc pl-4" style={{ color: 'var(--status-warn-text)' }}>
                {preview.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            ) : null}
            {!preview.errors.length ? (
              <div className="text-xs text-(--ink-secondary) space-y-1">
                <p><strong>{preview.autoAssignedTasks}</strong> task(s) will receive an owner automatically; <strong>{preview.tasksCreated - preview.autoAssignedTasks}</strong> need assignment.</p>
                {preview.suggestedOwners?.map(owner => <p key={owner.roleName}>{owner.roleName}: {owner.ownerName}</p>)}
                <p>Assignments use current project staffing and can be changed after import.</p>
              </div>
            ) : null}
            {previewPlan ? <ProjectPlanPreview plan={previewPlan} /> : null}
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button type="button" disabled={busy} onClick={() => setPreview(null)} className="cadence-btn-secondary text-xs">
                Edit plan
              </button>
              <button
                type="button"
                disabled={busy || preview.errors.length > 0 || !previewPlan}
                onClick={() => void handleConfirmApply()}
                className="cadence-btn-primary text-xs"
              >
                {busy ? 'Applying...' : 'Confirm & create records'}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </ModalDialog>
  );
}
