import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { CreateGroupDialog } from './CreateGroupDialog';
type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
};

interface PromiseWithResolversConstructor extends PromiseConstructor {
  withResolvers<T>(): Deferred<T>;
}


it('rejects blank group names after trimming', async () => {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(<CreateGroupDialog open onClose={() => {}} onSubmit={onSubmit} existingNames={[]} />);

  await userEvent.type(screen.getByRole('textbox', { name: /分组名称/ }), '   ');
  await userEvent.click(screen.getByRole('button', { name: '确定' }));

  expect(await screen.findByText('分组名称不能为空')).toBeInTheDocument();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('rejects exact duplicate group names after trimming', async () => {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(<CreateGroupDialog open onClose={() => {}} onSubmit={onSubmit} existingNames={['Backend Libraries']} />);

  await userEvent.type(screen.getByRole('textbox', { name: /分组名称/ }), '  Backend Libraries  ');
  await userEvent.click(screen.getByRole('button', { name: '确定' }));

  expect(await screen.findByText('分组已存在')).toBeInTheDocument();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('submits trimmed valid group names', async () => {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(<CreateGroupDialog open onClose={() => {}} onSubmit={onSubmit} existingNames={['Mobile Apps']} />);

  await userEvent.type(screen.getByRole('textbox', { name: /分组名称/ }), '  Backend Libraries  ');
  await userEvent.click(screen.getByRole('button', { name: '确定' }));

  expect(onSubmit).toHaveBeenCalledWith('Backend Libraries');
});

it('disables the submit button while creating a group and ignores duplicate submit clicks', async () => {
  const user = userEvent.setup();
  const submit = (Promise as PromiseWithResolversConstructor).withResolvers<void>();
  const onSubmit = vi.fn().mockReturnValue(submit.promise);
  render(<CreateGroupDialog open onClose={() => {}} onSubmit={onSubmit} existingNames={[]} />);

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
  render(<CreateGroupDialog open onClose={onClose} onSubmit={onSubmit} existingNames={[]} />);

  await user.type(screen.getByRole('textbox', { name: /分组名称/ }), 'Backend Libraries');
  await user.click(screen.getByRole('button', { name: '确定' }));
  submit.reject(new Error('创建分组失败'));

  expect(await screen.findByRole('dialog', { name: '新建分组' })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: /分组名称/ })).toHaveValue('Backend Libraries');
  expect(onClose).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByText('创建分组失败')).toBeInTheDocument());
});
