import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { AddProjectDialog } from './AddProjectDialog';
import type { GroupView, ProjectView } from '../../models/release';

const groups: GroupView[] = [{ id: 'default', name: '默认', sortOrder: 0, projects: [] }];
const createdProject: ProjectView = {
  id: 'project-1',
  groupId: 'default',
  source: 'github',
  owner: 'octocat',
  repo: 'hello-world',
  displayName: 'octocat/hello-world',
  repoUrl: 'https://github.com/octocat/hello-world',
  syncStatus: 'idle',
  syncMessage: null,
  latestReleaseId: null,
};

it('blocks submission while the default group is being created', () => {
  render(<AddProjectDialog groups={[]} onClose={() => {}} onSubmit={vi.fn()} />);

  expect(screen.getByText('正在创建默认分组，请稍候再添加项目。')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '添加并同步' })).toBeDisabled();
});

it('shows a parsed GitHub URL hint', async () => {
  render(<AddProjectDialog groups={groups} onClose={() => {}} onSubmit={vi.fn()} />);

  await userEvent.type(screen.getByLabelText('仓库地址'), 'https://github.com/octocat/hello-world.git');

  expect(screen.getByText('已识别：GitHub octocat/hello-world')).toBeInTheDocument();
});

it('shows a parsed Gitee URL hint', async () => {
  render(<AddProjectDialog groups={groups} onClose={() => {}} onSubmit={vi.fn()} />);

  await userEvent.type(screen.getByLabelText('仓库地址'), 'https://gitee.com/oschina/gitee');

  expect(screen.getByText('已识别：Gitee oschina/gitee')).toBeInTheDocument();
});

it('submits parsed repository details before manual owner and repo fallback', async () => {
  const onSubmit = vi.fn().mockResolvedValue(createdProject);
  render(<AddProjectDialog groups={groups} onClose={() => {}} onSubmit={onSubmit} />);

  await userEvent.type(screen.getByLabelText('仓库地址'), 'https://gitee.com/oschina/gitee.git');
  await userEvent.type(screen.getByLabelText('Owner'), 'manual-owner');
  await userEvent.type(screen.getByLabelText('Repo'), 'manual-repo');
  await userEvent.click(screen.getByRole('button', { name: '添加并同步' }));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('default', 'gitee', 'oschina', 'gitee'));
});
