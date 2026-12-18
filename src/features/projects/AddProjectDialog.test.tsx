import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import type { GroupView, ProjectView } from '../../models/release';
import { AddProjectDialog, parseRepoInput } from './AddProjectDialog';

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
  lastSuccessAt: null,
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

it('discards stale valid URL input and blocks invalid replacements even on Enter', async () => {
  const user = userEvent.setup();
  const { props } = renderDialog();
  const repositoryUrl = screen.getByLabelText('仓库地址');

  await user.type(repositoryUrl, 'https://github.com/octocat/hello-world.git');
  expect(screen.getByText('https://github.com/octocat/hello-world')).toBeInTheDocument();

  await user.clear(repositoryUrl);
  await user.type(repositoryUrl, 'https://gitee.com/oschina/gitee.git');
  expect(screen.getByText('https://gitee.com/oschina/gitee')).toBeInTheDocument();

  await user.clear(repositoryUrl);
  await user.type(repositoryUrl, 'https://example.com/not/a-repository');
  expect(screen.queryByText('https://gitee.com/oschina/gitee')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '添加并同步' })).toBeDisabled();
  await user.keyboard('{Enter}');
  expect(props.onSubmit).not.toHaveBeenCalled();
  await user.click(screen.getByText('手动填写'));
  expect(screen.getByLabelText('Owner')).toHaveValue('');
  expect(screen.getByLabelText('Repo')).toHaveValue('');
  expect(screen.queryByText(/已识别：/)).not.toBeInTheDocument();
});

it('submits trimmed manual edits after repository URL synchronization', async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn().mockResolvedValue(createdProject);
  renderDialog({ onSubmit });

  await user.type(screen.getByLabelText('仓库地址'), 'https://gitee.com/oschina/gitee.git');
  await user.click(screen.getByText('手动填写'));
  expect(screen.queryByLabelText('仓库地址')).not.toBeInTheDocument();
  expect(screen.getByLabelText('来源').closest('.ant-select')).toHaveTextContent('Gitee');
  expect(screen.getByLabelText('Owner')).toHaveValue('oschina');
  expect(screen.getByLabelText('Repo')).toHaveValue('gitee');
  await user.clear(screen.getByLabelText('Owner'));
  await user.type(screen.getByLabelText('Owner'), '  manual-owner  ');
  await user.clear(screen.getByLabelText('Repo'));
  await user.type(screen.getByLabelText('Repo'), '  manual-repo  ');
  expect(screen.getByText('https://gitee.com/manual-owner/manual-repo')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '添加并同步' }));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('default', 'gitee', 'manual-owner', 'manual-repo'));
});

it('renders all Chinese dialog chrome and preserves raw technical labels', () => {
  renderDialog();

  expect(screen.getByRole('dialog', { name: '添加项目' })).toBeInTheDocument();
  expect(screen.getByLabelText('分组')).toBeInTheDocument();
  expect(screen.queryByLabelText('来源')).not.toBeInTheDocument();
  expect(screen.getByLabelText('仓库地址')).toHaveAttribute('placeholder', 'https://github.com/owner/repo');
  expect(screen.queryByLabelText('Owner')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Repo')).not.toBeInTheDocument();
  expect(screen.getByRole('radio', { name: '手动填写' })).not.toBeChecked();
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
  expect(screen.getByLabelText('Repository URL')).toHaveAttribute('placeholder', 'https://github.com/owner/repo');
  expect(screen.getByText('Paste a GitHub/Gitee repository URL, or enter Owner and Repo manually.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

  await userEvent.type(screen.getByLabelText('Repository URL'), ' octocat/hello-world.git ');
  expect(screen.getByText('Group: Default')).toBeInTheDocument();
  expect(screen.getByText('https://github.com/octocat/hello-world')).toBeInTheDocument();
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

  await userEvent.click(screen.getByText('Manual entry'));
  await userEvent.type(screen.getByLabelText('Owner'), 'octocat');
  await userEvent.type(screen.getByLabelText('Repo'), 'private-repo');
  await userEvent.click(screen.getByRole('button', { name: 'Add and sync' }));

  expect(await screen.findByText('repository access denied')).toBeInTheDocument();
});

it.each(['foo', '.git', 'acme/.git', 'acme/..', 'bad name/repo', 'acme/repo/releases', 'github.com/owner',
  'https://github.com/a/b/c', 'https://gitee.com/a/../b', 'https://github.com.evil/a/b', 'ftp://github.com/a/b'])
  ('rejects malformed or unsupported input %s', (value) => {
    expect(parseRepoInput(value)).toBeNull();
  });

it('requires a fresh confirmation to move an existing project, preserving stored casing', async () => {
  const user = userEvent.setup();
  const { props } = renderDialog({ groups: [
    { ...groups[0], projects: [createdProject] },
    { id: 'tools', name: 'Tools', sortOrder: 1, projects: [] },
  ] });
  const url = screen.getByLabelText('仓库地址');
  await user.type(url, 'OctoCat/hello-world.git');
  expect(screen.getByRole('button', { name: '添加并同步' })).toBeDisabled();
  await user.click(screen.getByLabelText('分组'));
  await user.click(await screen.findByRole('option', { name: 'Tools' }));
  expect(screen.getByText(/从“默认”移动到“Tools”/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '添加并同步' }));
  expect(await screen.findByRole('button', { name: '确认移动' })).toBeInTheDocument();
  expect(props.onSubmit).not.toHaveBeenCalled();
  await user.clear(url);
  await user.type(url, 'OctoCat/hello-world');
  expect(screen.queryByRole('button', { name: '确认移动' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '添加并同步' }));
  await user.click(await screen.findByRole('button', { name: '确认移动' }));
  await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith('tools', 'github', 'octocat', 'hello-world'));
  expect(props.onSubmit).toHaveBeenCalledOnce();
});

it('does not resurrect an earlier URL after invalid manual edits', async () => {
  const user = userEvent.setup();
  const { props } = renderDialog();
  await user.type(screen.getByLabelText('仓库地址'), 'octocat/hello-world');
  await user.click(screen.getByText('手动填写'));
  await user.type(screen.getByLabelText('Repo'), '/tree');
  expect(screen.getByRole('button', { name: '添加并同步' })).toBeDisabled();
  await user.click(screen.getByText('URL'));
  expect(screen.getByLabelText('仓库地址')).toHaveValue('');
  await user.click(screen.getByRole('button', { name: '添加并同步' }));
  expect(await screen.findByText('请选择分组并填写仓库 Owner/Repo')).toBeInTheDocument();
  expect(props.onSubmit).not.toHaveBeenCalled();
});
