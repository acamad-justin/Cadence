import type { EstimateUnit } from './types';

const HOURS_PER_DAY = 8;
const HOURS_PER_WEEK = 40;

export function slugifyRoleName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return base || 'role';
}

export function toEstimatedHours(value: number | null | undefined, unit: EstimateUnit = 'hours'): number | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const factor = unit === 'weeks' ? HOURS_PER_WEEK : unit === 'days' ? HOURS_PER_DAY : 1;
  return Math.round(value * factor * 100) / 100;
}

export function fromEstimatedHours(hours: number | null | undefined, unit: EstimateUnit = 'hours'): number | null {
  if (hours === null || hours === undefined || Number.isNaN(hours)) return null;
  const factor = unit === 'weeks' ? HOURS_PER_WEEK : unit === 'days' ? HOURS_PER_DAY : 1;
  return Math.round((hours / factor) * 10) / 10;
}

export function formatEstimate(hours: number | null | undefined, unit: EstimateUnit = 'hours'): string {
  if (hours === null || hours === undefined || Number.isNaN(hours)) return 'Not estimated';
  const converted = fromEstimatedHours(hours, unit);
  if (converted === null) return 'Not estimated';
  const suffix = unit === 'weeks' ? 'w' : unit === 'days' ? 'd' : 'h';
  return `${converted}${suffix}`;
}

export function wouldCreatePhaseDependencyCycle(
  existingEdges: Array<{ phaseId: string; dependsOnPhaseId: string }>,
  phaseId: string,
  dependsOnPhaseId: string
): boolean {
  if (phaseId === dependsOnPhaseId) return true;

  const adjacency = new Map<string, string[]>();
  for (const edge of existingEdges) {
    const list = adjacency.get(edge.phaseId) ?? [];
    list.push(edge.dependsOnPhaseId);
    adjacency.set(edge.phaseId, list);
  }

  const visited = new Set<string>();
  const stack = [dependsOnPhaseId];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current)) continue;
    if (current === phaseId) return true;
    visited.add(current);
    const nextNodes = adjacency.get(current) ?? [];
    for (const next of nextNodes) {
      if (!visited.has(next)) stack.push(next);
    }
  }

  return false;
}
