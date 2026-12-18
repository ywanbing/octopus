import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import type { SourceKind } from '../../models/release';
import { ProjectAvatar } from './ProjectAvatar';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));
const image = 'data:image/png;base64,iVBORw0KGgo=';

function renderAvatar(source: SourceKind, owner: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <I18nProvider><ProjectAvatar source={source} owner={owner} /></I18nProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(isTauri).mockReturnValue(true);
  vi.stubGlobal('fetch', vi.fn());
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('ProjectAvatar', () => {
  it.each(['github', 'gitee'] as const)('loads %s avatars only via the desktop proxy', async (source) => {
    vi.mocked(invoke).mockResolvedValue(image);
    renderAvatar(source, 'octocat');

    expect(await screen.findByRole('img', { name: 'octocat 的账号头像' })).toHaveAttribute('src', image);
    expect(invoke).toHaveBeenCalledWith('owner_avatar', { source, owner: 'octocat' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not make a WebView request or call IPC outside Tauri', () => {
    vi.mocked(isTauri).mockReturnValue(false);
    renderAvatar('github', 'cli');
    expect(screen.getByText('GH')).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['https://images.example/avatar.png', 'data:text/html;base64,WA==', ''])('rejects non-image responses: %s', async (value) => {
    vi.mocked(invoke).mockResolvedValue(value);
    const { client } = renderAvatar('github', 'cli');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByText('GH')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('keeps the fallback when the proxy fails', async () => {
    vi.mocked(invoke).mockRejectedValue(new Error('offline'));
    const { client } = renderAvatar('github', 'cli');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByText('GH')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('restores the source fallback when the returned image cannot load', async () => {
    vi.mocked(invoke).mockResolvedValue(image);
    renderAvatar('gitee', 'mindspore');

    fireEvent.error(await screen.findByRole('img', { name: 'mindspore 的账号头像' }));

    expect(screen.getByText('GE')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
