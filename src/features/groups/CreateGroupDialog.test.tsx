import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import { CreateGroupDialog, type CreateGroupDialogProps } from './CreateGroupDialog';
type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
};

interface PromiseWithResolversConstructor extends PromiseConstructor {
  withResolvers<T>(): Deferred<T>;
}

function renderDialog(overrides: Partial<CreateGroupDialogProps> = {}) {
  const props: CreateGroupDialogProps = {
    open: true,
    onClose: vi.fn(),
    onSubmit: vi.fn().mockResolvedValue(undefined),
    existingNames: [],
    ...overrides,
  };
  return { ...render(<I18nProvider><CreateGroupDialog {...props} /></I18nProvider>), props };
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('zh-CN');
});


it('rejects blank group names after trimming', async () => {
  const { props: { onSubmit } } = renderDialog();

  await userEvent.type(screen.getByRole('textbox', { name: /分组名称/ }), '   ');
  await userEvent.click(screen.getByRole('button', { name: '确定' }));

  expect(await screen.findByText('分组名称不能为空')).toBeInTheDocument();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('rejects exact duplicate group names after trimming', async () => {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  renderDialog({ onSubmit, existingNames: ['Backend Libraries'] });

  await userEvent.type(screen.getByRole('textbox', { name: /分组名称/ }), '  Backend Libraries  ');
  await userEvent.click(screen.getByRole('button', { name: '确定' }));

  expect(await screen.findByText('分组已存在')).toBeInTheDocument();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('submits trimmed valid group names', async () => {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  renderDialog({ onSubmit, existingNames: ['Mobile Apps'] });

  await userEvent.type(screen.getByRole('textbox', { name: /分组名称/ }), '  Backend Libraries  ');
  await userEvent.click(screen.getByRole('button', { name: '确定' }));

  expect(onSubmit).toHaveBeenCalledWith('Backend Libraries');
});

it('prefills the group being renamed and prevents accidental legacy merges', async () => {
  const user = userEvent.setup();
  const { props } = renderDialog({ initialName: 'Tools', existingNames: ['默认'] });
  expect(screen.getByRole('dialog', { name: '重命名分组' })).toBeInTheDocument();
  const input = screen.getByLabelText('分组名称');
  expect(input).toHaveValue('Tools');
  await user.clear(input);
  await user.type(input, 'Ungrouped{Enter}');
  expect(await screen.findByText('该名称为系统保留名称')).toBeInTheDocument();
  expect(props.onSubmit).not.toHaveBeenCalled();
  await user.clear(input);
  await user.type(input, '  Desktop  {Enter}');
  await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith('Desktop'));
});

it('disables the submit button while creating a group and ignores duplicate submit clicks', async () => {
  const user = userEvent.setup();
  const submit = (Promise as PromiseWithResolversConstructor).withResolvers<void>();
  const onSubmit = vi.fn().mockReturnValue(submit.promise);
  renderDialog({ onSubmit });

  await user.type(screen.getByRole('textbox', { name: /分组名称/ }), 'Backend Libraries');
  const submitButton = screen.getByRole('button', { name: '确定' });
  await user.click(submitButton);

  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(submitButton).toBeDisabled();

  await user.click(submitButton);

  expect(onSubmit).toHaveBeenCalledTimes(1);
  submit.resolve();
});

it('keeps the dialog open with the typed name and shows an inline error when creating a group fails', async () => {
  const user = userEvent.setup();
  const submit = (Promise as PromiseWithResolversConstructor).withResolvers<void>();
  const onSubmit = vi.fn().mockReturnValue(submit.promise);
  const onClose = vi.fn();
  renderDialog({ onClose, onSubmit });

  await user.type(screen.getByRole('textbox', { name: /分组名称/ }), 'Backend Libraries');
  await user.click(screen.getByRole('button', { name: '确定' }));
  submit.reject(new Error('创建分组失败'));

  expect(await screen.findByRole('dialog', { name: '新建分组' })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: /分组名称/ })).toHaveValue('Backend Libraries');
  expect(onClose).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByText('创建分组失败')).toBeInTheDocument());
});

it('renders localized Chinese dialog chrome and cancels without submitting', async () => {
  const onClose = vi.fn();
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  renderDialog({ onClose, onSubmit });

  expect(screen.getByRole('dialog', { name: '新建分组' })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: '分组名称' })).toHaveAttribute('placeholder', 'Backend Libraries');
  expect(screen.getByRole('button', { name: '确定' })).toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('renders English chrome and validation while preserving backend error messages', async () => {
  localStorage.setItem('octopus.locale', 'en');
  const onSubmit = vi.fn().mockRejectedValue(new Error('backend group conflict'));
  renderDialog({ onSubmit, existingNames: ['Existing Group'] });

  expect(screen.getByRole('dialog', { name: 'New group' })).toBeInTheDocument();
  const nameInput = screen.getByRole('textbox', { name: 'Group name' });
  expect(nameInput).toHaveAttribute('placeholder', 'Backend Libraries');
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

  await userEvent.type(nameInput, '   ');
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(await screen.findByText('Group name is required')).toBeInTheDocument();

  await userEvent.clear(nameInput);
  await userEvent.type(nameInput, ' Existing Group ');
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(await screen.findByText('Group already exists')).toBeInTheDocument();

  await userEvent.clear(nameInput);
  await userEvent.type(nameInput, 'New Group');
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(await screen.findByText('backend group conflict')).toBeInTheDocument();
});
