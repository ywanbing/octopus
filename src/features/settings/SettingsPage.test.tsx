// @ts-expect-error -- Vitest runs in Node, while the production TypeScript project intentionally omits Node declarations.
import { readFileSync } from 'node:fs';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import * as commands from '../../lib/commands';
import type { Settings } from '../../models/settings';
import { SettingsPage } from './SettingsPage';

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/api/core', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@tauri-apps/api/core');
  return { ...actual, invoke: vi.fn() };
});

vi.mock('../../lib/commands', async () => {
  const actual = await vi.importActual<typeof commands>('../../lib/commands');
  return {
    ...actual,
    getSettings: vi.fn(),
    openDownloadFolder: vi.fn(),
    saveDownloadSettings: vi.fn(),
    saveNetworkSettings: vi.fn(),
    saveMirrorSettings: vi.fn(),
    saveTranslationSettings: vi.fn(),
    testAiTranslation: vi.fn(),
  };
});

const loadedSettings = {
  downloadDirectory: 'C:\\Downloads',
  proxyUrl: 'http://proxy.example:8080',
  mirrors: [
    { id: 'mirror-1', name: 'Primary', urlTemplate: 'https://mirror.example/{url}', enabled: true, sortOrder: 0 },
    { id: 'mirror-2', name: 'Backup', urlTemplate: 'https://backup.example/{url}', enabled: false, sortOrder: 1 },
  ],
  translationMode: 'provider',
  activeAiProfileId: 'profile-1',
  aiProfiles: [
    {
      id: 'profile-1',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-v3',
      apiKeyStatus: 'configured',
      headers: [{ id: 'header-1', name: 'X-Workspace', valueStatus: 'configured' }],
    },
    {
      id: 'profile-2',
      name: 'Company proxy',
      baseUrl: 'https://ai.company.test/v1',
      model: 'gpt-4o-mini',
      apiKeyStatus: 'missing',
      headers: [],
    },
  ],
  activeTranslationProvider: 'baidu',
  translationProviders: [
    { providerId: 'libretranslate', endpoint: 'https://libretranslate.com', appId: null, projectId: null, region: null, credentialStatus: 'missing' },
    { providerId: 'baidu', endpoint: null, appId: 'baidu-app', projectId: null, region: null, credentialStatus: 'configured' },
    { providerId: 'google', endpoint: null, appId: null, projectId: 'google-project', region: null, credentialStatus: 'missing' },
    { providerId: 'microsoft', endpoint: null, appId: null, projectId: null, region: 'eastasia', credentialStatus: 'missing' },
  ],
} satisfies Settings;

function withUnavailableHeader(settings: Settings = loadedSettings): Settings {
  return {
    ...settings,
    aiProfiles: settings.aiProfiles.map((profile) => profile.id === 'profile-1'
      ? {
        ...profile,
        headers: profile.headers.map((header) => ({ ...header, valueStatus: 'unavailable' as const })),
      }
      : profile),
  };
}

const stylesCss = readFileSync('src/styles.css', 'utf8') as string;

function declarationFor(selector: string, property: string) {
  const ruleStart = stylesCss.indexOf(`\n${selector} {`);
  const declarationStart = stylesCss.indexOf('{', ruleStart) + 1;
  const declarationEnd = stylesCss.indexOf('}', declarationStart);
  if (ruleStart < 0 || declarationStart === 0 || declarationEnd < 0) throw new Error(`Missing CSS rule for ${selector}`);

  const declaration = stylesCss.slice(declarationStart, declarationEnd)
    .split(';')
    .map((part: string) => part.trim())
    .find((part: string) => part.startsWith(`${property}:`));
  return declaration?.slice(property.length + 1).trim() ?? '';
}

const getSettings = vi.mocked(commands.getSettings);
const openDirectory = vi.mocked(open);
const openDownloadFolder = vi.mocked(commands.openDownloadFolder);
const saveDownloadSettings = vi.mocked(commands.saveDownloadSettings);
const saveNetworkSettings = vi.mocked(commands.saveNetworkSettings);
const saveMirrorSettings = vi.mocked(commands.saveMirrorSettings);
const saveTranslationSettings = vi.mocked(commands.saveTranslationSettings);
const testAiTranslation = vi.mocked(commands.testAiTranslation);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderSettings(client = createClient(), props: React.ComponentProps<typeof SettingsPage> = {}) {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}><I18nProvider>{children}</I18nProvider></QueryClientProvider>
  );
  return { client, ...render(<SettingsPage {...props} />, { wrapper: Wrapper }) };
}

async function categoryButton(name: 'General' | 'Network' | 'Downloads' | 'Download sources' | 'Translation' | 'About') {
  const navigation = await screen.findByRole('navigation', { name: /settings categories/i });
  return within(navigation).getByRole('button', { name });
}

async function openCategory(
  user: UserEvent,
  name: 'General' | 'Network' | 'Downloads' | 'Download sources' | 'Translation' | 'About',
) {
  await user.click(await categoryButton(name));
  return screen.findByRole('heading', { name });
}

async function viewTranslationProvider(
  user: UserEvent,
  name: 'LibreTranslate' | 'Baidu' | 'Google' | 'Microsoft',
  credentialStatus: 'configured' | 'missing',
) {
  const tabs = screen.queryByRole('tablist', { name: /translation APIs/i });
  if (tabs) {
    await user.click(within(tabs).getByRole('tab', { name: new RegExp(`^${name}, credential ${credentialStatus}`, 'i') }));
  }
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  openDirectory.mockReset();
  vi.mocked(invoke).mockReset();
  openDownloadFolder.mockReset();
  saveDownloadSettings.mockReset();
  getSettings.mockReset();
  saveNetworkSettings.mockReset();
  saveMirrorSettings.mockReset();
  saveTranslationSettings.mockReset();
  testAiTranslation.mockReset();
});

describe('Settings navigation and connection tools', () => {
  it('guards external navigation with the latest edits and releases the parent callback on unmount', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    let guard: ((leave: () => void) => void) | null = null;
    const leave = vi.fn();
    const user = userEvent.setup();
    const { unmount } = renderSettings(createClient(), {
      registerLeaveGuard: (next) => { guard = next; },
      generalExtras: <button>Workspace preferences</button>,
    });
    expect(await screen.findByRole('button', { name: 'Workspace preferences' })).toBeInTheDocument();
    act(() => { guard?.(leave); });
    expect(leave).toHaveBeenCalledOnce();
    leave.mockClear();
    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: 'Proxy URL' });
    await user.clear(proxy);
    act(() => { guard?.(leave); });
    await user.click(screen.getByRole('button', { name: 'Stay' }));
    expect(proxy).toHaveValue('');
    expect(leave).not.toHaveBeenCalled();
    act(() => { guard?.(leave); });
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(leave).toHaveBeenCalledOnce();
    expect(proxy).toHaveValue(loadedSettings.proxyUrl);
    expect(saveNetworkSettings).not.toHaveBeenCalled();
    unmount();
    expect(guard).toBeNull();
  });

  it('does not accept a native close until the requested save succeeds', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const saving = deferred<Settings>();
    saveNetworkSettings.mockRejectedValueOnce(new Error()).mockReturnValueOnce(saving.promise);
    let guard: ((leave: () => void) => void) | null = null;
    const close = vi.fn();
    const user = userEvent.setup();
    renderSettings(createClient(), { initialCategory: 'network', registerLeaveGuard: (next) => { guard = next; } });
    await user.clear(await screen.findByRole('textbox', { name: 'Proxy URL' }));
    act(() => { guard?.(close); });
    await user.click(screen.getByRole('button', { name: 'Save and leave' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not save/i);
    expect(close).not.toHaveBeenCalled();
    act(() => { guard?.(close); });
    await user.click(screen.getByRole('button', { name: 'Save and leave' }));
    act(() => { guard?.(close); });
    expect(close).not.toHaveBeenCalled();
    saving.resolve({ ...loadedSettings, proxyUrl: null });
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
  });

  it('allows retry after a picker error and never opens the old folder under a draft path', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    openDirectory.mockRejectedValueOnce(new Error('private OS error')).mockResolvedValueOnce('D:\\Draft');
    saveDownloadSettings.mockResolvedValue({ ...loadedSettings, downloadDirectory: 'D:\\Draft' });
    const user = userEvent.setup();
    renderSettings();
    await openCategory(user, 'Downloads');
    const choose = screen.getByRole('button', { name: 'Choose folder' });
    await user.click(choose);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not choose/i);
    await user.click(choose);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const openButton = screen.getByRole('button', { name: 'Open' });
    expect(openButton).toBeDisabled();
    await user.click(openButton);
    expect(openDownloadFolder).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save download settings' }));
    await waitFor(() => expect(openButton).toBeEnabled());
    await user.click(openButton);
    expect(openDownloadFolder).toHaveBeenCalledWith(null);
  });

  it('probes unsaved routes and retires previous latency on proxy edits', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    vi.mocked(invoke).mockResolvedValueOnce(53).mockRejectedValueOnce('private error');
    const user = userEvent.setup();
    renderSettings();
    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: 'Proxy URL' });
    await user.clear(proxy);
    await user.click(screen.getByRole('button', { name: 'Test GitHub connection' }));
    expect(invoke).toHaveBeenCalledWith('probe_connection', { target: 'github', proxyUrl: null, template: null });
    expect(await screen.findByText('53 ms')).toBeInTheDocument();
    await user.type(proxy, 'http://localhost:8888 ');
    expect(screen.queryByText('53 ms')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Test Gitee connection' }));
    expect(invoke).toHaveBeenCalledWith('probe_connection', { target: 'gitee', proxyUrl: 'http://localhost:8888', template: null });
    expect(await screen.findByRole('alert')).toHaveTextContent(/connection failed/i);
    expect(saveNetworkSettings).not.toHaveBeenCalled();
  });

  it('previews and probes a mirror directly; only commits its canonical default ID after sorting and saving', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    vi.mocked(invoke).mockResolvedValue(18);
    const [primary, backup] = loadedSettings.mirrors;
    saveMirrorSettings.mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ ...loadedSettings, mirrors: [
      { ...backup, sortOrder: 0 }, { ...primary, sortOrder: 1 }, { ...primary, id: 'new-id', name: 'Primary copy', sortOrder: 2 },
    ] });
    const user = userEvent.setup();
    renderSettings();
    await openCategory(user, 'Download sources');
    const source = screen.getByRole('combobox', { name: 'Default download source' });
    expect(within(source).queryByRole('option', { name: 'Backup' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Duplicate mirror 1' }));
    expect(screen.getByText(/^https:\/\/mirror\.example\/https:\/\/github\.com\//)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Test Mirror connection' }));
    expect(invoke).toHaveBeenCalledWith('probe_connection', { target: 'mirror', proxyUrl: null, template: primary.urlTemplate });
    await user.selectOptions(source, 'Primary copy');
    await user.click(screen.getByRole('button', { name: 'Sort by name' }));
    const save = screen.getByRole('button', { name: 'Save download sources' });
    await user.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not save/i);
    expect(localStorage.getItem('octopus.defaultSource')).toBeNull();
    await user.click(save);
    await screen.findByText('Settings saved');
    expect(saveMirrorSettings.mock.calls[1][0].mirrors.map((mirror) => mirror.id)).toEqual([backup.id, primary.id, null]);
    expect(localStorage.getItem('octopus.defaultSource')).toBe('new-id');
    expect(source).toHaveValue('new-id');
    await user.click(screen.getByRole('button', { name: 'Remove mirror 3' }));
    expect(source).toHaveValue('original');
    await user.click(await categoryButton('Network'));
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    await openCategory(user, 'Download sources');
    expect(screen.getByRole('combobox', { name: 'Default download source' })).toHaveValue('new-id');
  });

  it('copies profile metadata with new identities and no draft or stored credentials', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, translationMode: 'ai' });
    const user = userEvent.setup();
    renderSettings();
    await openCategory(user, 'Translation');
    await user.type(screen.getByLabelText(/^API key/i), 'private-key');
    await user.type(screen.getByLabelText(/header value 1/i), 'private-value');
    await user.click(screen.getByRole('button', { name: 'Copy configuration' }));
    expect(screen.getByLabelText(/^API key/i)).toHaveValue('');
    expect(screen.getByLabelText(/header value 1/i)).toHaveValue('');
    expect(screen.queryByRole('checkbox', { name: /clear saved/i })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /header name 1/i })).toHaveValue('X-Workspace');
    const disclosure = screen.getByRole('button', { name: /advanced/i });
    await user.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByRole('button', { name: 'Save translation settings' }));
    await waitFor(() => expect(screen.getByLabelText(/header value 1/i)).toHaveFocus());
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    expect(saveTranslationSettings).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/header value 1/i), 'replacement');
    testAiTranslation.mockResolvedValue({ latencyMs: 18 });
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    const copy = testAiTranslation.mock.calls[0][0].profile;
    expect(copy.id).not.toBe('profile-1');
    expect(copy.headers[0].id).not.toBe('header-1');
    expect(copy).toMatchObject({ name: 'DeepSeek copy', apiKey: null, model: 'deepseek-v3', headers: [{ value: 'replacement' }] });
  });

  it('ignores an older model list after changing the endpoint and allows manual entry on failure', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, translationMode: 'ai' });
    const previous = deferred<string[]>();
    vi.mocked(invoke).mockReturnValueOnce(previous.promise).mockRejectedValueOnce({ code: 'authentication' });
    const user = userEvent.setup();
    renderSettings();
    await openCategory(user, 'Translation');
    await user.click(screen.getByRole('button', { name: 'List models' }));
    await user.type(screen.getByRole('textbox', { name: 'Base URL' }), '/changed');
    await user.click(screen.getByRole('button', { name: 'List models' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/authentication failed/i);
    await act(async () => { previous.resolve(['stale']); await previous.promise; });
    expect(screen.queryByRole('combobox', { name: 'Available models' })).toBeNull();
    const model = screen.getByRole('textbox', { name: 'Model name' });
    await user.clear(model);
    await user.type(model, 'manual');
    expect(model).toHaveValue('manual');
  });

  it('lists models without a model name and previews a real sample from the selected model', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, translationMode: 'ai' });
    vi.mocked(invoke).mockResolvedValue(['model-a', 'model-b']);
    const result = { latencyMs: 9, sample: '你好' };
    testAiTranslation.mockResolvedValue(result);
    const user = userEvent.setup();
    renderSettings();
    await openCategory(user, 'Translation');
    const model = screen.getByRole('textbox', { name: 'Model name' });
    await user.clear(model);
    await user.click(screen.getByRole('button', { name: 'List models' }));
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Available models' }), 'model-b');
    expect(model).toHaveValue('model-b');
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('你好')).toBeInTheDocument();
    const { profile } = testAiTranslation.mock.calls[0][0];
    expect(profile.model).toBe('model-b');
    expect(invoke).toHaveBeenCalledWith('list_ai_models', { request: { profile: { ...profile, model: '' } } });
    await user.type(screen.getByRole('textbox', { name: 'Base URL' }), '/draft');
    expect(screen.queryByText('你好')).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Available models' })).toBeNull();
    expect(saveTranslationSettings).not.toHaveBeenCalled();
  });
});

describe('SettingsPage categorized settings', () => {
  it('centers the fixed-width settings content and gives System default more room', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    localStorage.setItem('octopus.locale', 'en');
    renderSettings();

    expect(await screen.findByRole('radio', { name: 'System default' })).toBeInTheDocument();
    expect(declarationFor('.settings-detail', 'justify-items')).toBe('center');
    expect(declarationFor('.settings-panel,\n.settings-feedback', 'width')).toBe('min(760px, 100%)');
    expect(declarationFor('.settings-panel--translation', 'width')).toBe('min(920px, 100%)');
    expect(declarationFor('.settings-section--language .ant-radio-wrapper', 'flex')).toBe('1');
    expect(declarationFor('.settings-section--language .ant-radio-wrapper:first-child', 'flex-grow')).toBe('1.5');
  });
  it('shows all settings categories in product order without a duplicate application title', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();

    const navigation = await screen.findByRole('navigation', { name: /settings categories/i });
    expect(within(navigation).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'General',
      'Network',
      'Downloads',
      'Download sources',
      'Translation',
      'About',
    ]);
    expect(screen.queryByText('Octopus')).not.toBeInTheDocument();
    expect(within(navigation).getByRole('button', { name: 'General' })).toHaveAttribute('aria-current', 'page');
  });

  it.each(['pending', 'failed'])('shows About independently of %s settings data and leaves without a save prompt', async (state) => {
    if (state === 'pending') getSettings.mockReturnValue(new Promise(() => {}));
    else getSettings.mockRejectedValue(new Error('settings unavailable'));
    renderSettings();
    const user = userEvent.setup();
    await openCategory(user, 'About');
    expect(await screen.findByText('Octopus')).toBeInTheDocument();
    expect(screen.queryByText('settings unavailable')).not.toBeInTheDocument();
    expect(screen.queryByRole('status', { name: /loading settings/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
    await openCategory(user, 'General');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(saveNetworkSettings).not.toHaveBeenCalled();
  });

  it.each(['Cancel', 'Discard changes', 'Save and switch'])('protects edits when entering About using %s', async (action) => {
    getSettings.mockResolvedValue(loadedSettings);
    saveNetworkSettings.mockResolvedValue({ ...loadedSettings, proxyUrl: 'http://changed.example' });
    renderSettings();
    const user = userEvent.setup();
    await openCategory(user, 'Network');
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'http://changed.example');
    await user.click(await categoryButton('About'));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('About');
    await user.click(within(dialog).getByRole('button', { name: action }));
    if (action === 'Cancel') {
      expect(input).toHaveValue('http://changed.example');
      expect(screen.queryByRole('heading', { name: 'About' })).not.toBeInTheDocument();
    } else {
      expect(await screen.findByRole('heading', { name: 'About' })).toBeInTheDocument();
      await openCategory(user, 'Network');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByRole('textbox')).toHaveValue(action === 'Discard changes' ? loadedSettings.proxyUrl : 'http://changed.example');
    }
    if (action === 'Save and switch') expect(saveNetworkSettings).toHaveBeenCalledWith({ proxyUrl: 'http://changed.example' });
    else expect(saveNetworkSettings).not.toHaveBeenCalled();
  });

  it('shows the complete read-only default directory, folder actions, restart guidance, and save action', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Downloads');

    expect(screen.getByRole('textbox', { name: 'Default download location' })).toHaveValue('C:\\Downloads');
    expect(screen.getByRole('textbox', { name: 'Default download location' })).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save download settings' })).toBeInTheDocument();
    expect(screen.getByText(/Exiting interrupts unfinished tasks/i)).toBeInTheDocument();
  });

  it('opens the directory picker with fixed options and leaves the clean draft unchanged when selection is cancelled', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    openDirectory.mockResolvedValue(null);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Downloads');
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));

    expect(openDirectory).toHaveBeenCalledWith({ directory: true, multiple: false });
    expect(screen.getByRole('textbox', { name: 'Default download location' })).toHaveValue('C:\\Downloads');
    await openCategory(user, 'Network');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the configured download folder through the controlled null task command', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    openDownloadFolder.mockResolvedValue();
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Downloads');
    await user.click(screen.getByRole('button', { name: 'Open' }));

    expect(openDownloadFolder).toHaveBeenCalledOnce();
    expect(openDownloadFolder).toHaveBeenCalledWith(null);
  });

  it('shows a localized folder-open error and clears it when a retry starts', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    openDownloadFolder
      .mockRejectedValueOnce(new Error('system path detail'))
      .mockResolvedValueOnce();
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Downloads');
    const openFolder = screen.getByRole('button', { name: 'Open' });
    await user.click(openFolder);

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not open the download folder. Try again.');
    expect(openDownloadFolder).toHaveBeenLastCalledWith(null);

    await user.click(openFolder);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(openDownloadFolder).toHaveBeenCalledTimes(2);
  });

  it('marks a selected directory dirty and uses the existing unsaved-category dialog', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    openDirectory.mockResolvedValue('D:\\Octopus');
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Downloads');
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    expect(screen.getByRole('status')).toHaveTextContent('Downloads has unsaved changes');
    await user.click(await categoryButton('Network'));

    const dialog = screen.getByRole('dialog', { name: /save downloads settings/i });
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }));
    expect(screen.getByRole('textbox', { name: 'Default download location' })).toHaveValue('D:\\Octopus');
  });

  it('uses a grammar-safe Chinese title for unsaved download settings without changing the navigation label', async () => {
    localStorage.setItem('octopus.locale', 'zh-CN');
    getSettings.mockResolvedValue(loadedSettings);
    openDirectory.mockResolvedValue('D:\\Octopus');
    renderSettings();
    const user = userEvent.setup();
    const navigation = await screen.findByRole('navigation', { name: '设置分类' });

    await user.click(within(navigation).getByRole('button', { name: '下载设置' }));
    await user.click(screen.getByRole('button', { name: '选择文件夹' }));
    await user.click(within(navigation).getByRole('button', { name: '网络' }));

    expect(screen.getByRole('dialog', { name: '保存下载设置？' })).toBeInTheDocument();
    expect(within(navigation).getByRole('button', { name: '下载设置' })).toBeInTheDocument();
  });

  it('saves only the selected directory and does not invalidate releases', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    openDirectory.mockResolvedValue('D:\\Octopus Downloads');
    const canonical = { ...loadedSettings, downloadDirectory: 'D:\\Octopus Downloads' };
    saveDownloadSettings.mockResolvedValue(canonical);
    const { client } = renderSettings();
    client.setQueryData(['releases', 'project-a'], ['fresh']);
    client.setQueryData(['projects'], ['unchanged']);
    const user = userEvent.setup();

    await openCategory(user, 'Downloads');
    await user.click(screen.getByRole('button', { name: 'Choose folder' }));
    await user.click(screen.getByRole('button', { name: 'Save download settings' }));

    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    expect(saveDownloadSettings).toHaveBeenCalledWith({ downloadDirectory: 'D:\\Octopus Downloads' });
    expect(saveNetworkSettings).not.toHaveBeenCalled();
    expect(saveMirrorSettings).not.toHaveBeenCalled();
    expect(saveTranslationSettings).not.toHaveBeenCalled();
    expect(client.getQueryData(['settings'])).toEqual(canonical);
    expect(client.getQueryState(['releases', 'project-a'])?.isInvalidated).toBe(false);
    expect(client.getQueryState(['projects'])?.isInvalidated).toBe(false);
  });

  it('keeps a newer directory selected while the previous directory save is in flight', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    openDirectory
      .mockResolvedValueOnce('D:\\Submitted')
      .mockResolvedValueOnce('E:\\Selected while saving');
    const pending = deferred<Settings>();
    saveDownloadSettings.mockReturnValue(pending.promise);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Downloads');
    const choose = screen.getByRole('button', { name: 'Choose folder' });
    await user.click(choose);
    await user.click(screen.getByRole('button', { name: 'Save download settings' }));
    await waitFor(() => expect(saveDownloadSettings).toHaveBeenCalledWith({ downloadDirectory: 'D:\\Submitted' }));
    await user.click(choose);
    pending.resolve({ ...loadedSettings, downloadDirectory: 'D:\\Submitted' });
    await waitFor(() => expect(screen.queryByText('Saving settings')).not.toBeInTheDocument());

    expect(screen.getByRole('textbox', { name: 'Default download location' })).toHaveValue('E:\\Selected while saving');
    expect(screen.queryByText('Settings saved')).not.toBeInTheDocument();
    await user.click(await categoryButton('Network'));
    expect(screen.getByRole('dialog', { name: /save downloads settings/i })).toBeInTheDocument();
  });

  it('keeps language immediate and never calls a persisted settings command', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();

    await userEvent.click(await screen.findByRole('radio', { name: '中文' }));

    expect(localStorage.getItem('octopus.locale')).toBe('zh-CN');
    expect(saveDownloadSettings).not.toHaveBeenCalled();
    expect(saveNetworkSettings).not.toHaveBeenCalled();
    expect(saveMirrorSettings).not.toHaveBeenCalled();
    expect(saveTranslationSettings).not.toHaveBeenCalled();
    expect(testAiTranslation).not.toHaveBeenCalled();
  });

  it('switches immediately when the active category is clean', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    await openCategory(user, 'Download sources');

    expect(screen.getByRole('heading', { name: 'Download sources' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cancels a dirty-category switch and returns focus to its navigation trigger', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://edited.example');
    const mirrors = await categoryButton('Download sources');
    await user.click(mirrors);

    const dialog = screen.getByRole('dialog', { name: /save network settings/i });
    expect(within(dialog).getByRole('button', { name: /save and switch/i })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }));

    expect(screen.getByRole('heading', { name: 'Network' })).toBeInTheDocument();
    expect(proxy).toHaveValue('https://edited.example');
    expect(mirrors).toHaveFocus();
  });

  it('returns focus to the attempted category when Escape cancels a dirty switch', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://edited.example');
    const target = await categoryButton('Translation');
    await user.click(target);

    expect(screen.getByRole('dialog', { name: /save network settings/i })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Network' })).toBeInTheDocument();
    expect(proxy).toHaveValue('https://edited.example');
    await waitFor(() => expect(target).toHaveFocus());
  });

  it.each([
    { action: 'save and switch' as const },
    { action: 'discard changes' as const },
  ])('focuses the target category after $action closes the dirty-category dialog', async ({ action }) => {
    getSettings.mockResolvedValue(loadedSettings);
    saveNetworkSettings.mockResolvedValue({ ...loadedSettings, proxyUrl: 'https://canonical.example' });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://edited.example');
    const target = await categoryButton('Download sources');
    await user.click(target);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(action, 'i') }));

    expect(await screen.findByRole('heading', { name: 'Download sources' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(target).toHaveFocus());
    expect(document.body).not.toHaveFocus();
  });


  it('discards only the dirty category, restores its canonical value, and switches', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://discarded.example');
    await user.click(await categoryButton('Download sources'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /discard changes/i }));

    expect(await screen.findByRole('heading', { name: 'Download sources' })).toBeInTheDocument();
    await openCategory(user, 'Network');
    expect(screen.getByRole('textbox', { name: /proxy url/i })).toHaveValue(loadedSettings.proxyUrl);
    expect(saveNetworkSettings).not.toHaveBeenCalled();
  });

  it('saves the dirty category and switches only after the command succeeds', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const canonical = { ...loadedSettings, proxyUrl: 'https://canonical.example' };
    saveNetworkSettings.mockResolvedValue(canonical);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, '  https://submitted.example  ');
    await user.click(await categoryButton('Translation'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /save and switch/i }));

    expect(await screen.findByRole('heading', { name: 'Translation' })).toBeInTheDocument();
    expect(saveNetworkSettings).toHaveBeenCalledWith({ proxyUrl: 'https://submitted.example' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('stays in the dirty category with its draft when save-and-switch fails', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveNetworkSettings.mockRejectedValue({ code: 'save_failed', message: 'Proxy could not be stored' });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://still-dirty.example');
    const target = await categoryButton('Translation');
    await user.click(target);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /save and switch/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Proxy could not be stored');
    expect(screen.getByRole('heading', { name: 'Network' })).toBeInTheDocument();
    expect(proxy).toHaveValue('https://still-dirty.example');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(target).toHaveFocus());
    expect(document.body).not.toHaveFocus();
  });

  it('disables every category trigger and the active save action while saving', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const pending = deferred<Settings>();
    saveNetworkSettings.mockReturnValue(pending.promise);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://pending.example');
    const save = screen.getByRole('button', { name: /save network settings/i });
    await user.click(save);
    await waitFor(() => expect(saveNetworkSettings).toHaveBeenCalledOnce());

    const navigation = screen.getByRole('navigation', { name: /settings categories/i });
    within(navigation).getAllByRole('button').forEach((button) => expect(button).toBeDisabled());
    expect(save).toBeDisabled();

    pending.resolve({ ...loadedSettings, proxyUrl: 'https://pending.example' });
    await waitFor(() => expect(save).toBeEnabled());
  });

  it('keeps saved and structured translation error results isolated to the category that produced them', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveNetworkSettings.mockResolvedValue({ ...loadedSettings, proxyUrl: 'https://saved.example' });
    saveTranslationSettings.mockRejectedValue({ code: 'provider_failed', message: 'Provider rejected settings' });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://saved.example');
    await user.click(screen.getByRole('button', { name: /save network settings/i }));
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();

    await openCategory(user, 'Translation');
    expect(screen.queryByText('Settings saved')).not.toBeInTheDocument();
    await viewTranslationProvider(user, 'LibreTranslate', 'missing');
    await user.type(screen.getByRole('textbox', { name: /LibreTranslate endpoint/i }), '/edited');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Provider rejected settings');

    await user.click(await categoryButton('Network'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /discard changes/i }));
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    expect(screen.queryByText('Provider rejected settings')).not.toBeInTheDocument();
  });

  it('retains newer edits made while saving and keeps them dirty against the canonical response', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const pending = deferred<Settings>();
    saveNetworkSettings.mockReturnValue(pending.promise);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://submitted.example');
    await user.click(screen.getByRole('button', { name: /save network settings/i }));
    await waitFor(() => expect(saveNetworkSettings).toHaveBeenCalledOnce());

    await user.clear(proxy);
    await user.type(proxy, 'https://typed-while-saving.example');
    pending.resolve({ ...loadedSettings, proxyUrl: 'https://canonical-submitted.example' });
    await waitFor(() => expect(screen.queryByText('Saving settings')).not.toBeInTheDocument());

    expect(proxy).toHaveValue('https://typed-while-saving.example');
    expect(screen.queryByText('Settings saved')).not.toBeInTheDocument();
    await user.click(await categoryButton('Download sources'));
    expect(screen.getByRole('dialog', { name: /save network settings/i })).toBeInTheDocument();
  });

  it('loads settings, surfaces a command error, and retries without losing the draft', async () => {
    getSettings
      .mockRejectedValueOnce({ code: 'settings_load_failed', message: 'Database unavailable' })
      .mockResolvedValueOnce(loadedSettings);
    saveNetworkSettings
      .mockRejectedValueOnce(new Error('database constraint details'))
      .mockResolvedValueOnce({ ...loadedSettings, proxyUrl: 'https://retry.example' });
    renderSettings();
    const user = userEvent.setup();

    const loadAlert = await screen.findByRole('alert');
    expect(loadAlert).toHaveTextContent('Database unavailable');
    await user.click(within(loadAlert).getByRole('button', { name: 'Retry' }));
    await openCategory(user, 'Network');

    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://retry.example');
    const save = screen.getByRole('button', { name: /save network settings/i });
    await user.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save settings. Try again.');
    expect(proxy).toHaveValue('https://retry.example');

    await user.click(save);
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(saveNetworkSettings).toHaveBeenCalledTimes(2);
  });

  it('validates proxy schemes before invoking the network command', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'ftp://proxy.example:21');
    const save = screen.getByRole('button', { name: /save network settings/i });
    await user.click(save);

    expect(proxy).toHaveAttribute('aria-invalid', 'true');
    expect(proxy).toHaveFocus();
    expect(screen.getByText(/proxy.*http.*https/i)).toBeInTheDocument();

    await user.click(save);
    expect(proxy).toHaveFocus();
    expect(saveNetworkSettings).not.toHaveBeenCalled();
  });

  it('focuses the invalid proxy instead of the attempted category after save-and-switch validation fails', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'ftp://proxy.example:21');
    const target = await categoryButton('Translation');
    await user.click(target);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /save and switch/i }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Network' })).toBeInTheDocument();
    expect(proxy).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(proxy).toHaveFocus());
    expect(target).not.toHaveFocus();
    expect(saveNetworkSettings).not.toHaveBeenCalled();
  });

  it('saves only the network payload without invalidating release caches', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const canonical = { ...loadedSettings, proxyUrl: 'https://canonical.example' };
    saveNetworkSettings.mockResolvedValue(canonical);
    const { client } = renderSettings();
    client.setQueryData(['releases', 'project-a'], ['stale']);
    client.setQueryData(['projects'], ['unchanged']);
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, '  https://submitted.example  ');
    await user.click(screen.getByRole('button', { name: /save network settings/i }));

    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    expect(saveNetworkSettings).toHaveBeenCalledWith({ proxyUrl: 'https://submitted.example' });
    expect(saveMirrorSettings).not.toHaveBeenCalled();
    expect(saveTranslationSettings).not.toHaveBeenCalled();
    expect(client.getQueryData(['settings'])).toEqual(canonical);
    expect(client.getQueryState(['releases', 'project-a'])?.isInvalidated).toBe(false);
    expect(client.getQueryState(['projects'])?.isInvalidated).toBe(false);
  });

  it('shows collapsed mirror summaries with accessible disclosure relationships and only one editor open', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Download sources');
    expect(screen.getByText('https://mirror.example/{url}')).toBeInTheDocument();
    expect(screen.getByText('https://backup.example/{url}')).toBeInTheDocument();
    expect(screen.getByText('Enabled')).toBeInTheDocument();
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /mirror 1 name/i })).not.toBeInTheDocument();

    const primaryOpener = screen.getByRole('button', { name: 'Edit mirror 1: Primary' });
    const backupOpener = screen.getByRole('button', { name: 'Edit mirror 2: Backup' });
    expect(primaryOpener).toHaveAttribute('aria-expanded', 'false');
    expect(backupOpener).toHaveAttribute('aria-expanded', 'false');
    const primaryControls = primaryOpener.getAttribute('aria-controls');
    const backupControls = backupOpener.getAttribute('aria-controls');
    expect(primaryControls).toBeTruthy();
    expect(backupControls).toBeTruthy();
    expect(primaryControls).not.toBe(backupControls);

    await user.click(primaryOpener);
    expect(primaryOpener).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(primaryControls!)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /mirror 1 name/i })).toHaveValue('Primary');

    await user.click(backupOpener);
    expect(primaryOpener).toHaveAttribute('aria-expanded', 'false');
    expect(backupOpener).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(primaryControls!)).not.toBeInTheDocument();
    expect(document.getElementById(backupControls!)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /mirror 1 name/i })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /mirror 2 name/i })).toHaveValue('Backup');

    await user.click(backupOpener);
    expect(backupOpener).toHaveAttribute('aria-expanded', 'false');
    expect(backupOpener).toHaveFocus();
    expect(document.getElementById(backupControls!)).not.toBeInTheDocument();
  });

  it('keeps the exact mirror opener name while describing its URL and enabled status', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Download sources');
    const primaryOpener = screen.getByRole('button', { name: 'Edit mirror 1: Primary' });
    const backupOpener = screen.getByRole('button', { name: 'Edit mirror 2: Backup' });

    expect(primaryOpener).toHaveAccessibleName('Edit mirror 1: Primary');
    expect(primaryOpener).toHaveAccessibleDescription(/https:\/\/mirror\.example\/\{url\}.*enabled/i);
    expect(backupOpener).toHaveAccessibleName('Edit mirror 2: Backup');
    expect(backupOpener).toHaveAccessibleDescription(/https:\/\/backup\.example\/\{url\}.*disabled/i);
  });

  it('focuses Add mirror after deleting the final mirror', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, mirrors: [loadedSettings.mirrors[0]] });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Download sources');
    await user.click(screen.getByRole('button', { name: 'Edit mirror 1: Primary' }));
    await user.click(screen.getByRole('button', { name: /remove mirror 1/i }));

    expect(screen.queryByRole('button', { name: /edit mirror 1:/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add mirror/i })).toHaveFocus();
  });

  it('keeps an expanded mirror identity stable while move and delete renumber its continuous order', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveMirrorSettings.mockResolvedValue({
      ...loadedSettings,
      mirrors: [{ ...loadedSettings.mirrors[1], sortOrder: 0 }],
    });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Download sources');
    const backupOpener = screen.getByRole('button', { name: 'Edit mirror 2: Backup' });
    const stableControls = backupOpener.getAttribute('aria-controls');
    expect(stableControls).toBeTruthy();
    await user.click(backupOpener);
    await user.click(screen.getByRole('button', { name: /move mirror 2 up/i }));

    const movedBackupOpener = screen.getByRole('button', { name: 'Edit mirror 1: Backup' });
    expect(movedBackupOpener).toHaveAttribute('aria-expanded', 'true');
    expect(movedBackupOpener).toHaveAttribute('aria-controls', stableControls);
    expect(screen.getByRole('textbox', { name: /mirror 1 name/i })).toHaveValue('Backup');

    await user.click(screen.getByRole('button', { name: /remove mirror 2/i }));
    expect(screen.getByRole('button', { name: 'Edit mirror 1: Backup' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('button', { name: /edit mirror 2:/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /save download sources/i }));

    await waitFor(() => expect(saveMirrorSettings).toHaveBeenCalledOnce());
    expect(saveMirrorSettings.mock.calls[0][0].mirrors.map((mirror) => mirror.id)).toEqual(['mirror-2']);
  });

  it('waits for mirror release invalidation before reporting the save as successful', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const canonical = {
      ...loadedSettings,
      mirrors: loadedSettings.mirrors.map((mirror) => mirror.id === 'mirror-1'
        ? { ...mirror, name: 'Primary updated' }
        : mirror),
    };
    saveMirrorSettings.mockResolvedValue(canonical);
    const { client } = renderSettings();
    const invalidation = deferred<void>();
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries').mockReturnValue(invalidation.promise);
    const user = userEvent.setup();

    await openCategory(user, 'Download sources');
    await user.click(screen.getByRole('button', { name: 'Edit mirror 1: Primary' }));
    const name = screen.getByRole('textbox', { name: /mirror 1 name/i });
    await user.clear(name);
    await user.type(name, 'Primary updated');
    await user.click(screen.getByRole('button', { name: /save download sources/i }));

    await waitFor(() => expect(saveMirrorSettings).toHaveBeenCalledOnce());
    expect(invalidateQueries).toHaveBeenCalledOnce();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['releases'] }, { throwOnError: true });
    expect(screen.queryByText('Settings saved')).not.toBeInTheDocument();

    invalidation.resolve(undefined);
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
  });

  it('keeps persisted mirror state canonical but reports a recoverable error when release refresh fails', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const canonical = {
      ...loadedSettings,
      mirrors: loadedSettings.mirrors.map((mirror) => mirror.id === 'mirror-1'
        ? { ...mirror, name: 'Primary updated' }
        : mirror),
    };
    saveMirrorSettings.mockResolvedValue(canonical);
    const { client } = renderSettings();
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries').mockRejectedValue(new Error('release refresh failed'));
    const user = userEvent.setup();

    await openCategory(user, 'Download sources');
    await user.click(screen.getByRole('button', { name: 'Edit mirror 1: Primary' }));
    const name = screen.getByRole('textbox', { name: /mirror 1 name/i });
    await user.clear(name);
    await user.type(name, 'Primary updated');
    await user.click(screen.getByRole('button', { name: /save download sources/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save settings. Try again.');
    expect(screen.queryByText('Settings saved')).not.toBeInTheDocument();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['releases'] }, { throwOnError: true });
    expect(client.getQueryData(['settings'])).toEqual(canonical);
    expect(name).toHaveValue('Primary updated');
    expect(screen.queryByText('Download sources has unsaved changes')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save download sources/i })).toBeEnabled();

    await user.click(await categoryButton('Network'));
    expect(await screen.findByRole('heading', { name: 'Network' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('adds, reorders, and removes mirrors and saves only their ordered payload', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const canonical = {
      ...loadedSettings,
      mirrors: [
        { ...loadedSettings.mirrors[0], sortOrder: 0 },
        { id: 'new-1', name: 'New mirror', urlTemplate: 'https://new.example/{url}', enabled: true, sortOrder: 1 },
      ],
    };
    saveMirrorSettings.mockResolvedValue(canonical);
    const { client } = renderSettings();
    client.setQueryData(['releases', 'project-a'], ['fresh']);
    const user = userEvent.setup();

    await openCategory(user, 'Download sources');
    await user.click(screen.getByRole('button', { name: 'Edit mirror 2: Backup' }));
    await user.click(screen.getByRole('button', { name: /move mirror 2 up/i }));
    expect(screen.getByRole('textbox', { name: /mirror 1 name/i })).toHaveValue('Backup');
    await user.click(screen.getByRole('button', { name: /remove mirror 1/i }));
    await user.click(screen.getByRole('button', { name: /add mirror/i }));
    await user.type(screen.getByRole('textbox', { name: /mirror 2 name/i }), ' New mirror ');
    await user.type(screen.getByRole('textbox', { name: /mirror 2 url template/i }), ' https://new.example/{{url} ');
    await user.click(screen.getByRole('button', { name: /save download sources/i }));

    await waitFor(() => expect(saveMirrorSettings).toHaveBeenCalledOnce());
    expect(saveMirrorSettings).toHaveBeenCalledWith({
      mirrors: [
        { id: 'mirror-1', name: 'Primary', urlTemplate: 'https://mirror.example/{url}', enabled: true },
        { id: null, name: 'New mirror', urlTemplate: 'https://new.example/{url}', enabled: true },
      ],
    });
    expect(saveNetworkSettings).not.toHaveBeenCalled();
    expect(saveTranslationSettings).not.toHaveBeenCalled();
    expect(client.getQueryData(['settings'])).toEqual(canonical);
    expect(client.getQueryState(['releases', 'project-a'])?.isInvalidated).toBe(true);
  });
  it('adds, opens, and focuses the first mirror before saving only its exact mirror payload', async () => {
    const emptySettings = { ...loadedSettings, mirrors: [] };
    const canonical = {
      ...emptySettings,
      mirrors: [
        { id: 'new-0', name: 'First mirror', urlTemplate: 'https://first.example/{url}', enabled: true, sortOrder: 0 },
      ],
    };
    getSettings.mockResolvedValue(emptySettings);
    saveMirrorSettings.mockResolvedValue(canonical);
    const { client } = renderSettings();
    client.setQueryData(['releases', 'project-a'], ['fresh']);
    client.setQueryData(['projects'], ['unchanged']);
    const user = userEvent.setup();

    await openCategory(user, 'Download sources');
    await user.click(screen.getByRole('button', { name: /add mirror/i }));
    const name = screen.getByRole('textbox', { name: /mirror 1 name/i });
    expect(name).toHaveFocus();
    expect(screen.getByRole('button', { name: /edit mirror 1:/i })).toHaveAttribute('aria-expanded', 'true');
    await user.type(name, 'First mirror');
    await user.type(screen.getByRole('textbox', { name: /mirror 1 url template/i }), 'https://first.example/{{url}');
    await user.click(screen.getByRole('button', { name: /save download sources/i }));

    await waitFor(() => expect(saveMirrorSettings).toHaveBeenCalledOnce());
    expect(saveMirrorSettings).toHaveBeenCalledWith({
      mirrors: [
        { id: null, name: 'First mirror', urlTemplate: 'https://first.example/{url}', enabled: true },
      ],
    });
    expect(saveNetworkSettings).not.toHaveBeenCalled();
    expect(saveTranslationSettings).not.toHaveBeenCalled();
    expect(client.getQueryData(['settings'])).toEqual(canonical);
    expect(client.getQueryState(['releases', 'project-a'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['projects'])?.isInvalidated).toBe(false);
  });


  it('explains that mirrors connect directly even when a proxy is configured', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    expect(screen.getByText(/mirrors? always (?:connect|download) directly/i)).toBeInTheDocument();
  });

  it('saves AI mode, active profile, profiles, headers, and existing providers together', async () => {
    const canonical = {
      ...loadedSettings,
      translationMode: 'ai' as const,
      aiProfiles: loadedSettings.aiProfiles.map((profile) => profile.id === 'profile-1'
        ? { ...profile, model: 'deepseek-chat' }
        : profile),
    };
    getSettings.mockResolvedValue(loadedSettings);
    saveTranslationSettings.mockResolvedValue(canonical);
    const { client } = renderSettings();
    client.setQueryData(['releases', 'project-a'], ['stale']);
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.click(screen.getByRole('radio', { name: /AI models/i }));
    await user.click(screen.getByRole('tab', { name: /DeepSeek/ }));
    const model = screen.getByRole('textbox', { name: /model name/i });
    await user.clear(model);
    await user.type(model, 'deepseek-chat');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    expect(saveTranslationSettings.mock.calls[0][0]).toEqual({
      translationMode: 'ai',
      activeAiProfileId: 'profile-1',
      aiProfiles: [
        {
          id: 'profile-1',
          name: 'DeepSeek',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKey: null,
          clearApiKey: false,
          headers: [{ id: 'header-1', name: 'X-Workspace', value: null, clearValue: false }],
        },
        {
          id: 'profile-2',
          name: 'Company proxy',
          baseUrl: 'https://ai.company.test/v1',
          model: 'gpt-4o-mini',
          apiKey: null,
          clearApiKey: false,
          headers: [],
        },
      ],
      activeTranslationProvider: 'baidu',
      translationProviders: [
        { providerId: 'libretranslate', endpoint: 'https://libretranslate.com', appId: null, projectId: null, region: null, credential: null, clearCredential: false },
        { providerId: 'baidu', endpoint: null, appId: 'baidu-app', projectId: null, region: null, credential: null, clearCredential: false },
        { providerId: 'google', endpoint: null, appId: null, projectId: 'google-project', region: null, credential: null, clearCredential: false },
        { providerId: 'microsoft', endpoint: null, appId: null, projectId: null, region: 'eastasia', credential: null, clearCredential: false },
      ],
    });
    expect(client.getQueryData(['settings'])).toEqual(canonical);
    expect(client.getQueryState(['releases', 'project-a'])?.isInvalidated).toBe(false);
  });

  it('saves provider mode while preserving an unavailable Header on an inactive AI profile', async () => {
    const initial = withUnavailableHeader();
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings.mockResolvedValue(initial);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.type(screen.getByRole('textbox', { name: /Baidu app ID/i }), '-updated');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    expect(saveTranslationSettings.mock.calls[0][0].aiProfiles[0].headers).toEqual([{
      id: 'header-1',
      name: 'X-Workspace',
      value: null,
      clearValue: false,
    }]);
  });

  it('saves AI mode when only an inactive profile has an unavailable Header', async () => {
    const initial = {
      ...withUnavailableHeader(),
      translationMode: 'ai' as const,
      activeAiProfileId: 'profile-2',
    };
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings.mockResolvedValue(initial);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.type(screen.getByRole('textbox', { name: /model name/i }), '-updated');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    const request = saveTranslationSettings.mock.calls[0][0];
    expect(request).toMatchObject({ translationMode: 'ai', activeAiProfileId: 'profile-2' });
    expect(request.aiProfiles.find((profile) => profile.id === 'profile-1')?.headers).toEqual([{
      id: 'header-1',
      name: 'X-Workspace',
      value: null,
      clearValue: false,
    }]);
  });

  it('labels an unavailable Header distinctly and saves its plaintext replacement', async () => {
    const initial = withUnavailableHeader();
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings.mockResolvedValue(initial);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.click(screen.getByRole('button', { name: /manage AI configurations/i }));
    const value = screen.getByLabelText(/Header value 1/i);
    const valueField = value.closest('label');
    expect(valueField).not.toBeNull();
    expect(within(valueField!).getByText(/credential status unavailable/i)).toBeInTheDocument();
    expect(within(valueField!).queryByText(/credential configured/i)).not.toBeInTheDocument();
    await user.type(value, 'replacement-header');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    expect(saveTranslationSettings.mock.calls[0][0].aiProfiles[0].headers).toEqual([{
      id: 'header-1',
      name: 'X-Workspace',
      value: 'replacement-header',
      clearValue: false,
    }]);
  });

  it('allows explicitly clearing an unavailable Header and sends clearValue', async () => {
    const initial = withUnavailableHeader();
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings.mockResolvedValue(initial);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.click(screen.getByRole('button', { name: /manage AI configurations/i }));
    await user.click(screen.getByRole('checkbox', { name: /clear saved value for Header 1/i }));
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    expect(saveTranslationSettings.mock.calls[0][0].aiProfiles[0].headers).toEqual([{
      id: 'header-1',
      name: 'X-Workspace',
      value: null,
      clearValue: true,
    }]);
  });

  it('tests the current unsaved AI profile without saving the category and preserves success focus', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, translationMode: 'ai' });
    testAiTranslation.mockResolvedValue({ latencyMs: 120 });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const baseUrl = screen.getByRole('textbox', { name: /base URL/i });
    await user.type(baseUrl, '/draft');
    const test = screen.getByRole('button', { name: /test connection/i });
    await user.click(test);

    await waitFor(() => expect(testAiTranslation).toHaveBeenCalledOnce());
    expect(testAiTranslation).toHaveBeenCalledWith({
      profile: expect.objectContaining({
        id: 'profile-1',
        baseUrl: 'https://api.deepseek.com/v1/draft',
        model: 'deepseek-v3',
        headers: [{ id: 'header-1', name: 'X-Workspace', value: null, clearValue: false }],
      }),
    });
    expect(saveTranslationSettings).not.toHaveBeenCalled();
    expect(await screen.findByText(/120 ms/)).toBeInTheDocument();
    expect(test).toHaveFocus();
  });

  it.each([
    ['network', /could not reach the service.*try again/i],
    ['http', /unexpected HTTP status.*try again/i],
  ])('surfaces the %s AI test error without moving focus away from the connection action', async (code, message) => {
    getSettings.mockResolvedValue({ ...loadedSettings, translationMode: 'ai' });
    testAiTranslation.mockRejectedValue({ code, message: 'backend detail' });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const test = screen.getByRole('button', { name: /test connection/i });
    await user.click(test);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: /retry connection test/i })).toBeEnabled();
    expect(test).toHaveFocus();
  });

  it('clears a stale AI connection-test result after editing the profile', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, translationMode: 'ai' });
    testAiTranslation.mockRejectedValue({ code: 'http', message: 'backend detail' });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.click(screen.getByRole('button', { name: /test connection/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/unexpected HTTP status/i);

    await user.type(screen.getByRole('textbox', { name: /model name/i }), '-edited');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry connection test/i })).not.toBeInTheDocument();
  });

  it.each([
    ['query', 'https://ai.company.test/v1?tenant=x'],
    ['fragment', 'https://ai.company.test/v1#fragment'],
  ])('routes a %s base URL error to the owning profile field and blocks persistence', async (_, invalidBaseUrl) => {
    getSettings.mockResolvedValue({
      ...loadedSettings,
      translationMode: 'ai',
      aiProfiles: loadedSettings.aiProfiles.map((profile) => profile.id === 'profile-2'
        ? { ...profile, baseUrl: invalidBaseUrl }
        : profile),
    });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.type(screen.getByRole('textbox', { name: /model name/i }), '-edited');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    const invalidBaseUrlField = await screen.findByRole('textbox', { name: /base URL/i });
    expect(screen.getByRole('tab', { name: /Company proxy/ })).toHaveAttribute('aria-selected', 'true');
    expect(invalidBaseUrlField).toHaveValue(invalidBaseUrl);
    expect(invalidBaseUrlField).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/complete http or https URL/i)).toHaveAttribute('role', 'alert');
    await waitFor(() => expect(invalidBaseUrlField).toHaveFocus());
    expect(saveTranslationSettings).not.toHaveBeenCalled();
    expect(testAiTranslation).not.toHaveBeenCalled();
  });

  it.each([
    ['query', 'https://api.deepseek.com/v1?tenant=x'],
    ['fragment', 'https://api.deepseek.com/v1#fragment'],
  ])('focuses the current profile base URL and blocks testing when it contains a %s', async (_, invalidBaseUrl) => {
    getSettings.mockResolvedValue({ ...loadedSettings, translationMode: 'ai' });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const baseUrl = screen.getByRole('textbox', { name: /base URL/i });
    await user.clear(baseUrl);
    await user.type(baseUrl, invalidBaseUrl);
    await user.click(screen.getByRole('button', { name: /test connection/i }));

    expect(baseUrl).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/complete http or https URL/i)).toHaveAttribute('role', 'alert');
    await waitFor(() => expect(baseUrl).toHaveFocus());
    expect(testAiTranslation).not.toHaveBeenCalled();
    expect(saveTranslationSettings).not.toHaveBeenCalled();
  });


  it('routes the first invalid AI profile to its model field and focuses it', async () => {
    getSettings.mockResolvedValue({
      ...loadedSettings,
      translationMode: 'ai',
      aiProfiles: loadedSettings.aiProfiles.map((profile) => profile.id === 'profile-2'
        ? { ...profile, model: '' }
        : profile),
    });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.type(screen.getByRole('textbox', { name: /model name/i }), '-edited');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    const invalidModel = await screen.findByRole('textbox', { name: /model name/i });
    expect(screen.getByRole('tab', { name: /Company proxy/ })).toHaveAttribute('aria-selected', 'true');
    expect(invalidModel).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(invalidModel).toHaveFocus());
    expect(saveTranslationSettings).not.toHaveBeenCalled();
  });

  it('routes the first invalid Header to its owning profile and focuses the Header name', async () => {
    getSettings.mockResolvedValue({
      ...loadedSettings,
      translationMode: 'ai',
      aiProfiles: loadedSettings.aiProfiles.map((profile) => profile.id === 'profile-2'
        ? { ...profile, headers: [{ id: 'header-2', name: '', valueStatus: 'configured' as const }] }
        : profile),
    });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.type(screen.getByRole('textbox', { name: /model name/i }), '-edited');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    const headerName = await screen.findByRole('textbox', { name: /header name 1/i });
    expect(screen.getByRole('tab', { name: /Company proxy/ })).toHaveAttribute('aria-selected', 'true');
    expect(headerName).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(headerName).toHaveFocus());
    expect(saveTranslationSettings).not.toHaveBeenCalled();
  });

  it('keeps newer AI edits dirty when a successful save returns canonical settings', async () => {
    const initial = { ...loadedSettings, translationMode: 'ai' as const };
    const pending = deferred<Settings>();
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings.mockReturnValue(pending.promise);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const model = screen.getByRole('textbox', { name: /model name/i });
    await user.clear(model);
    await user.type(model, 'submitted-model');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));
    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());

    await user.clear(model);
    await user.type(model, 'newer-model');
    pending.resolve({
      ...initial,
      aiProfiles: initial.aiProfiles.map((profile) => profile.id === 'profile-1'
        ? { ...profile, model: 'canonical-model' }
        : profile),
    });
    await waitFor(() => expect(screen.queryByText('Saving settings')).not.toBeInTheDocument());

    expect(model).toHaveValue('newer-model');
    expect(screen.queryByText('Settings saved')).not.toBeInTheDocument();
    await user.click(await categoryButton('Network'));
    expect(screen.getByRole('dialog', { name: /save translation settings/i })).toBeInTheDocument();
  });

  it('drops an applied cleared Header after another field changes while the save is pending', async () => {
    const initial = { ...loadedSettings, translationMode: 'ai' as const };
    const canonicalWithoutHeader: Settings = {
      ...initial,
      aiProfiles: initial.aiProfiles.map((profile) => profile.id === 'profile-1'
        ? { ...profile, headers: [] }
        : profile),
    };
    const pending = deferred<Settings>();
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings.mockReturnValue(pending.promise);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.click(screen.getByRole('checkbox', { name: /clear saved value for header 1/i }));
    const save = screen.getByRole('button', { name: /save translation settings/i });
    await user.click(save);
    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());

    const model = screen.getByRole('textbox', { name: /model name/i });
    await user.type(model, '-newer');
    pending.resolve(canonicalWithoutHeader);
    await waitFor(() => expect(screen.queryByText('Saving settings')).not.toBeInTheDocument());

    expect(screen.queryByLabelText(/header name 1/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/header value 1/i)).not.toBeInTheDocument();
    await user.clear(model);
    await user.type(model, 'deepseek-v3');
    await waitFor(() => expect(save).toBeDisabled());
  });

  it('keeps a newer Header replacement value dirty and missing after its pending clear is applied', async () => {
    const initial = { ...loadedSettings, translationMode: 'ai' as const };
    const canonicalWithoutHeader: Settings = {
      ...initial,
      aiProfiles: initial.aiProfiles.map((profile) => profile.id === 'profile-1'
        ? { ...profile, headers: [] }
        : profile),
    };
    const pending = deferred<Settings>();
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(initial);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.click(screen.getByRole('checkbox', { name: /clear saved value for header 1/i }));
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));
    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());

    const headerValue = screen.getByLabelText(/header value 1/i);
    await user.type(headerValue, 'newer-header-secret');
    pending.resolve(canonicalWithoutHeader);
    await waitFor(() => expect(screen.queryByText('Saving settings')).not.toBeInTheDocument());

    expect(headerValue).toHaveValue('newer-header-secret');
    expect(screen.queryByRole('checkbox', { name: /clear saved value for header 1/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));
    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledTimes(2));
    expect(saveTranslationSettings.mock.calls[1][0].aiProfiles[0].headers).toEqual([{
      id: 'header-1',
      name: 'X-Workspace',
      value: 'newer-header-secret',
      clearValue: false,
    }]);
  });

  it('routes a concurrently unchecked applied Header clear to its now-missing value field', async () => {
    const initial = { ...loadedSettings, translationMode: 'ai' as const };
    const canonicalWithoutHeader: Settings = {
      ...initial,
      aiProfiles: initial.aiProfiles.map((profile) => profile.id === 'profile-1'
        ? { ...profile, headers: [] }
        : profile),
    };
    const pending = deferred<Settings>();
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings.mockReturnValue(pending.promise);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const clear = screen.getByRole('checkbox', { name: /clear saved value for header 1/i });
    await user.click(clear);
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));
    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());

    await user.click(clear);
    pending.resolve(canonicalWithoutHeader);
    await waitFor(() => expect(screen.queryByText('Saving settings')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    const headerValue = await screen.findByLabelText(/header value 1/i);
    expect(headerValue).toHaveValue('');
    expect(headerValue).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(headerValue).toHaveFocus());
    expect(screen.getByRole('alert')).toHaveTextContent('Header value is required.');
    expect(saveTranslationSettings).toHaveBeenCalledOnce();
  });

  it('protects the active AI profile until provider mode and clears it when that profile is deleted', async () => {
    const initial = { ...loadedSettings, translationMode: 'ai' as const };
    const canonical = {
      ...initial,
      translationMode: 'provider' as const,
      activeAiProfileId: null,
      aiProfiles: initial.aiProfiles.filter((profile) => profile.id !== 'profile-1'),
    };
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings.mockResolvedValue(canonical);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    expect(screen.getByRole('button', { name: /delete configuration/i })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: /translation API/i }));
    await user.click(screen.getByRole('button', { name: /manage AI configurations/i }));
    await user.click(screen.getByRole('button', { name: /delete configuration/i }));
    await user.click(within(screen.getByRole('dialog', { name: /delete DeepSeek/i })).getByRole('button', { name: /^delete$/i }));
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    expect(saveTranslationSettings.mock.calls[0][0]).toMatchObject({
      translationMode: 'provider',
      activeAiProfileId: null,
      aiProfiles: [expect.objectContaining({ id: 'profile-2' })],
    });
  });

  it('discards an unsaved tested profile, clears its result, and restores the active viewed profile', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, translationMode: 'ai' });
    testAiTranslation.mockResolvedValue({ latencyMs: 120 });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await user.click(screen.getByRole('tab', { name: /Company proxy/ }));
    await user.type(screen.getByRole('textbox', { name: /base URL/i }), '/draft');
    await user.click(screen.getByRole('button', { name: /test connection/i }));
    expect(await screen.findByText(/120 ms/)).toBeInTheDocument();

    await user.click(await categoryButton('Network'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /discard changes/i }));
    await openCategory(user, 'Translation');

    expect(screen.getByRole('tab', { name: /DeepSeek/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText(/120 ms/)).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /base URL/i })).toHaveValue('https://api.deepseek.com/v1');
    expect(saveTranslationSettings).not.toHaveBeenCalled();
  });

  it('links credential-labelled provider tabs to the only visible provider editor', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const tabs = screen.getByRole('tablist', { name: 'Translation APIs' });
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual([
      'LibreTranslate, Credential missing',
      'Baidu, Credential configured, Current configuration',
      'Google, Credential missing',
      'Microsoft, Credential missing',
    ]);

    const baiduTab = within(tabs).getByRole('tab', { name: /^Baidu, Credential configured/ });
    const baiduPanel = screen.getByRole('tabpanel', { name: /^Baidu, Credential configured/ });
    expect(baiduTab).toHaveAttribute('aria-selected', 'true');
    expect(baiduTab).toHaveAttribute('aria-controls', baiduPanel.id);
    expect(baiduPanel).toHaveAttribute('aria-labelledby', baiduTab.id);
    expect(within(baiduPanel).getByRole('textbox', { name: /Baidu app ID/i })).toHaveValue('baidu-app');
    expect(within(baiduPanel).getByLabelText(/^Baidu secret$/i)).toHaveAttribute('type', 'password');
    expect(screen.queryByRole('textbox', { name: /LibreTranslate endpoint|Google project ID|Microsoft region/i })).not.toBeInTheDocument();
  });

  it('links only the selected provider tab to the mounted panel and moves the relationship on click', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const tabs = screen.getByRole('tablist', { name: 'Translation APIs' });
    const expectedTabs = [
      { name: 'LibreTranslate, Credential missing', providerId: 'libretranslate' },
      { name: 'Baidu, Credential configured, Current configuration', providerId: 'baidu' },
      { name: 'Google, Credential missing', providerId: 'google' },
      { name: 'Microsoft, Credential missing', providerId: 'microsoft' },
    ] as const;
    const assertProviderLinkage = (selectedProviderId: 'baidu' | 'google', expectsFocus: boolean) => {
      const selectedTab = expectedTabs.find(({ providerId }) => providerId === selectedProviderId)!;
      const panel = screen.getByRole('tabpanel', { name: selectedTab.name });

      for (const { name, providerId } of expectedTabs) {
        const tab = within(tabs).getByRole('tab', { name });
        const selected = providerId === selectedProviderId;
        expect(tab).toHaveAttribute('aria-selected', String(selected));
        if (selected) expect(tab).toHaveAttribute('aria-controls', panel.id);
        else expect(tab).not.toHaveAttribute('aria-controls');
      }

      const tab = within(tabs).getByRole('tab', { name: selectedTab.name });
      expect(panel).toHaveAttribute('id', `translation-provider-panel-${selectedProviderId}`);
      expect(panel).toHaveAttribute('aria-labelledby', tab.id);
      if (expectsFocus) expect(tab).toHaveFocus();
      for (const controller of document.querySelectorAll<HTMLElement>('[aria-controls]')) {
        for (const controlledId of controller.getAttribute('aria-controls')!.split(/\s+/)) {
          expect(document.getElementById(controlledId), `${controller.id || controller.tagName} controls ${controlledId}`).not.toBeNull();
        }
      }
    };

    assertProviderLinkage('baidu', false);
    const initialPanelId = screen.getByRole('tabpanel', { name: /^Baidu, Credential configured/ }).id;
    await user.click(within(tabs).getByRole('tab', { name: 'Google, Credential missing' }));
    assertProviderLinkage('google', true);
    expect(document.getElementById(initialPanelId)).not.toBeInTheDocument();
  });

  it('focuses the first missing active-provider field after translation save-and-switch validation fails', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const appId = screen.getByRole('textbox', { name: /Baidu app ID/i });
    await user.clear(appId);
    await viewTranslationProvider(user, 'Google', 'missing');
    const target = await categoryButton('Network');
    await user.click(target);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /save and switch/i }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Translation' })).toBeInTheDocument();
    expect(screen.getByRole('tabpanel', { name: /^Baidu, Credential configured/ })).toBeInTheDocument();
    const invalidAppId = screen.getByRole('textbox', { name: /Baidu app ID/i });
    expect(invalidAppId).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(invalidAppId).toHaveFocus());
    expect(target).not.toHaveFocus();
    expect(saveTranslationSettings).not.toHaveBeenCalled();
  });

  it('views provider details without changing the active translation provider', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const tabs = screen.getByRole('tablist', { name: 'Translation APIs' });
    const baiduTab = within(tabs).getByRole('tab', { name: /^Baidu, Credential configured/ });
    const googleTab = within(tabs).getByRole('tab', { name: 'Google, Credential missing' });
    await user.click(googleTab);

    expect(screen.getByRole('tabpanel', { name: 'Google, Credential missing' })).toBeInTheDocument();
    expect(googleTab).toHaveAttribute('aria-selected', 'true');
    expect(baiduTab).toHaveAttribute('aria-selected', 'false');
    expect(baiduTab).toHaveAccessibleName(/Current configuration/i);
    expect(screen.getByRole('button', { name: /use this configuration/i })).toBeEnabled();
  });

  it('keeps the active provider independent after another provider is viewed', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    const tabs = screen.getByRole('tablist', { name: 'Translation APIs' });
    const googleTab = within(tabs).getByRole('tab', { name: 'Google, Credential missing' });
    await user.click(googleTab);
    await user.click(screen.getByRole('button', { name: /use this configuration/i }));
    const microsoftTab = within(tabs).getByRole('tab', { name: 'Microsoft, Credential missing' });
    await user.click(microsoftTab);

    expect(googleTab).toHaveAccessibleName(/Current configuration/i);
    expect(googleTab).toHaveAttribute('aria-selected', 'false');
    expect(microsoftTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Microsoft, Credential missing' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /use this configuration/i })).toBeEnabled();
  });

  it('preserves a configured credential when its replacement field stays blank', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveTranslationSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await viewTranslationProvider(user, 'Baidu', 'configured');
    const appId = screen.getByRole('textbox', { name: /Baidu app ID/i });
    await user.type(appId, '-updated');
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    const baidu = saveTranslationSettings.mock.calls[0][0].translationProviders.find(
      (provider) => provider.providerId === 'baidu',
    );
    expect(baidu).toMatchObject({ credential: null, clearCredential: false });
  });

  it('clears a configured credential only after explicit translation intent', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, activeTranslationProvider: 'libretranslate' });
    saveTranslationSettings.mockResolvedValue({
      ...loadedSettings,
      activeTranslationProvider: 'libretranslate',
      translationProviders: loadedSettings.translationProviders.map((provider) =>
        provider.providerId === 'baidu' ? { ...provider, credentialStatus: 'missing' as const } : provider),
    });
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await viewTranslationProvider(user, 'Baidu', 'configured');
    await user.click(screen.getByRole('checkbox', { name: /clear saved baidu credential/i }));
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    const request = saveTranslationSettings.mock.calls[0][0];
    const baidu = request.translationProviders.find((provider) => provider.providerId === 'baidu');
    expect(baidu).toMatchObject({ credential: null, clearCredential: true });
  });

  it('keeps a newer credential replacement dirty after the pending clear save returns canonical missing', async () => {
    const initial = { ...loadedSettings, activeTranslationProvider: 'libretranslate' as const };
    const pending = deferred<Settings>();
    getSettings.mockResolvedValue(initial);
    saveTranslationSettings.mockReturnValue(pending.promise);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await viewTranslationProvider(user, 'Baidu', 'configured');
    const clear = screen.getByRole('checkbox', { name: /clear saved baidu credential/i });
    await user.click(clear);
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));
    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());

    const credential = screen.getByLabelText(/^Baidu secret$/i);
    await user.type(credential, 'newer-secret');
    expect(clear).not.toBeChecked();
    pending.resolve({
      ...initial,
      translationProviders: initial.translationProviders.map((provider) =>
        provider.providerId === 'baidu' ? { ...provider, credentialStatus: 'missing' as const } : provider),
    });
    await waitFor(() => expect(screen.queryByText('Saving settings')).not.toBeInTheDocument());

    await user.click(await categoryButton('Network'));
    expect(screen.getByRole('dialog', { name: /save translation settings/i })).toBeInTheDocument();
  });

  it.each([
    { name: 'typing a replacement after clear', first: 'clear' as const },
    { name: 'clearing after typing a replacement', first: 'replacement' as const },
  ])('keeps credential replacement and clear mutually exclusive: $name', async ({ first }) => {
    getSettings.mockResolvedValue({ ...loadedSettings, activeTranslationProvider: 'libretranslate' });
    saveTranslationSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await viewTranslationProvider(user, 'Baidu', 'configured');
    const credential = screen.getByLabelText(/^Baidu secret$/i);
    const clear = screen.getByRole('checkbox', { name: /clear saved baidu credential/i });
    if (first === 'clear') {
      await user.click(clear);
      await user.type(credential, 'replacement-secret');
      expect(clear).not.toBeChecked();
    } else {
      await user.type(credential, 'replacement-secret');
      await user.click(clear);
      expect(credential).toHaveValue('');
    }

    await user.click(screen.getByRole('button', { name: /save translation settings/i }));
    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    const baidu = saveTranslationSettings.mock.calls[0][0].translationProviders.find((provider) => provider.providerId === 'baidu');
    expect(baidu?.credential !== null && baidu?.clearCredential).toBe(false);
  });

  it('saves only the translation payload without invalidating release caches', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const canonical = { ...loadedSettings, activeTranslationProvider: 'microsoft' as const };
    saveTranslationSettings.mockResolvedValue(canonical);
    const { client } = renderSettings();
    client.setQueryData(['releases', 'project-a'], ['stale']);
    client.setQueryData(['projects'], ['untouched']);
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await viewTranslationProvider(user, 'Microsoft', 'missing');
    await user.type(screen.getByLabelText(/Microsoft subscription key/i), ' new-ms-key ');
    await user.click(screen.getByRole('button', { name: /use this configuration/i }));
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
    const request = saveTranslationSettings.mock.calls[0][0];
    expect(request).toEqual({
      translationMode: 'provider',
      activeAiProfileId: 'profile-1',
      aiProfiles: [
        {
          id: 'profile-1',
          name: 'DeepSeek',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-v3',
          apiKey: null,
          clearApiKey: false,
          headers: [{ id: 'header-1', name: 'X-Workspace', value: null, clearValue: false }],
        },
        {
          id: 'profile-2',
          name: 'Company proxy',
          baseUrl: 'https://ai.company.test/v1',
          model: 'gpt-4o-mini',
          apiKey: null,
          clearApiKey: false,
          headers: [],
        },
      ],
      activeTranslationProvider: 'microsoft',
      translationProviders: [
        { providerId: 'libretranslate', endpoint: 'https://libretranslate.com', appId: null, projectId: null, region: null, credential: null, clearCredential: false },
        { providerId: 'baidu', endpoint: null, appId: 'baidu-app', projectId: null, region: null, credential: null, clearCredential: false },
        { providerId: 'google', endpoint: null, appId: null, projectId: 'google-project', region: null, credential: null, clearCredential: false },
        { providerId: 'microsoft', endpoint: null, appId: null, projectId: null, region: 'eastasia', credential: 'new-ms-key', clearCredential: false },
      ],
    });
    expect(saveNetworkSettings).not.toHaveBeenCalled();
    expect(saveMirrorSettings).not.toHaveBeenCalled();
    expect(client.getQueryData(['settings'])).toEqual(canonical);
    expect(client.getQueryState(['releases', 'project-a'])?.isInvalidated).toBe(false);
    expect(client.getQueryState(['projects'])?.isInvalidated).toBe(false);
  });

  it.each([
    {
      name: 'LibreTranslate endpoint',
      providerId: 'libretranslate' as const,
      providerName: 'LibreTranslate' as const,
      credentialStatus: 'missing' as const,
      fieldName: /LibreTranslate endpoint/i,
      prepare: (settings: Settings) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'libretranslate' ? { ...provider, endpoint: null } : provider),
      }),
    },
    {
      name: 'Baidu app ID',
      providerId: 'baidu' as const,
      providerName: 'Baidu' as const,
      credentialStatus: 'missing' as const,
      fieldName: /Baidu app ID/i,
      prepare: (settings: Settings) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'baidu' ? { ...provider, appId: null, credentialStatus: 'missing' as const } : provider),
      }),
    },
    {
      name: 'Baidu secret',
      providerId: 'baidu' as const,
      providerName: 'Baidu' as const,
      credentialStatus: 'missing' as const,
      fieldName: /Baidu secret/i,
      prepare: (settings: Settings) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'baidu' ? { ...provider, credentialStatus: 'missing' as const } : provider),
      }),
    },
    {
      name: 'Google project ID',
      providerId: 'google' as const,
      providerName: 'Google' as const,
      credentialStatus: 'configured' as const,
      fieldName: /Google project ID/i,
      prepare: (settings: Settings) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'google' ? { ...provider, projectId: null, credentialStatus: 'configured' as const } : provider),
      }),
    },
    {
      name: 'Google API key',
      providerId: 'google' as const,
      providerName: 'Google' as const,
      credentialStatus: 'missing' as const,
      fieldName: /Google API key/i,
      prepare: (settings: Settings) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'google' ? { ...provider, credentialStatus: 'missing' as const } : provider),
      }),
    },
    {
      name: 'Microsoft subscription key',
      providerId: 'microsoft' as const,
      providerName: 'Microsoft' as const,
      credentialStatus: 'missing' as const,
      fieldName: /Microsoft subscription key/i,
      prepare: (settings: Settings) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'microsoft' ? { ...provider, credentialStatus: 'missing' as const } : provider),
      }),
    },
  ])('associates missing provider $name configuration with the exact field, focuses it, and blocks saving', async ({
    name,
    providerId,
    providerName,
    credentialStatus,
    fieldName,
    prepare,
  }) => {
    getSettings.mockResolvedValue(prepare(loadedSettings));
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await viewTranslationProvider(user, providerName, credentialStatus);
    if (providerId !== loadedSettings.activeTranslationProvider) {
      await user.click(screen.getByRole('button', { name: /use this configuration/i }));
    }
    if (providerId === 'baidu') {
      if (name === 'Baidu app ID') {
        await user.type(screen.getByLabelText(/^Baidu secret$/i), 'draft-secret');
      } else {
        await user.type(screen.getByRole('textbox', { name: /Baidu app ID/i }), '-edited');
      }
    }
    await user.click(screen.getByRole('button', { name: /save translation settings/i }));

    const field = screen.getByLabelText(fieldName);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(field).toHaveFocus());
    expect(document.getElementById(field.getAttribute('aria-describedby')!)).toHaveTextContent(/required/i);
    expect(saveTranslationSettings).not.toHaveBeenCalled();
  });
  it('clears stale network validation after discarding an invalid draft during a category switch', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Network');
    const proxy = screen.getByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'ftp://proxy.example:21');
    await user.click(await categoryButton('Translation'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /save and switch/i }));

    expect(screen.getByRole('heading', { name: 'Network' })).toBeInTheDocument();
    expect(proxy).toHaveValue('ftp://proxy.example:21');
    expect(proxy).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/proxy.*http.*https/i)).toBeInTheDocument();

    await user.click(await categoryButton('Translation'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /discard changes/i }));
    expect(await screen.findByRole('heading', { name: 'Translation' })).toBeInTheDocument();

    await openCategory(user, 'Network');
    const restoredProxy = screen.getByRole('textbox', { name: /proxy url/i });
    expect(restoredProxy).toHaveValue(loadedSettings.proxyUrl);
    expect(saveNetworkSettings).not.toHaveBeenCalled();
    expect.soft(restoredProxy).not.toHaveAttribute('aria-invalid');
    expect.soft(screen.queryByText(/proxy.*http.*https/i)).not.toBeInTheDocument();
  });

  it('clears stale translation validation after discarding an invalid draft during a category switch', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await openCategory(user, 'Translation');
    await viewTranslationProvider(user, 'Baidu', 'configured');
    const appId = screen.getByLabelText(/Baidu app ID/i);
    await user.clear(appId);
    await user.click(await categoryButton('Network'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /save and switch/i }));

    expect(screen.getByRole('heading', { name: 'Translation' })).toBeInTheDocument();
    expect(appId).toHaveValue('');
    expect(appId).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('This field is required.')).toBeInTheDocument();

    await user.click(await categoryButton('Network'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /discard changes/i }));
    expect(await screen.findByRole('heading', { name: 'Network' })).toBeInTheDocument();

    await openCategory(user, 'Translation');
    await viewTranslationProvider(user, 'Baidu', 'configured');
    const restoredAppId = screen.getByLabelText(/Baidu app ID/i);
    expect(restoredAppId).toHaveValue('baidu-app');
    expect(saveTranslationSettings).not.toHaveBeenCalled();
    expect.soft(restoredAppId).not.toHaveAttribute('aria-invalid');
    expect.soft(screen.queryByText('This field is required.')).not.toBeInTheDocument();
  });

});
