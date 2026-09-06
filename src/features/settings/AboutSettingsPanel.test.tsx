import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getVersion } from '@tauri-apps/api/app';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { version } from '../../../src-tauri/tauri.conf.json';
import { I18nProvider } from '../../i18n/I18nProvider';
import { AboutSettingsPanel } from './AboutSettingsPanel';

vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem('octopus.locale', 'en');
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(openUrl).mockResolvedValue();
});

function renderAbout() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><I18nProvider><AboutSettingsPanel /></I18nProvider></QueryClientProvider>);
}

it('reads the running app version, disables copy while loading, and copies the exact version information', async () => {
  let resolve!: (version: string) => void;
  vi.mocked(getVersion).mockReturnValue(new Promise<string>((done) => { resolve = done; }));
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, 'writeText');
  renderAbout();
  const button = screen.getByRole('button', { name: 'Copy version information' });
  expect(screen.getByRole('status')).toHaveTextContent('Loading version');
  expect(button).toBeDisabled();
  resolve('9.8.7-beta.2');
  expect(await screen.findByText('v9.8.7-beta.2')).toBeInTheDocument();
  await user.hover(button);
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Copy version information');
  await user.click(button);
  expect(copy).toHaveBeenCalledWith('Octopus v9.8.7-beta.2');
  expect(await screen.findByRole('status')).toHaveTextContent('Version information copied');
});

it('uses the Tauri config version and native links in browser previews, with Chinese labels', async () => {
  localStorage.setItem('octopus.locale', 'zh-CN');
  vi.mocked(isTauri).mockReturnValue(false);
  renderAbout();
  expect(await screen.findByText(`v${version}`)).toBeInTheDocument();
  expect(getVersion).not.toHaveBeenCalled();
  expect(screen.getByRole('heading', { name: '关于' })).toBeInTheDocument();
  expect(screen.getByText('当前版本')).toBeInTheDocument();
  expect(screen.getByText('项目主页')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '复制版本信息' })).toBeEnabled();
  const link = screen.getByRole('link');
  expect(link).toHaveAttribute('href', 'https://gitee.com/work-cat/octopus');
  expect(link).toHaveAttribute('target', '_blank');
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  link.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  expect(openUrl).not.toHaveBeenCalled();
});

it.each([new Error('version command failed'), null])('offers retry without a preview fallback when the running version is unavailable (%s)', async (failure) => {
  if (failure) vi.mocked(getVersion).mockRejectedValueOnce(failure);
  else vi.mocked(getVersion).mockResolvedValueOnce('');
  vi.mocked(getVersion).mockResolvedValueOnce('2.3.4');
  renderAbout();
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load version information.');
  expect(screen.getByRole('button', { name: 'Copy version information' })).toBeDisabled();
  expect(screen.queryByText(`v${version}`)).not.toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('v2.3.4')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Copy version information' })).toBeEnabled();
});

it('keeps the version visible on clipboard failure and allows another copy attempt', async () => {
  vi.mocked(getVersion).mockResolvedValue('2.3.4');
  const user = userEvent.setup();
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce();
  renderAbout();
  await screen.findByText('v2.3.4');
  await user.click(screen.getByRole('button', { name: 'Copy version information' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Select the version text and copy it manually.');
  expect(screen.getByText('v2.3.4')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Copy version information' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Version information copied');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('opens the homepage using the desktop opener and reports launch failures', async () => {
  vi.mocked(getVersion).mockResolvedValue('2.3.4');
  vi.mocked(openUrl).mockRejectedValueOnce(new Error('no browser'));
  renderAbout();
  await userEvent.setup().click(screen.getByRole('link'));
  await waitFor(() => expect(openUrl).toHaveBeenCalledWith('https://gitee.com/work-cat/octopus'));
  expect(await screen.findByText('Could not open the browser. Check your system default browser settings.')).toBeInTheDocument();
});
