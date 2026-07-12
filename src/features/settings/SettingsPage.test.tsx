// @ts-expect-error -- Vitest runs in Node, while the production TypeScript project intentionally omits Node declarations.
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import * as commands from '../../lib/commands';
import { SettingsPage } from './SettingsPage';

vi.mock('../../lib/commands', () => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
}));

type SettingsDto = {
  proxyUrl: string | null;
  mirrors: Array<{ id: string; name: string; urlTemplate: string; enabled: boolean; sortOrder: number }>;
  activeTranslationProvider: 'libretranslate' | 'baidu' | 'google' | 'microsoft';
  translationProviders: Array<{
    providerId: 'libretranslate' | 'baidu' | 'google' | 'microsoft';
    endpoint: string | null;
    appId: string | null;
    projectId: string | null;
    region: string | null;
    credentialStatus: 'missing' | 'configured' | 'unavailable';
  }>;
};

const loadedSettings: SettingsDto = {
  proxyUrl: 'http://proxy.example:8080',
  mirrors: [
    { id: 'mirror-1', name: 'Primary', urlTemplate: 'https://mirror.example/{url}', enabled: true, sortOrder: 0 },
    { id: 'mirror-2', name: 'Backup', urlTemplate: 'https://backup.example/{url}', enabled: false, sortOrder: 1 },
  ],
  activeTranslationProvider: 'baidu',
  translationProviders: [
    { providerId: 'libretranslate', endpoint: 'https://libretranslate.com', appId: null, projectId: null, region: null, credentialStatus: 'missing' },
    { providerId: 'baidu', endpoint: null, appId: 'baidu-app', projectId: null, region: null, credentialStatus: 'configured' },
    { providerId: 'google', endpoint: null, appId: null, projectId: 'google-project', region: null, credentialStatus: 'missing' },
    { providerId: 'microsoft', endpoint: null, appId: null, projectId: null, region: 'eastasia', credentialStatus: 'missing' },
  ],
};

const getSettings = vi.mocked(commands.getSettings);
const saveSettings = vi.mocked(commands.saveSettings);

const stylesCss = readFileSync('src/styles.css', 'utf8') as string;

function declarationFor(selector: string, property: string) {
  const ruleStart = stylesCss.indexOf(`\n${selector} {`);
  const declarationStart = stylesCss.indexOf('{', ruleStart) + 1;
  const declarationEnd = stylesCss.indexOf('}', declarationStart);
  if (ruleStart < 0 || declarationStart === 0 || declarationEnd < 0) return '';

  const declaration = stylesCss.slice(declarationStart, declarationEnd)
    .split(';')
    .map((part: string) => part.trim())
    .find((part: string) => part.startsWith(`${property}:`));
  return declaration?.slice(property.length + 1).trim() ?? '';
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function renderSettings(client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })) {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}><I18nProvider>{children}</I18nProvider></QueryClientProvider>
  );
  return { client, ...render(<SettingsPage />, { wrapper: Wrapper }) };
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  getSettings.mockReset();
  saveSettings.mockReset();
});

describe('SettingsPage', () => {
  it('offers all locale modes and applies each selected language behavior', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();

    const system = screen.getByRole('radio', { name: 'System default' });
    const chinese = screen.getByRole('radio', { name: '中文' });
    const english = screen.getByRole('radio', { name: 'English' });

    await userEvent.click(chinese);
    expect(screen.getByRole('heading', { level: 1, name: '设置' })).toBeInTheDocument();
    expect(localStorage.getItem('octopus.locale')).toBe('zh-CN');

    await userEvent.click(screen.getByRole('radio', { name: '系统默认' }));
    expect(localStorage.getItem('octopus.locale')).toBeNull();

    await userEvent.click(screen.getByRole('radio', { name: 'English' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(system).not.toBeChecked();
    expect(english).toBeChecked();
  });

  it('shows a loading state before populating every persisted settings section', async () => {
    const pending = deferred<SettingsDto>();
    getSettings.mockReturnValue(pending.promise);
    renderSettings();

    expect(screen.getByRole('status', { name: /loading settings/i })).toBeInTheDocument();

    pending.resolve(loadedSettings);

    expect(await screen.findByRole('textbox', { name: /proxy url/i })).toHaveValue('http://proxy.example:8080');
    expect(screen.getByRole('textbox', { name: /mirror 1 name/i })).toHaveValue('Primary');
    expect(screen.getByRole('textbox', { name: /mirror 2 url template/i })).toHaveValue('https://backup.example/{url}');
    expect(screen.getByRole('radio', { name: /baidu/i })).toBeChecked();
    expect(screen.getByText(/credential configured/i)).toBeInTheDocument();
  });

  it('keeps a failed settings load adjacent to a 44px Retry action that recovers the form', async () => {
    getSettings
      .mockRejectedValueOnce({ code: 'settings_load_failed', message: 'Database unavailable' })
      .mockResolvedValueOnce(loadedSettings);
    renderSettings();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Database unavailable');
    expect(alert).not.toHaveTextContent(/object object/i);
    const retry = within(alert).getByRole('button', { name: 'Retry' });
    expect.soft(retry).toHaveClass('settings-retry');
    expect.soft(declarationFor('.settings-retry', 'min-height')).toBe('44px');

    await userEvent.setup().click(retry);

    expect(await screen.findByRole('textbox', { name: /proxy url/i })).toHaveValue('http://proxy.example:8080');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(getSettings).toHaveBeenCalledTimes(2);
  });

  it('adds a first mirror to an empty list and submits its values', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, mirrors: [] });
    saveSettings.mockImplementation(async (request) => ({
      ...loadedSettings,
      mirrors: request.mirrors.map((mirror, index) => ({
        id: mirror.id ?? `new-${index}`,
        name: mirror.name,
        urlTemplate: mirror.urlTemplate,
        enabled: mirror.enabled,
        sortOrder: index,
      })),
    }));
    renderSettings();
    const user = userEvent.setup();

    await screen.findByRole('textbox', { name: /proxy url/i });
    await user.click(screen.getByRole('button', { name: /add mirror/i }));
    await user.type(screen.getByRole('textbox', { name: /mirror 1 name/i }), 'New mirror');
    await user.click(screen.getByRole('textbox', { name: /mirror 1 url template/i }));
    await user.paste('https://new.example/{url}');
    await user.click(screen.getByRole('button', { name: /save settings/i }));

    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    expect(saveSettings.mock.calls[0][0].mirrors).toEqual([
      { id: null, name: 'New mirror', urlTemplate: 'https://new.example/{url}', enabled: true },
    ]);
  });

  it('uses approved 44px BEM targets for adding and managing mirrors', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();

    const addMirror = await screen.findByRole('button', { name: /add mirror/i });
    const mirror = within(screen.getByRole('group', { name: 'Primary' }));
    const actions = [
      mirror.getByRole('button', { name: /move mirror 1 up/i }),
      mirror.getByRole('button', { name: /move mirror 1 down/i }),
      mirror.getByRole('button', { name: /remove mirror 1/i }),
    ];

    expect.soft(addMirror).toHaveClass('settings-add-mirror');
    actions.forEach((action) => expect.soft(action).toHaveClass('settings-card__action'));
    expect.soft(declarationFor('.settings-add-mirror', 'min-height')).toBe('44px');
    expect.soft(declarationFor('.settings-card__action', 'min-height')).toBe('44px');
  });

  it('removes and reorders existing mirrors before saving', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await screen.findByRole('textbox', { name: /mirror 1 name/i });
    await user.click(screen.getByRole('button', { name: /move mirror 2 up/i }));

    const firstMirror = within(screen.getByRole('group', { name: 'Backup' }));
    const secondMirror = within(screen.getByRole('group', { name: 'Primary' }));
    expect(firstMirror.getByRole('textbox', { name: /mirror 1 name/i })).toHaveValue('Backup');
    expect(firstMirror.getByRole('button', { name: /move mirror 1 up/i })).toBeDisabled();
    expect(firstMirror.getByRole('button', { name: /move mirror 1 down/i })).toBeEnabled();
    expect(secondMirror.getByRole('textbox', { name: /mirror 2 name/i })).toHaveValue('Primary');
    expect(secondMirror.getByRole('button', { name: /move mirror 2 up/i })).toBeEnabled();
    expect(secondMirror.getByRole('button', { name: /move mirror 2 down/i })).toBeDisabled();
    expect(secondMirror.getByRole('button', { name: /remove mirror 2/i })).toBeInTheDocument();

    await user.click(firstMirror.getByRole('button', { name: /remove mirror 1/i }));

    expect(secondMirror.getByRole('textbox', { name: /mirror 1 name/i })).toHaveValue('Primary');
    expect(secondMirror.getByRole('button', { name: /move mirror 1 up/i })).toBeDisabled();
    expect(secondMirror.getByRole('button', { name: /move mirror 1 down/i })).toBeDisabled();
    expect(secondMirror.getByRole('button', { name: /remove mirror 1/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /save settings/i }));

    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    expect(saveSettings.mock.calls[0][0].mirrors.map((mirror) => mirror.id)).toEqual(['mirror-1']);
  });

  it('explains that mirrors always connect directly even when a proxy is configured', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();

    await screen.findByRole('textbox', { name: /proxy url/i });
    expect(screen.getByText(/mirrors? always (?:connect|download) directly/i)).toBeInTheDocument();
  });

  it('reports invalid proxy schemes at the field and prevents submission', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    const proxy = await screen.findByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'ftp://proxy.example:21');
    await user.click(screen.getByRole('button', { name: /save settings/i }));

    expect(proxy).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/proxy.*http.*https/i)).toBeInTheDocument();
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it('saves edited settings, announces success accessibly, and refreshes cached fields from the canonical response', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const canonical = { ...loadedSettings, proxyUrl: 'http://canonical.example:3128' };
    saveSettings.mockResolvedValue(canonical);
    const { client, unmount } = renderSettings();
    client.setQueryData(['releases', 'project-a'], ['stale-a']);
    client.setQueryData(['releases', 'project-b', { page: 2 }], ['stale-b']);
    client.setQueryData(['projects'], ['unchanged']);
    const user = userEvent.setup();

    const proxy = await screen.findByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, ' http://edited.example:3128 ');
    await user.click(screen.getByRole('button', { name: /save settings/i }));

    expect(await screen.findByRole('status')).toHaveTextContent(/settings saved/i);
    expect(proxy).toHaveValue('http://canonical.example:3128');
    expect(client.getQueryData(['settings'])).toEqual(canonical);
    expect(client.getQueryState(['releases', 'project-a'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['releases', 'project-b', { page: 2 }])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['projects'])?.isInvalidated).toBe(false);

    unmount();
    renderSettings(client);
    expect(await screen.findByRole('textbox', { name: /proxy url/i })).toHaveValue('http://canonical.example:3128');
  });

  it('clears the saved success status after any subsequent edit', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    const proxy = await screen.findByRole('textbox', { name: /proxy url/i });
    await user.click(screen.getByRole('button', { name: /save settings/i }));
    expect(await screen.findByRole('status')).toHaveTextContent(/settings saved/i);

    await user.type(proxy, '/edited');
    expect(screen.queryByText(/settings saved/i)).not.toBeInTheDocument();
  });

  it('does not overwrite edits typed while a save is pending with its canonical response', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    const pending = deferred<SettingsDto>();
    saveSettings.mockReturnValue(pending.promise);
    renderSettings();
    const user = userEvent.setup();

    const proxy = await screen.findByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'http://submitted.example:8080');
    const save = screen.getByRole('button', { name: /save settings/i });
    await user.click(save);
    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    expect(save).toBeDisabled();

    await user.clear(proxy);
    await user.type(proxy, 'http://typed-while-saving.example:9090');
    pending.resolve({ ...loadedSettings, proxyUrl: 'http://canonical-submitted.example:8080' });

    await waitFor(() => expect(screen.queryByText(/saving settings/i)).not.toBeInTheDocument());
    expect(save).toBeEnabled();
    expect(screen.queryByText(/settings saved/i)).not.toBeInTheDocument();
    expect(proxy).toHaveValue('http://typed-while-saving.example:9090');
  });

  it('uses a dedicated localized save error and succeeds when the unchanged draft is retried', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveSettings
      .mockRejectedValueOnce(new Error('database constraint details'))
      .mockResolvedValueOnce(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    const proxy = await screen.findByRole('textbox', { name: /proxy url/i });
    await user.clear(proxy);
    await user.type(proxy, 'https://still-unsaved.example');
    const save = screen.getByRole('button', { name: /save settings/i });
    await user.click(save);

    expect.soft(await screen.findByRole('alert')).toHaveTextContent('Could not save settings. Try again.');
    expect.soft(screen.getByRole('alert')).not.toHaveTextContent('database constraint details');
    expect(proxy).toHaveValue('https://still-unsaved.example');

    await user.click(save);

    expect(await screen.findByRole('status')).toHaveTextContent(/settings saved/i);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(saveSettings).toHaveBeenCalledTimes(2);
  });

  it('displays the message from a structured Tauri command rejection', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveSettings.mockRejectedValue({ code: 'invalid_mirror', message: 'Mirror URL must use HTTPS' });
    renderSettings();

    await screen.findByRole('textbox', { name: /proxy url/i });
    await userEvent.click(screen.getByRole('button', { name: /save settings/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Mirror URL must use HTTPS');
    expect(screen.getByRole('alert')).not.toHaveTextContent(/object object/i);
  });

  it('preserves a configured credential when its secret field is left blank', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveSettings.mockResolvedValue(loadedSettings);
    renderSettings();

    await screen.findByText(/credential configured/i);
    await userEvent.click(screen.getByRole('button', { name: /save settings/i }));

    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    const request = saveSettings.mock.calls[0][0];
    const baidu = request.translationProviders.find((provider) => provider.providerId === 'baidu');
    expect(baidu).toMatchObject({ credential: null, clearCredential: false });
  });

  it('deletes a configured credential only after an explicit clear action', async () => {
    getSettings.mockResolvedValue({ ...loadedSettings, activeTranslationProvider: 'libretranslate' });
    saveSettings.mockResolvedValue({
      ...loadedSettings,
      activeTranslationProvider: 'libretranslate',
      translationProviders: loadedSettings.translationProviders.map((provider) =>
        provider.providerId === 'baidu' ? { ...provider, credentialStatus: 'missing' as const } : provider),
    });
    renderSettings();
    const user = userEvent.setup();

    await screen.findByText(/credential configured/i);
    await user.click(screen.getByRole('checkbox', { name: /clear saved baidu credential/i }));
    await user.click(screen.getByRole('button', { name: /save settings/i }));

    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    const request = saveSettings.mock.calls[0][0];
    const baidu = request.translationProviders.find((provider) => provider.providerId === 'baidu');
    expect(baidu).toMatchObject({ credential: null, clearCredential: true });
  });

  it('blocks clearing the active credential-required provider before save and associates the error with its secret field', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await screen.findByText(/credential configured/i);
    const secret = screen.getByLabelText(/^baidu secret$/i);
    await user.click(screen.getByRole('checkbox', { name: /clear saved baidu credential/i }));
    await user.click(screen.getByRole('button', { name: /save settings/i }));

    expect(secret).toHaveAttribute('aria-invalid', 'true');
    const describedBy = secret.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent(/required/i);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'typing a replacement after clear', first: 'clear' as const },
    { name: 'clearing after typing a replacement', first: 'replacement' as const },
  ])('keeps credential replacement and clear mutually exclusive: $name', async ({ first }) => {
    getSettings.mockResolvedValue({ ...loadedSettings, activeTranslationProvider: 'libretranslate' });
    saveSettings.mockResolvedValue(loadedSettings);
    renderSettings();
    const user = userEvent.setup();

    await screen.findByText(/credential configured/i);
    const credential = screen.getByLabelText(/^baidu secret$/i);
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

    await user.click(screen.getByRole('button', { name: /save settings/i }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    const baidu = saveSettings.mock.calls[0][0].translationProviders.find((provider) => provider.providerId === 'baidu');
    expect(baidu?.credential !== null && baidu?.clearCredential).toBe(false);
  });

  it('renders exactly the four supported providers with only their applicable fields and active selection', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    renderSettings();

    const activeProvider = await screen.findByRole('group', { name: /active translation provider/i });
    const providers = within(activeProvider).getAllByRole('radio');
    expect(providers.map((provider) => provider.getAttribute('value'))).toEqual([
      'libretranslate',
      'baidu',
      'google',
      'microsoft',
    ]);
    expect(within(activeProvider).getByRole('radio', { name: 'Baidu' })).toBeChecked();

    expect(screen.getByRole('textbox', { name: /LibreTranslate endpoint/i })).toHaveValue('https://libretranslate.com');
    expect(screen.getByLabelText(/LibreTranslate API key/i)).toHaveAttribute('type', 'password');
    expect(screen.getByRole('textbox', { name: /Baidu App ID/i })).toHaveValue('baidu-app');
    expect(screen.getByLabelText(/^Baidu secret$/i)).toHaveAttribute('type', 'password');
    expect(screen.getByRole('textbox', { name: /Google Project ID/i })).toHaveValue('google-project');
    expect(screen.getByLabelText(/Google API key/i)).toHaveAttribute('type', 'password');
    expect(screen.getByRole('textbox', { name: /Microsoft Region/i })).toHaveValue('eastasia');
    expect(screen.getByLabelText(/Microsoft subscription key/i)).toHaveAttribute('type', 'password');

    expect(screen.queryByRole('textbox', { name: /Baidu endpoint/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Google endpoint/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Microsoft endpoint/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /LibreTranslate App ID|LibreTranslate Project ID|LibreTranslate Region/i })).not.toBeInTheDocument();
  });

  it('submits a newly selected configured provider as active', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    saveSettings.mockResolvedValue({ ...loadedSettings, activeTranslationProvider: 'microsoft' });
    renderSettings();
    const user = userEvent.setup();

    await screen.findByRole('group', { name: /active translation provider/i });
    await user.click(screen.getByRole('radio', { name: 'Microsoft' }));
    await user.type(screen.getByLabelText(/Microsoft subscription key/i), 'new-ms-key');
    await user.click(screen.getByRole('button', { name: /save settings/i }));

    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    expect(saveSettings.mock.calls[0][0].activeTranslationProvider).toBe('microsoft');
  });

  it.each([
    {
      name: 'LibreTranslate endpoint',
      providerId: 'libretranslate' as const,
      fieldName: /LibreTranslate endpoint/i,
      prepare: (settings: SettingsDto) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'libretranslate' ? { ...provider, endpoint: null } : provider),
      }),
    },
    {
      name: 'Baidu App ID',
      providerId: 'baidu' as const,
      fieldName: /Baidu App ID/i,
      prepare: (settings: SettingsDto) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'baidu'
            ? { ...provider, appId: null, credentialStatus: 'missing' as const }
            : provider),
      }),
    },
    {
      name: 'Baidu secret',
      providerId: 'baidu' as const,
      fieldName: /Baidu secret/i,
      prepare: (settings: SettingsDto) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'baidu'
            ? { ...provider, appId: 'baidu-app', credentialStatus: 'missing' as const }
            : provider),
      }),
    },
    {
      name: 'Google Project ID',
      providerId: 'google' as const,
      fieldName: /Google Project ID/i,
      prepare: (settings: SettingsDto) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'google'
            ? { ...provider, projectId: null, credentialStatus: 'configured' as const }
            : provider),
      }),
    },
    {
      name: 'Google API key',
      providerId: 'google' as const,
      fieldName: /Google API key/i,
      prepare: (settings: SettingsDto) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'google'
            ? { ...provider, projectId: 'google-project', credentialStatus: 'missing' as const }
            : provider),
      }),
    },
    {
      name: 'Microsoft subscription key',
      providerId: 'microsoft' as const,
      fieldName: /Microsoft subscription key/i,
      prepare: (settings: SettingsDto) => ({
        ...settings,
        translationProviders: settings.translationProviders.map((provider) =>
          provider.providerId === 'microsoft'
            ? { ...provider, credentialStatus: 'missing' as const }
            : provider),
      }),
    },
  ])('marks missing required configuration at the field when activating $name', async ({ providerId, fieldName, prepare }) => {
    getSettings.mockResolvedValue(prepare(loadedSettings));
    renderSettings();
    const user = userEvent.setup();

    await screen.findByRole('group', { name: /active translation provider/i });
    await user.click(screen.getByRole('radio', {
      name: providerId === 'libretranslate' ? 'LibreTranslate' : providerId[0].toUpperCase() + providerId.slice(1),
    }));
    await user.click(screen.getByRole('button', { name: /save settings/i }));

    const field = screen.getByLabelText(fieldName);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    const describedBy = field.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent(/required/i);
    expect(saveSettings).not.toHaveBeenCalled();
  });
});
