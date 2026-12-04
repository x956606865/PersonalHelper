import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createProjectGroupSchema,
  projectGroupSchema,
  projectGroupsFileSchema,
  updateProjectGroupSchema,
  workspaceTabs,
} from '../src/contracts/project-groups';
import type { NavigationPage } from '../src/contracts/navigation';
import type { Project } from '../src/contracts/organization';
import {
  filterBySubproject,
  mergeWorkspaceItems,
  resolveWorkspace,
  visibleWorkspaceTabs,
  workspaceScopeKey,
} from '../src/core/project-workspace';
import { terminalWorkspaceSchema } from '../src/contracts/terminal-workspace';

const ID_FE = '11111111-1111-4111-8111-111111111111';
const ID_BE = '22222222-2222-4222-8222-222222222222';
const ID_ARCHIVED = '33333333-3333-4333-8333-333333333333';
const ID_GROUP = '44444444-4444-4444-8444-444444444444';

function makeProject(id: string, name: string, archived = false): Project {
  return archived
    ? {
        id,
        name,
        category: 'software',
        status: 'archived',
        archivedAt: '2026-12-01T10:00:00.000Z',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
        revision: 2,
      }
    : {
        id,
        name,
        category: 'software',
        status: 'active',
        archivedAt: null,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
        revision: 1,
      };
}

test('projectGroupSchema enforces unique projectIds and primaryProjectId membership', () => {
  const valid = projectGroupSchema.safeParse({
    id: ID_GROUP,
    name: '商城系统',
    projectIds: [ID_FE, ID_BE],
    primaryProjectId: ID_BE,
    hiddenTabs: ['database'],
    updatedAt: '2026-12-01T12:00:00.000Z',
  });
  assert.equal(valid.success, true);

  const duplicateProjects = createProjectGroupSchema.safeParse({
    id: ID_GROUP,
    name: '重复项目组',
    projectIds: [ID_FE, ID_FE],
    primaryProjectId: ID_FE,
  });
  assert.equal(duplicateProjects.success, false);

  const invalidPrimary = createProjectGroupSchema.safeParse({
    id: ID_GROUP,
    name: '主项目越界',
    projectIds: [ID_FE],
    primaryProjectId: ID_BE,
  });
  assert.equal(invalidPrimary.success, false);

  const cannotHideOverview = updateProjectGroupSchema.safeParse({
    id: ID_GROUP,
    name: '测试组',
    projectIds: [ID_FE],
    primaryProjectId: ID_FE,
    hiddenTabs: ['overview'],
  });
  assert.equal(cannotHideOverview.success, false);

  const unknownKey = projectGroupsFileSchema.safeParse({
    version: 1,
    groups: [],
    extra: true,
  });
  assert.equal(unknownKey.success, false);
});

test('resolveWorkspace unifies multi-project groups and single projects with primary fallback', () => {
  const fe = makeProject(ID_FE, '商城前端');
  const be = makeProject(ID_BE, '商城后端');
  const archived = makeProject(ID_ARCHIVED, '旧版网关', true);
  const projects = [fe, be, archived];
  const groups = [
    {
      id: ID_GROUP,
      name: '商城前后端',
      projectIds: [ID_ARCHIVED, ID_FE, ID_BE],
      primaryProjectId: ID_ARCHIVED,
      hiddenTabs: ['tables' as const],
      updatedAt: '2026-12-01T12:00:00.000Z',
    },
  ];

  const resolvedGroup = resolveWorkspace({ kind: 'group', groupId: ID_GROUP }, groups, projects);
  assert.ok(resolvedGroup);
  assert.equal(resolvedGroup.key, `group:${ID_GROUP}`);
  assert.equal(resolvedGroup.name, '商城前后端');
  assert.deepEqual(resolvedGroup.projects.map((p) => p.id), [ID_FE, ID_BE]);
  // Primary project was archived, so it falls back to the first active member project.
  assert.equal(resolvedGroup.primaryProject.id, ID_FE);
  assert.deepEqual(resolvedGroup.hiddenTabs, ['tables']);

  const resolvedSingle = resolveWorkspace({ kind: 'project', projectId: ID_BE }, groups, projects);
  assert.ok(resolvedSingle);
  assert.equal(resolvedSingle.key, `project:${ID_BE}`);
  assert.equal(resolvedSingle.name, '商城后端');
  assert.deepEqual(resolvedSingle.projects.map((p) => p.id), [ID_BE]);
  assert.equal(resolvedSingle.primaryProject.id, ID_BE);

  // Missing or archived-only targets return null cleanly.
  assert.equal(resolveWorkspace({ kind: 'project', projectId: ID_ARCHIVED }, groups, projects), null);
  assert.equal(resolveWorkspace({ kind: 'group', groupId: ID_FE }, groups, projects), null);
  assert.equal(workspaceScopeKey({ kind: 'group', groupId: ID_GROUP }), `group:${ID_GROUP}`);
});

test('visibleWorkspaceTabs respects global NavigationPage enablement and group hiddenTabs', () => {
  const allEnabled: NavigationPage[] = [
    'today', 'dashboard', 'calendar', 'todo', 'projects', 'tables', 'pinboard', 'tools', 'terminal', 'database', 'http', 'rss', 'services',
  ];
  assert.deepEqual(visibleWorkspaceTabs(allEnabled, []), [...workspaceTabs]);

  const partialEnabled: NavigationPage[] = ['today', 'projects', 'http', 'terminal'];
  const tabs = visibleWorkspaceTabs(partialEnabled, ['env']);
  assert.deepEqual(tabs, ['overview', 'tasks', 'git', 'services', 'http', 'terminal', 'docs']);
});

test('mergeWorkspaceItems and filterBySubproject preserve deterministic order and subproject filtering', () => {
  const items = mergeWorkspaceItems([
    { projectId: ID_FE, entries: [{ id: 'a', updatedAt: '2026-12-01T08:00:00Z' }, { id: 'c', updatedAt: '2026-12-01T11:00:00Z' }] },
    { projectId: ID_BE, entries: [{ id: 'b', updatedAt: '2026-12-01T10:00:00Z' }] },
  ]);
  assert.deepEqual(items.map((x) => x.item.id), ['c', 'b', 'a']);
  assert.deepEqual(filterBySubproject(items, null).map((x) => x.item.id), ['c', 'b', 'a']);
  assert.deepEqual(filterBySubproject(items, ID_BE).map((x) => x.item.id), ['b']);
});

test('terminalWorkspaceSchema preserves optional workspace scope while remaining backward-compatible', () => {
  const paneId1 = '55555555-5555-4555-8555-555555555555';
  const paneId2 = '66666666-6666-4666-8666-666666666666';
  const legacyParsed = terminalWorkspaceSchema.parse({
    visible: false,
    current: paneId1,
    tabs: [
      {
        id: paneId1,
        number: 1,
        focused: paneId1,
        layout: { kind: 'pane', id: paneId1, cwd: '/Users/demo' },
      },
      {
        id: paneId2,
        number: 2,
        customTitle: '商城前端',
        scope: `group:${ID_GROUP}`,
        focused: paneId2,
        layout: { kind: 'pane', id: paneId2, cwd: '/Users/demo/mall-web' },
      },
    ],
  });
  assert.equal(legacyParsed.tabs[0]?.scope, undefined);
  assert.equal(legacyParsed.tabs[1]?.scope, `group:${ID_GROUP}`);
});
