import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { Sidebar } from './Sidebar';
import type { GroupView } from '../../models/release';

const groups: GroupView[] = [{
  id: 'desktop', name: 'Desktop Tools', sortOrder: 0, projects: [
    { id: 'github', groupId: 'desktop', source: 'github', owner: 'cli', repo: 'cli', displayName: 'cli/cli', repoUrl: 'https://github.com/cli/cli', syncStatus: 'ready', syncMessage: null, latestReleaseId: null },
    { id: 'gitee', groupId: 'desktop', source: 'gitee', owner: 'mindspore', repo: 'mindspore', displayName: 'mindspore/mindspore', repoUrl: 'https://gitee.com/mindspore/mindspore', syncStatus: 'retrying', syncMessage: 'rate limited', latestReleaseId: null },
  ],
}];

it('renders groups and projects and marks selected project with aria-current', () => {
  render(<Sidebar groups={groups} selectedProjectId="gitee" onSelectProject={() => {}} onAddProject={() => {}} onCreateGroup={() => {}} />);
  expect(screen.getByText('Desktop Tools')).toBeInTheDocument();
  expect(screen.getByText('GitHub')).toBeInTheDocument();
  expect(screen.getByText('Gitee')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /mindspore\/mindspore/ })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByText('同步重试中')).toBeInTheDocument();
});

it('calls onCreateGroup when clicking the new group button', async () => {
  const onCreateGroup = vi.fn();
  render(<Sidebar groups={groups} selectedProjectId={null} onSelectProject={() => {}} onAddProject={() => {}} onCreateGroup={onCreateGroup} />);

  await userEvent.click(screen.getByRole('button', { name: '新建分组' }));

  expect(onCreateGroup).toHaveBeenCalledTimes(1);
});
