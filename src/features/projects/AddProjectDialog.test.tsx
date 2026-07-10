import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import type { GroupView, ProjectView } from '../../models/release';
import { AddProjectDialog } from './AddProjectDialog';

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

type DialogOverrides = {
  groups?: GroupView[];
  onClose?: () => void;
  onSubmit?: (groupId: string, source: 'github' | 'gitee', owner: string, repo: string) => Promise<ProjectView>;
};

function renderDialog(overrides: DialogOverrides = {}) {
  const props = {
    groups: overrides.groups ?? groups,
    onClose: overrides.onClose ?? vi.fn(),
    onSubmit: overrides.onSubmit ?? vi.fn().mockResolvedValue(createdProject),
  };
  return { ...render(<I18nProvider><AddProjectDialog {...props} /></I18nProvider>), props };
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('zh-CN');
});

it('blocks submission while the default group is being created', () => {
  renderDialog({ groups: [] });

  expect(screen.getByText('正在创建默认分组，请稍候再添加项目。')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '添加并同步' })).toBeDisabled();
});

it('shows a parsed GitHub URL hint', async () => {
  renderDialog();

  await userEvent.type(screen.getByLabelText('仓库地址'), 'https://github.com/octocat/hello-world.git');

  expect(screen.getByText('已识别：GitHub octocat/hello-world')).toBeInTheDocument();
});

it('shows a parsed Gitee URL hint', async () => {
  renderDialog();

  await userEvent.type(screen.getByLabelText('仓库地址'), 'https://gitee.com/oschina/gitee');

  expect(screen.getByText('已识别：Gitee oschina/gitee')).toBeInTheDocument();
});

it('submits parsed repository details before manual owner and repo fallback', async () => {
  const onSubmit = vi.fn().mockResolvedValue(createdProject);
  renderDialog({ onSubmit });

  await userEvent.type(screen.getByLabelText('仓库地址'), 'https://gitee.com/oschina/gitee.git');
  await userEvent.type(screen.getByLabelText('Owner'), 'manual-owner');
  await userEvent.type(screen.getByLabelText('Repo'), 'manual-repo');
  await userEvent.click(screen.getByRole('button', { name: '添加并同步' }));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('default', 'gitee', 'oschina', 'gitee'));
});

it('renders all Chinese dialog chrome and preserves raw technical labels', () => {
  renderDialog();

  expect(screen.getByRole('dialog', { name: '添加项目' })).toBeInTheDocument();
  expect(screen.getByLabelText('分组')).toBeInTheDocument();
  expect(screen.getByLabelText('来源')).toBeInTheDocument();
  expect(screen.getByLabelText('仓库地址')).toHaveAttribute('placeholder', 'https://github.com/owner/repo');
  expect(screen.getByLabelText('Owner')).toBeInTheDocument();
  expect(screen.getByLabelText('Repo')).toBeInTheDocument();
  expect(screen.getByText('可粘贴 GitHub/Gitee 仓库地址，或手动填写 Owner 与 Repo。')).toBeInTheDocument();
});

it('renders English chrome, localizes the default group label, and submits its real id', async () => {
  localStorage.setItem('octopus.locale', 'en');
  const englishGroups: GroupView[] = [{ id: 'server-default-id', name: '默认', sortOrder: 0, projects: [] }];
  const onSubmit = vi.fn().mockResolvedValue(createdProject);
  renderDialog({ groups: englishGroups, onSubmit });

  expect(screen.getByRole('dialog', { name: 'Add project' })).toBeInTheDocument();
  await userEvent.click(screen.getByLabelText('Group'));
  expect(screen.getByRole('option', { name: 'Default' })).toBeInTheDocument();
  expect(screen.getByLabelText('Source')).toBeInTheDocument();
  expect(screen.getByLabelText('Repository URL')).toHaveAttribute('placeholder', 'https://github.com/owner/repo');
  expect(screen.getByText('Paste a GitHub/Gitee repository URL, or enter Owner and Repo manually.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

  await userEvent.type(screen.getByLabelText('Owner'), 'octocat');
  await userEvent.type(screen.getByLabelText('Repo'), 'hello-world');
  await userEvent.click(screen.getByRole('button', { name: 'Add and sync' }));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('server-default-id', 'github', 'octocat', 'hello-world'));
});

it('renders English loading, validation, recognized-repository, and generic failure copy', async () => {
  localStorage.setItem('octopus.locale', 'en');
  const { unmount } = renderDialog({ groups: [] });
  expect(screen.getByText('Creating the default group. Please wait before adding a project.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add and sync' })).toBeDisabled();
  unmount();

  const onSubmit = vi.fn().mockRejectedValue('not-an-error');
  renderDialog({ onSubmit });
  await userEvent.click(screen.getByRole('button', { name: 'Add and sync' }));
  expect(await screen.findByText('Choose a group and enter the repository owner/repo')).toBeInTheDocument();

  await userEvent.type(screen.getByLabelText('Repository URL'), 'https://gitee.com/oschina/gitee.git');
  expect(screen.getByText('Recognized: Gitee oschina/gitee')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Add and sync' }));
  expect(await screen.findByText('Could not add project')).toBeInTheDocument();
});

it('keeps backend Error messages raw in English', async () => {
  localStorage.setItem('octopus.locale', 'en');
  const onSubmit = vi.fn().mockRejectedValue(new Error('repository access denied'));
  renderDialog({ onSubmit });

  await userEvent.type(screen.getByLabelText('Owner'), 'octocat');
  await userEvent.type(screen.getByLabelText('Repo'), 'private-repo');
  await userEvent.click(screen.getByRole('button', { name: 'Add and sync' }));

  expect(await screen.findByText('repository access denied')).toBeInTheDocument();
});
