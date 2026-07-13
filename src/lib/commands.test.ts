import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelDownload,
  listDownloads,
  openDownloadFolder,
  pauseDownload,
  resumeDownload,
  retryDownload,
  saveDownloadSettings,
  saveMirrorSettings,
  saveNetworkSettings,
  saveTranslationSettings,
  startDownload,
} from './commands';
import type { DownloadTask } from '../models/download';
import type {
  SaveDownloadSettingsRequest,
  SaveMirrorSettingsRequest,
  SaveNetworkSettingsRequest,
  SaveTranslationSettingsRequest,
  Settings,
} from '../models/settings';

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));


const savedSettings: Settings = {
  downloadDirectory: 'C:\\Downloads',
  proxyUrl: 'http://proxy.example:8080',
  mirrors: [
    {
      id: 'mirror-7',
      name: 'Primary mirror',
      urlTemplate: 'https://mirror.example/{url}',
      enabled: true,
      sortOrder: 0,
    },
  ],
  activeTranslationProvider: 'microsoft',
  translationProviders: [
    {
      providerId: 'microsoft',
      endpoint: 'https://api.cognitive.microsofttranslator.com',
      appId: null,
      projectId: null,
      region: 'eastasia',
      credentialStatus: 'configured',
    },
  ],
};

const downloadTask: DownloadTask = {
  id: 'task-1',
  assetId: 'asset-1',
  projectName: 'owner/repo',
  releaseTag: 'v1.0.0',
  fileName: 'octopus.zip',
  sourceId: 'source-1',
  sourceKind: 'github',
  sourceName: null,
  resolvedUrl: 'https://example.test/octopus.zip',
  destinationPath: 'C:\\Downloads\\octopus.zip',
  temporaryPath: 'C:\\Downloads\\.octopus.zip.part',
  status: 'queued',
  bytesWritten: 0,
  totalBytes: 1024,
  errorCode: null,
  errorMessage: null,
  createdAt: '2026-07-13T10:00:00.000Z',
  updatedAt: '2026-07-13T10:00:00.000Z',
  completedAt: null,
};

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(savedSettings);
});

describe('settings category commands', () => {
  it('saves network settings through the network command and returns canonical settings', async () => {
    const request: SaveNetworkSettingsRequest = { proxyUrl: 'http://proxy.example:8080' };

    const result: Settings = await saveNetworkSettings(request);
    expect(result).toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_network_settings', { request });
  });

  it('saves mirror settings through the mirror command and returns canonical settings', async () => {
    const request: SaveMirrorSettingsRequest = {
      mirrors: [
        {
          id: 'mirror-7',
          name: 'Primary mirror',
          urlTemplate: 'https://mirror.example/{url}',
          enabled: true,
        },
        {
          id: null,
          name: 'New fallback',
          urlTemplate: 'https://fallback.example/{url}',
          enabled: false,
        },
      ],
    };

    const result: Settings = await saveMirrorSettings(request);
    expect(result).toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_mirror_settings', { request });
  });

  it('saves translation settings through the translation command and returns canonical settings', async () => {
    const request: SaveTranslationSettingsRequest = {
      activeTranslationProvider: 'microsoft',
      translationProviders: [
        {
          providerId: 'microsoft',
          endpoint: 'https://api.cognitive.microsofttranslator.com',
          appId: null,
          projectId: null,
          region: 'eastasia',
          credential: 'secret-token',
          clearCredential: false,
        },
      ],
    };

    const result: Settings = await saveTranslationSettings(request);
    expect(result).toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_translation_settings', { request });
  });
});

describe('download commands', () => {
  it.each([
    ['startDownload', () => startDownload('asset-1', 'source-1'), 'start_download', { assetId: 'asset-1', sourceId: 'source-1' }],
    ['pauseDownload', () => pauseDownload('task-1'), 'pause_download', { taskId: 'task-1' }],
    ['resumeDownload', () => resumeDownload('task-1'), 'resume_download', { taskId: 'task-1' }],
    ['cancelDownload', () => cancelDownload('task-1'), 'cancel_download', { taskId: 'task-1' }],
    ['retryDownload', () => retryDownload('task-1'), 'retry_download', { taskId: 'task-1' }],
  ] as const)('maps %s to its exact Tauri command and arguments', async (_name, call, command, arguments_) => {
    invokeMock.mockResolvedValueOnce(downloadTask);

    await expect(call()).resolves.toEqual(downloadTask);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith(command, arguments_);
  });

  it('lists downloads without command arguments', async () => {
    invokeMock.mockResolvedValueOnce([downloadTask]);

    await expect(listDownloads()).resolves.toEqual([downloadTask]);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('list_downloads');
  });

  it('saves the download directory through the download settings command', async () => {
    const request: SaveDownloadSettingsRequest = { downloadDirectory: 'C:\\Downloads' };

    await expect(saveDownloadSettings(request)).resolves.toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_download_settings', { request });
  });

  it.each([null, 'task-1'])('opens the download folder with an explicit nullable task id (%s)', async (taskId) => {
    invokeMock.mockResolvedValueOnce(undefined);

    await expect(openDownloadFolder(taskId)).resolves.toBeUndefined();
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('open_download_folder', { taskId });
  });
});
