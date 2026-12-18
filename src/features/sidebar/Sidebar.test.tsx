import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import type { GroupView } from '../../models/release';
import { Sidebar } from './Sidebar';

const groups: GroupView[] = [
  {
    id: 'default',
    name: '默认',
    sortOrder: 0,
    projects: [
      { id: 'github', groupId: 'default', source: 'github', owner: 'cli', repo: 'cli', displayName: 'cli/cli', repoUrl: 'https://github.com/cli/cli', syncStatus: 'ready', syncMessage: null, lastSuccessAt: null, latestReleaseId: null },
      { id: 'gitee', groupId: 'default', source: 'gitee', owner: 'mindspore', repo: 'mindspore', displayName: 'mindspore/mindspore', repoUrl: 'https://gitee.com/mindspore/mindspore', syncStatus: 'retrying', syncMessage: 'rate limited', lastSuccessAt: null, latestReleaseId: null },
    ],
  },
  { id: 'desktop', name: 'Desktop Tools', sortOrder: 1, projects: [] },
];

function sidebarActions() {
  return {
    move: vi.fn(), remove: vi.fn(), rename: vi.fn(), deleteGroup: vi.fn(),
    sync: vi.fn(), read: vi.fn(), transfer: vi.fn(),
  };
}

function renderSidebar(overrides: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
  const props: React.ComponentProps<typeof Sidebar> = {
    groups,
    selectedProjectId: 'gitee',
    onSelectProject: vi.fn(),
    onAddProject: vi.fn(),
    onCreateGroup: vi.fn(),
    ...overrides,
  };

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <I18nProvider><Sidebar {...props} /></I18nProvider>
    </QueryClientProvider>,
  );
  return { ...view, props };
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

describe('Sidebar', () => {
  it('renders a flat localized project navigation and preserves repository data', () => {
    const { container } = renderSidebar();

    const navigation = screen.getByRole('navigation', { name: '项目导航' });
    expect(navigation).toHaveClass('project-navigation');
    expect(within(navigation).getByText('工作区')).toBeInTheDocument();
    expect(within(navigation).queryByRole('heading', { name: '项目' })).not.toBeInTheDocument();
    expect(within(navigation).getByRole('heading', { name: '默认' })).toBeInTheDocument();
    expect(within(navigation).getByRole('heading', { name: 'Desktop Tools' })).toBeInTheDocument();
    expect(within(navigation).getByText('该分组暂无项目')).toBeInTheDocument();
    expect(within(navigation).getByText('cli/cli')).toBeInTheDocument();
    expect(within(navigation).getByText('GH')).toBeInTheDocument();
    expect(within(navigation).getByText('GE')).toBeInTheDocument();
    expect(within(navigation).getByText('等待重试')).toBeInTheDocument();

    const projectButtons = container.querySelectorAll('button.project-row');
    expect(projectButtons).toHaveLength(2);
    expect(screen.getByRole('button', { name: /mindspore\/mindspore/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: /cli\/cli/ })).not.toHaveAttribute('aria-current');
    expect(container.querySelector('.project-navigation__scroll')).toBeInTheDocument();
    expect(container.querySelectorAll('.project-group')).toHaveLength(2);
  });

  it('reports project selection and both management actions', async () => {
    const user = userEvent.setup();
    const onSelectProject = vi.fn();
    const onAddProject = vi.fn();
    const onCreateGroup = vi.fn();
    renderSidebar({ onSelectProject, onAddProject, onCreateGroup });

    await user.click(screen.getByRole('button', { name: /cli\/cli/ }));
    await user.click(screen.getByRole('button', { name: '添加项目' }));
    await user.click(screen.getByRole('button', { name: '新建分组' }));

    expect(onSelectProject).toHaveBeenCalledOnce();
    expect(onSelectProject).toHaveBeenCalledWith(groups[0].projects[0]);
    expect(onAddProject).toHaveBeenCalledOnce();
    expect(onCreateGroup).toHaveBeenCalledOnce();
  });

  it('uses a persisted English locale without translating repository or custom group data', () => {
    localStorage.setItem('octopus.locale', 'en');
    renderSidebar();

    const navigation = screen.getByRole('navigation', { name: 'Project navigation' });
    expect(within(navigation).getByText('Workspace')).toBeInTheDocument();
    expect(within(navigation).queryByRole('heading', { name: 'Projects' })).not.toBeInTheDocument();
    expect(within(navigation).getByRole('button', { name: 'Add project' })).toBeInTheDocument();
    expect(within(navigation).getByRole('button', { name: 'New group' })).toBeInTheDocument();
    expect(within(navigation).getByRole('heading', { name: 'Default' })).toBeInTheDocument();
    expect(within(navigation).getByRole('heading', { name: 'Desktop Tools' })).toBeInTheDocument();
    expect(within(navigation).getByText('No projects in this group')).toBeInTheDocument();
    expect(within(navigation).getByText('mindspore/mindspore')).toBeInTheDocument();
    expect(within(navigation).getByText('Awaiting retry')).toBeInTheDocument();
  });

  it('searches inside collapsed groups, selects by keyboard and restores the folded state on Escape', async () => {
    const user = userEvent.setup();
    const { props } = renderSidebar({ latest: { github: 'v2.2.1' } });
    const group = screen.getByRole('button', { name: '默认' });
    await user.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('cli/cli')).not.toBeInTheDocument();
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.getByRole('searchbox', { name: '搜索项目' })).toHaveFocus();
    await user.keyboard('V2.2{Enter}');
    expect(screen.getByText('cli/cli')).toBeInTheDocument();
    expect(screen.queryByText('mindspore/mindspore')).not.toBeInTheDocument();
    expect(props.onSelectProject).toHaveBeenCalledWith(groups[0].projects[0]);
    await user.keyboard('{Escape}');
    expect(group).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('cli/cli')).not.toBeInTheDocument();
  });

  it('resizes, resets and expands a collapsed sidebar for Cmd+K', async () => {
    const user = userEvent.setup();
    const { container, unmount } = renderSidebar();
    const splitter = screen.getByRole('separator', { name: '调整侧边栏宽度' });
    expect(splitter).toHaveAttribute('aria-orientation', 'vertical');
    const start = container.style.getPropertyValue('--sidebar-width');
    splitter.focus();
    await user.keyboard('{ArrowLeft}');
    expect(container.style.getPropertyValue('--sidebar-width')).toBe(`${parseInt(start) - 8}px`);
    await user.keyboard('{Home}{ArrowLeft}');
    expect(splitter.getAttribute('aria-valuenow')).toBe(splitter.getAttribute('aria-valuemin'));
    fireEvent.doubleClick(splitter);
    expect(container.style.getPropertyValue('--sidebar-width')).toBe(start);
    await user.click(screen.getByRole('button', { name: '收起侧边栏' }));
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    await user.keyboard('{Meta>}k{/Meta}');
    expect(screen.getByRole('searchbox')).toHaveFocus();
    expect(container.style.getPropertyValue('--sidebar-width')).toBe(start);
    unmount();
    expect(container.style.getPropertyValue('--sidebar-width')).toBe('');
  });

  it('drags by pointer delta rather than absolute coordinates and remembers the width', async () => {
    const user = userEvent.setup();
    const { container, unmount } = renderSidebar();
    const splitter = screen.getByRole('separator');
    splitter.setPointerCapture = vi.fn();
    const width = Number(splitter.getAttribute('aria-valuenow'));
    await user.pointer([
      { keys: '[MouseLeft>]', target: splitter, coords: { clientX: 320 } },
      { target: splitter, coords: { clientX: 355 } },
      { keys: '[/MouseLeft]' },
    ]);
    expect(container.style.getPropertyValue('--sidebar-width')).toBe(`${width + 35}px`);
    unmount();
    renderSidebar();
    expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', String(width + 35));
  });

  it('copies the canonical URL and opens the repository outside the app without selecting the row', async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      const { props } = renderSidebar();
      const menu = screen.getByRole('button', { name: '项目操作：cli' });
      await user.click(menu);
      await user.click(await screen.findByRole('menuitem', { name: /复制仓库地址/ }));
      expect(await navigator.clipboard.readText()).toBe('https://github.com/cli/cli');
      await user.click(menu);
      await user.click(await screen.findByRole('menuitem', { name: /打开仓库/ }));
      expect(open).toHaveBeenCalledWith('https://github.com/cli/cli', '_blank', 'noopener,noreferrer');
      expect(props.onSelectProject).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
  });

  it('keeps pinned projects first after remount without changing the group membership', async () => {
    const user = userEvent.setup();
    const { unmount, props } = renderSidebar();
    await user.click(screen.getByRole('button', { name: '项目操作：mindspore' }));
    await user.click(await screen.findByRole('menuitem', { name: /置顶/ }));
    expect(props.onSelectProject).not.toHaveBeenCalled();
    unmount();
    renderSidebar();
    const rows = screen.getAllByRole('button', { name: /cli\/cli|mindspore\/mindspore/ });
    expect(rows[0]).toHaveTextContent('mindspore/mindspore');
    expect(rows[1]).toHaveTextContent('cli/cli');
    expect(groups[0].projects[0].id).toBe('github');
  });

  it('exposes version, unread state and last successful sync, and marks the correct project read', async () => {
    localStorage.setItem('octopus.locale', 'en');
    const user = userEvent.setup();
    const actions = sidebarActions();
    renderSidebar({ actions, groups: [{ ...groups[0], projects: [{ ...groups[0].projects[0], lastSuccessAt: '2026-05-01T14:10:00Z' }] }],
      latest: { github: 'v2.3.0' }, unread: new Set(['github']) });
    expect(screen.getByText('v2.3.0')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Unread' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Last synced: /)).toHaveAttribute('datetime', '2026-05-01T14:10:00Z');
    await user.click(screen.getByRole('button', { name: 'Project actions: cli' }));
    await user.click(await screen.findByRole('menuitem', { name: /Mark as read/ }));
    expect(actions.read).toHaveBeenCalledWith('github');
    await user.click(screen.getByRole('button', { name: 'Import / export' }));
    expect(actions.transfer).toHaveBeenCalledOnce();
  });

  it('moves only to a different group and confirms local removal separately', async () => {
    const user = userEvent.setup();
    const actions = sidebarActions();
    const { props } = renderSidebar({ actions });
    const menu = screen.getByRole('button', { name: '项目操作：cli' });
    await user.click(menu);
    await user.click(await screen.findByRole('menuitem', { name: /移动到分组/ }));
    const move = await screen.findByRole('dialog', { name: '移动到分组' });
    expect(within(move).getByRole('button', { name: '确定' })).toBeDisabled();
    await user.click(within(move).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Desktop Tools' }));
    await user.click(within(move).getByRole('button', { name: '确定' }));
    expect(actions.move).toHaveBeenCalledWith('github', 'desktop');
    await user.click(menu);
    await user.click(await screen.findByRole('menuitem', { name: /移除项目/ }));
    const remove = await screen.findByRole('dialog', { name: '移除项目' });
    expect(remove).toHaveTextContent('仅从本地数据库');
    expect(remove).toHaveTextContent('不会删除远程仓库');
    expect(actions.remove).not.toHaveBeenCalled();
    await user.click(within(remove).getByRole('button', { name: '移除项目' }));
    expect(actions.remove).toHaveBeenCalledWith('github');
    expect(props.onSelectProject).not.toHaveBeenCalled();
  });

  it('syncs the entire group even when filtered, and disables deletion for populated groups', async () => {
    const user = userEvent.setup();
    const actions = sidebarActions();
    renderSidebar({ groups: [{ ...groups[0], name: 'Tools' }], actions });
    await user.type(screen.getByRole('searchbox'), 'CLI');
    expect(screen.queryByText('mindspore/mindspore')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '分组操作：Tools' }));
    expect(await screen.findByRole('menuitem', { name: /删除分组/ })).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('menuitem', { name: /同步分组/ }));
    expect(actions.sync).toHaveBeenCalledWith(['github', 'gitee']);
  });

  it('renames and confirms deleting an empty custom group', async () => {
    const user = userEvent.setup();
    const actions = sidebarActions();
    renderSidebar({ actions });
    const menu = screen.getByRole('button', { name: '分组操作：Desktop Tools' });
    await user.click(menu);
    await user.click(await screen.findByRole('menuitem', { name: /重命名分组/ }));
    const name = await screen.findByLabelText('分组名称');
    await user.clear(name);
    await user.type(name, ' Utilities {Enter}');
    await waitFor(() => expect(actions.rename).toHaveBeenCalledWith('desktop', 'Utilities'));
    await user.click(menu);
    await user.click(await screen.findByRole('menuitem', { name: /删除分组/ }));
    const dialog = await screen.findByRole('dialog', { name: '删除分组' });
    expect(actions.deleteGroup).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: '删除分组' }));
    expect(actions.deleteGroup).toHaveBeenCalledWith('desktop');
  });
});
