import {describe,it,expect} from 'vitest';
import {buildInbox} from '@/domain/inbox';
import type {MyWorkData,TaskListItem,ActivityEvent} from '@/domain/types';
import {parseGitHubPull,webhookProvider,makeDigest} from '@/integrations/operational';
import {suggestNextAssignments} from '@/domain/team-suggestions';
const task=(overrides:Partial<TaskListItem>={})=>({id:'t1',key:'APP-1',title:'Test task',projectId:'p',workspaceId:'w',status:'ready',priority:'high',primaryOwnerId:'m',reviewerId:'r',qaOwnerId:'q',supporters:[],responsibleRoleId:'role',estimatedHours:2,unresolvedDependencyCount:0,isBlocked:false,updatedAt:'2026-12-29T01:00:00Z',statusChangedAt:'2026-12-29T01:00:00Z',...overrides}) as TaskListItem;
const work=(overrides:Partial<MyWorkData>={})=>({member:{id:'m',workspaceId:'w',workspaceRole:'member'},myTasks:[task()],reviewQueue:[],qaQueue:[],blockersOwned:[],pendingExtensionDecisions:[],...overrides}) as MyWorkData;
describe('personal inbox',()=>{
  it('uses only personally assigned actionable work and stable read IDs',()=>{
    const items=buildInbox(work({myTasks:[task(),task({id:'other',primaryOwnerId:'other'}),task({id:'done',status:'done'})],reviewQueue:[task({id:'review',status:'review',reviewerId:'m'}),task({id:'wrong',status:'review'})],blockersOwned:[task({id:'blocked',isBlocked:true,blockerOwnerId:'m',blockedSince:'then'})]}),[]);
    expect(items.map(i=>i.category)).toEqual(expect.arrayContaining(['assignment','review','blocker']));
    expect(items).toHaveLength(3);
    expect(items.some(i=>i.taskId==='other'||i.taskId==='wrong')).toBe(false);
  });
  it('filters viewers and only matches extension decisions for the requester',()=>{
    const events=[{id:'a',workspaceId:'w',actorMemberId:'m',metadata:{extensionRequestId:'x',extensionStatus:'pending'}},{id:'b',workspaceId:'w',actorMemberId:'other',metadata:{extensionRequestId:'x',extensionStatus:'approved'},taskId:'t1',taskKey:'APP-1',summary:'Approved extension',createdAt:'2026-12-29T05:00:00Z'},{id:'c',workspaceId:'w',actorMemberId:'other',metadata:{extensionRequestId:'y',extensionStatus:'approved'},taskId:'t2',summary:'Other'}] as unknown as ActivityEvent[];
    expect(buildInbox(work(),events).filter(i=>i.category==='extension').map(i=>i.id)).toEqual(['extension:decision:b']);
    expect(buildInbox(work({member:{id:'m',workspaceId:'w',workspaceRole:'viewer'} as MyWorkData['member']}),events)).toEqual([]);
  });
});
describe('safe integrations',()=>{
  it('accepts only exact GitHub PR and exact approved webhook shapes',()=>{
    expect(parseGitHubPull('https://github.com/acme/app/pull/9/files')).toEqual({repository:'acme/app',number:9});
    for(const bad of ['http://github.com/acme/app/pull/9','https://github.com.evil.org/acme/app/pull/9','https://user@github.com/acme/app/pull/9','https://github.com/acme/app/issues/9','https://github.com:444/acme/app/pull/9']) expect(parseGitHubPull(bad)).toBeNull();
    expect(webhookProvider('https://hooks.slack.com/services/T123/B123/abc_def')).toBe('Slack');
    expect(webhookProvider('https://discord.com/api/webhooks/123/abcdef')).toBe('Discord');
    expect(webhookProvider('https://hooks.slack.com.evil.com/services/T/B/X')).toBeNull();
    expect(webhookProvider('https://discord.com/api/webhooks/123/token?wait=true')).toBeNull();
  });
  it('digest contains only aggregate counts',()=>{
    expect(makeDigest({projectCount:1,openTaskCount:2,blockedTaskCount:0,overdueTaskCount:1,reviewQueueCount:1,qaQueueCount:0} as Parameters<typeof makeDigest>[0])).toContain('Open tasks: 2');
  });
});
describe('capacity suggestions',()=>{
  it('requires matching staffed delivery role, available capacity, no conflict or dependency',()=>{
    const member={id:'m',workspaceRole:'member',availabilityStatus:'available'} as MyWorkData['member'];
    const cap={remainingCapacityHours:4,unestimatedActiveCount:0} as MyWorkData['capacity'];
    const tasks=[task({primaryOwnerId:null}),task({id:'blocked',primaryOwnerId:null,isBlocked:true}),task({id:'tooBig',primaryOwnerId:null,estimatedHours:8}),task({id:'otherRole',primaryOwnerId:null,responsibleRoleId:'other'}),task({id:'unknown',primaryOwnerId:null,estimatedHours:null}),task({id:'conflict',primaryOwnerId:null,reviewerId:'m'})];
    expect(suggestNextAssignments(member,cap,tasks,[{projectId:'p',slotName:'Backend',slotId:'role'}],new Set(['p'])).map(t=>t.id)).toEqual(['t1']);
    expect(suggestNextAssignments(member,{...cap,unestimatedActiveCount:1},tasks,[{projectId:'p',slotName:'Backend',slotId:'role'}],new Set(['p']))).toEqual([]);
  });
});
