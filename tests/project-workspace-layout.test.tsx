import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Project } from '../src/contracts/organization';
import type { ProjectGroup } from '../src/contracts/project-groups';
import { resolveWorkspace, visibleWorkspaceTabs } from '../src/core/project-workspace';
import { ProjectGroupDialog } from '../src/renderer/workspace/project-group-dialog';
import { WorkspaceRail } from '../src/renderer/workspace/workspace-rail';
import { WorkspaceSwitcherDialog } from '../src/renderer/workspace/workspace-switcher';

type ElementNode = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];

function isElement(node: ChildNode): node is ElementNode {
  return 'tagName' in node;
}

function walkElements(nodes: ChildNode[], visit: (el: ElementNode) => void): void {
  for (const node of nodes) {
    if (isElement(node)) {
      visit(node);
      walkElements(node.childNodes, visit);
    }
  }
}

const FE: Project = {
  id: '11111111-1111-4111-8111-111111111111',
  name: '商城前端',
  category: 'software',
  status: 'active',
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  revision: 1,
};

const BE: Project = {
  id: '22222222-2222-4222-8222-222222222222',
  name: '商城后端',
  category: 'software',
  status: 'active',
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  revision: 1,
};

const GROUP: ProjectGroup = {
  id: '44444444-4444-4444-8444-444444444444',
  name: '商城系统组',
  projectIds: [FE.id, BE.id],
  primaryProjectId: BE.id,
  hiddenTabs: [],
  updatedAt: '2026-12-01T01:00:00.000Z',
};

describe('Project Workspace M2: dual-perspective rail, switcher, group dialog, CSP, and no-single-side-bar rules', () => {
  it('renders feature rail and workspace rail with zero inline style attributes', () => {
    const featureNav = [
      { page: 'today' as const, label: '今日', icon: 'sun' as const, key: '1' },
      { page: 'projects' as const, label: '项目', icon: 'folder' as const, key: '4' },
    ];
    const featureHtml = renderToStaticMarkup(
      <WorkspaceRail
        mode="feature"
        featureNav={featureNav}
        activeFeaturePage="projects"
        onSelectFeaturePage={() => {}}
        onOpenSettings={() => {}}
        settingsActive={false}
        workspace={null}
        workspaceTabs={[]}
        activeWorkspaceTab="overview"
        onSelectWorkspaceTab={() => {}}
        onEnterWorkspacePerspective={() => {}}
        onReturnToFeaturePerspective={() => {}}
        onOpenWorkspaceSwitcher={() => {}}
      />,
    );
    assert.ok(featureHtml.includes('项目视角'), 'feature rail includes entry to project perspective');
    assert.ok(featureHtml.includes('今日'), 'feature rail renders feature pages');

    const resolved = resolveWorkspace({ kind: 'group', groupId: GROUP.id }, [GROUP], [FE, BE])!;
    const tabs = visibleWorkspaceTabs(
      ['today', 'projects', 'tables', 'http', 'database', 'terminal'],
      resolved.hiddenTabs,
    );
    const workspaceHtml = renderToStaticMarkup(
      <WorkspaceRail
        mode="workspace"
        featureNav={featureNav}
        activeFeaturePage="projects"
        onSelectFeaturePage={() => {}}
        onOpenSettings={() => {}}
        settingsActive={false}
        workspace={resolved}
        workspaceTabs={tabs}
        activeWorkspaceTab="git"
        onSelectWorkspaceTab={() => {}}
        onEnterWorkspacePerspective={() => {}}
        onReturnToFeaturePerspective={() => {}}
        onOpenWorkspaceSwitcher={() => {}}
      />,
    );
    assert.ok(workspaceHtml.includes('商城系统组'), 'workspace rail displays active project group name');
    assert.ok(workspaceHtml.includes('功能视角'), 'workspace rail includes button to return to feature perspective');
    assert.ok(workspaceHtml.includes('接口'), 'workspace rail displays HTTP module');
    assert.ok(workspaceHtml.includes('数据库'), 'workspace rail displays Database module');
    assert.ok(workspaceHtml.includes('终端'), 'workspace rail displays Terminal module');

    const switcherHtml = renderToStaticMarkup(
      <WorkspaceSwitcherDialog
        groups={[GROUP]}
        projects={[FE, BE]}
        currentKey={resolved.key}
        inWorkspaceMode={true}
        onSelectTarget={() => {}}
        onCreateGroup={() => {}}
        onEditGroup={() => {}}
        onReturnToFeature={() => {}}
        onClose={() => {}}
      />,
    );
    assert.ok(switcherHtml.includes('商城系统组'), 'switcher lists project groups');
    assert.ok(switcherHtml.includes('商城前端'), 'switcher lists active projects');

    const dialogHtml = renderToStaticMarkup(
      <ProjectGroupDialog
        initial={GROUP}
        projects={[FE, BE]}
        onSave={async () => true}
        onDelete={async () => true}
        onClose={() => {}}
      />,
    );
    assert.ok(dialogHtml.includes('编辑项目组'), 'group dialog renders edit title');
    assert.ok(dialogHtml.includes('主项目'), 'group dialog marks primary project');

    for (const html of [featureHtml, workspaceHtml, switcherHtml, dialogHtml]) {
      const frag = parseFragment(html);
      walkElements(frag.childNodes, (el) => {
        const inlineStyle = el.attrs.find((a) => a.name === 'style');
        assert.equal(inlineStyle, undefined, `<${el.tagName}> must not emit inline style attribute under CSP`);
      });
    }
  });

  it('enforces zero single-side accent color bars in workspace.css', () => {
    const css = readFileSync('src/renderer/workspace/workspace.css', 'utf8');
    // Structural hairlines (1px var(--sidebar-border) / var(--border) / var(--hairline)) are allowed,
    // but >=2px single-side borders or single-side inset box-shadows for selection/focus/emphasis are forbidden.
    assert.equal(
      /border-(?:left|right|top|bottom)\s*:\s*[2-9]\d*px/i.test(css),
      false,
      'workspace.css must not use thick single-side borders',
    );
    assert.equal(
      /box-shadow\s*:[^;]*inset\s+(?:[1-9]\d*px\s+0|-[1-9]\d*px\s+0|0\s+[1-9]\d*px|0\s+-[1-9]\d*px)/i.test(css),
      false,
      'workspace.css must not use single-side inset shadow bars',
    );
  });

  it('enforces zero inline style props across all src/renderer/workspace/*.tsx modules', () => {
    const dir = 'src/renderer/workspace';
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.tsx')) continue;
      const source = readFileSync(path.join(dir, file), 'utf8');
      assert.equal(
        /\bstyle=\{/.test(source),
        false,
        `${file} must not contain JSX inline style={{ ... }} under CSP`,
      );
    }
  });

  it('constrains sidebar target-btn rows and subproject badges against horizontal flex overflow', () => {
    const css = readFileSync('src/renderer/workspace/workspace.css', 'utf8');
    const envSource = readFileSync('src/renderer/workspace/workspace-env.tsx', 'utf8');
    const svcSource = readFileSync('src/renderer/workspace/workspace-services.tsx', 'utf8');

    assert.ok(envSource.includes('ws-target-btn'), 'WorkspaceEnv target button uses constrained ws-target-btn class');
    assert.ok(svcSource.includes('ws-target-btn'), 'WorkspaceServices target button uses constrained ws-target-btn class');
    assert.ok(
      /\.ws-target-btn\s*\{[^}]*align-items\s*:\s*stretch/s.test(css) &&
        /\.ws-target-btn\s*\{[^}]*overflow\s*:\s*hidden/s.test(css),
      'ws-target-btn overrides align-items: flex-start with stretch and clips horizontal overflow',
    );
    assert.ok(
      /\.ws-target-head\s*\{[^}]*flex-wrap\s*:\s*wrap/s.test(css) &&
        /\.ws-target-head\s*\{[^}]*max-width\s*:\s*100%/s.test(css),
      'ws-target-head wraps long path + subproject badge cleanly within 100% width',
    );
  });
});
