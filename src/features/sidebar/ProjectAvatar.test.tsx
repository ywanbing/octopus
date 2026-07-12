import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import type { SourceKind } from '../../models/release';
import { ProjectAvatar } from './ProjectAvatar';

function renderAvatar(source: SourceKind, owner: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider><ProjectAvatar source={source} owner={owner} /></I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ProjectAvatar', () => {
  it.each([
    ['github' as const, 'octo cat', 'https://api.github.com/users/octo%20cat'],
    ['gitee' as const, 'octo cat', 'https://gitee.com/api/v5/users/octo%20cat'],
  ])('loads the %s owner avatar from its provider API', async (source, owner, endpoint) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ avatar_url: `https://images.example/${source}.png` }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAvatar(source, owner);

    const avatar = await screen.findByRole('img', { name: `${owner} 的账号头像` });
    expect(avatar).toHaveAttribute('src', `https://images.example/${source}.png`);
    expect(fetchMock).toHaveBeenCalledWith(endpoint, { headers: { Accept: 'application/json' } });
  });

  it.each([
    ['request failure', () => Promise.resolve({ ok: false, json: async () => ({}) })],
    ['missing avatar URL', () => Promise.resolve({ ok: true, json: async () => ({ avatar_url: '' }) })],
  ])('keeps the source fallback after %s', async (_name, response) => {
    vi.stubGlobal('fetch', vi.fn(response));
    renderAvatar('github', 'cli');

    expect(screen.getByText('GH')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('img')).not.toBeInTheDocument());
  });

  it('restores the source fallback when the returned image cannot load', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ avatar_url: 'https://images.example/broken.png' }),
    }));
    renderAvatar('gitee', 'mindspore');

    fireEvent.error(await screen.findByRole('img', { name: 'mindspore 的账号头像' }));

    expect(screen.getByText('GE')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
