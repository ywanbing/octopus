import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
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
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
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
    expect(within(navigation).getByText('同步重试中')).toBeInTheDocument();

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
    expect(within(navigation).getByText('Retrying sync')).toBeInTheDocument();
  });
});
