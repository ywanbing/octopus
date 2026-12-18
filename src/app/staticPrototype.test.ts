import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider';
import * as commands from '../lib/commands';
import type { DownloadTask } from '../models/download';
import { DownloadPage } from '../features/downloads/DownloadPage';
import { AppNavigation } from './AppNavigation';

const completedTask: DownloadTask = {
  id: 'fixture-completed',
  assetId: 'fixture-asset',
  projectName: 'fixture/octopus',
  releaseTag: 'v1.0.0',
  fileName: 'downloaded-fixture.bin',
  sourceId: 'original',
  sourceKind: 'original',
  sourceName: null,
  resolvedUrl: 'http://127.0.0.1:18765/original/fixture.bin?token=complete-value',
  destinationPath: 'C:\\octopus-ui-fixture\\downloaded-fixture.bin',
  temporaryPath: 'C:\\octopus-ui-fixture\\.downloaded-fixture.bin.fixture.octopus-part',
  status: 'completed',
  bytesWritten: 24,
  totalBytes: 24,
  errorCode: null,
  errorMessage: null,
  createdAt: '2026-07-13T10:00:00.000Z',
  updatedAt: '2026-07-13T10:00:01.000Z',
  completedAt: '2026-07-13T10:00:01.000Z',
};

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

describe('stable desktop structure', () => {
  it('makes all primary destinations accessible from projects', () => {
    const onChange = vi.fn();
    render(createElement(
      I18nProvider,
      null,
      createElement(AppNavigation, { currentView: 'projects', activeDownloadCount: 0, onChange }),
    ));

    const navigation = screen.getByRole('navigation', { name: '主菜单' });
    for (const name of ['动态', '项目', '下载', '设置']) {
      expect(within(navigation).getByRole('button', { name })).toBeEnabled();
    }
  });

  it('renders one unnested download main with selectable URL and destination path', async () => {
    vi.spyOn(commands, 'listDownloads').mockResolvedValue([completedTask]);
    vi.spyOn(commands, 'getSettings').mockResolvedValue({
      downloadDirectory: 'C:\\octopus-ui-fixture',
      proxyUrl: null,
      mirrors: [],
      translationMode: 'provider',
      activeAiProfileId: null,
      aiProfiles: [],
      activeTranslationProvider: 'google',
      translationProviders: [],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(createElement(
      I18nProvider,
      null,
      createElement(
        QueryClientProvider,
        { client },
        createElement(DownloadPage, { onNavigateSettings: vi.fn() }),
      ),
    ));

    expect(await screen.findByRole('heading', { name: '下载' })).toBeInTheDocument();
    expect(view.container.querySelectorAll('main')).toHaveLength(1);
    expect(view.container.querySelector('main main')).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: '下载详情' }));
    for (const value of [completedTask.resolvedUrl, completedTask.destinationPath]) {
      expect(await screen.findByText(value)).toHaveAttribute('tabindex', '0');
    }
  });
});
