import type { MemberCapacitySummary, TaskListItem, WorkspaceMember } from './types';
import { isObserverRoleSlot } from './role-staffing';

type SlotRef={projectId:string;slotId:string;slotName:string};
const priorityRank={urgent:0,high:1,medium:2,low:3};
export function suggestNextAssignments(
  member: WorkspaceMember, capacity:MemberCapacitySummary|undefined, tasks:TaskListItem[],
  slots:SlotRef[], manageableProjects:Set<string>, limit=3
):TaskListItem[] {
  if(member.workspaceRole==='viewer'||member.availabilityStatus==='out_of_office'||!capacity||capacity.remainingCapacityHours<=0||capacity.unestimatedActiveCount>0)return [];
  const roleIds=new Set(slots.filter(s=>!isObserverRoleSlot({name:s.slotName})).map(s=>s.slotId));
  return tasks.filter(t=>manageableProjects.has(t.projectId)&&['ready','backlog'].includes(t.status)&&!t.primaryOwnerId&&!t.isBlocked&&t.unresolvedDependencyCount===0&&t.responsibleRoleId&&roleIds.has(t.responsibleRoleId)&&t.estimatedHours!==null&&t.estimatedHours<=capacity.remainingCapacityHours&&!t.supporters.some(s=>s.id===member.id)&&t.reviewerId!==member.id&&t.qaOwnerId!==member.id)
    .sort((a,b)=>priorityRank[a.priority]-priorityRank[b.priority]||(a.dueDate??'9999').localeCompare(b.dueDate??'9999')).slice(0,limit);
}
