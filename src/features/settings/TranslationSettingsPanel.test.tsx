// @ts-expect-error -- Vitest runs in Node, while the production TypeScript project intentionally omits Node declarations.
import { readFileSync } from 'node:fs';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import type { AiTranslationTestResult, TranslationProviderId } from '../../models/settings';
import { TranslationSettingsPanel } from './TranslationSettingsPanel';
import type { TranslationSettingsDraft } from './settingsDraft';
import type { TranslationValidationIssue } from './translationValidation';
import {
  aiHeaderFieldId,
  aiProfileFieldId,
  focusFirstTranslationIssue,
  validateTranslationDraft,
  translationProviderFieldId,
} from './translationValidation';

const providers: TranslationSettingsDraft['providers'] = [
  { providerId: 'libretranslate', endpoint: 'https://libretranslate.com', appId: null, projectId: null, region: null, credentialStatus: 'missing', credential: '', clearCredential: false },
  { providerId: 'baidu', endpoint: null, appId: 'baidu-app', projectId: null, region: null, credentialStatus: 'configured', credential: '', clearCredential: false },
  { providerId: 'google', endpoint: null, appId: null, projectId: 'google-project', region: null, credentialStatus: 'configured', credential: '', clearCredential: false },
  { providerId: 'microsoft', endpoint: null, appId: null, projectId: null, region: 'eastasia', credentialStatus: 'configured', credential: '', clearCredential: false },
];

const profiles: TranslationSettingsDraft['aiProfiles'] = [
  {
    id: 'profile-a',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKeyStatus: 'configured',
    apiKey: '',
    clearApiKey: false,
    headers: [],
  },
  {
    id: 'profile-b',
    name: 'Company proxy',
    baseUrl: 'https://ai.company.test/v1',
    model: 'gpt-4o-mini',
    apiKeyStatus: 'missing',
    apiKey: '',
    clearApiKey: false,
    headers: [],
  },
];

const onChange = vi.fn<[TranslationSettingsDraft], void>();
const onViewedAiProfileChange = vi.fn<[string | null], void>();
const onViewedProviderChange = vi.fn<[TranslationProviderId], void>();
const onTestAiProfile = vi.fn<[string], Promise<AiTranslationTestResult>>();

interface PanelOptions {
  value?: Partial<TranslationSettingsDraft>;
  viewedAiProfileId?: string | null;
  viewedProviderId?: TranslationProviderId;
  dirty?: boolean;
  errors?: TranslationValidationIssue[];
}

function createDraft(overrides: Partial<TranslationSettingsDraft> = {}): TranslationSettingsDraft {
  return {
    mode: 'ai',
    activeAiProfileId: 'profile-a',
    aiProfiles: profiles,
    activeProviderId: 'baidu',
    providers,
    ...overrides,
  };
}

function PanelHarness({ options }: { options: PanelOptions }) {
  const [value, setValue] = useState(() => createDraft(options.value));
  const [viewedAiProfileId, setViewedAiProfileId] = useState<string | null>(options.viewedAiProfileId ?? value.aiProfiles[0]?.id ?? null);
  const [viewedProviderId, setViewedProviderId] = useState<TranslationProviderId>(options.viewedProviderId ?? value.activeProviderId);
  const [errors, setErrors] = useState<TranslationValidationIssue[]>(options.errors ?? []);

  return <TranslationSettingsPanel
    value={value}
    viewedAiProfileId={viewedAiProfileId}
    viewedProviderId={viewedProviderId}
    onChange={(next) => { onChange(next); setValue(next); }}
    onViewedAiProfileChange={(id) => { onViewedAiProfileChange(id); setViewedAiProfileId(id); }}
    onViewedProviderChange={(id) => { onViewedProviderChange(id); setViewedProviderId(id); }}
    onTestAiProfile={onTestAiProfile}
    errors={errors}
    onErrorsChange={setErrors}
    onSave={vi.fn()}
    dirty={options.dirty ?? false}
    saving={false}
    status="idle"
    errorMessage={null}
  />;
}

function renderPanel(options: PanelOptions = {}) {
  const Wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;
  return render(<PanelHarness options={options} />, { wrapper: Wrapper });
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

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('octopus.locale', 'en');
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  onChange.mockReset();
  onViewedAiProfileChange.mockReset();
  onViewedProviderChange.mockReset();
  onTestAiProfile.mockReset();
  onTestAiProfile.mockResolvedValue({ latencyMs: 84 });
});

describe('TranslationSettingsPanel', () => {
  it('keeps viewed and active AI profiles independent', async () => {
    const user = userEvent.setup();
    renderPanel({ viewedAiProfileId: 'profile-a' });

    await user.click(screen.getByRole('tab', { name: /Company proxy/ }));

    expect(screen.getByRole('tab', { name: /DeepSeek.*current/i })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('button', { name: /use this configuration/i })).toBeEnabled();
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ activeAiProfileId: 'profile-b' }));
  });

  it('keeps dirty feedback at category level when selecting AI profiles', async () => {
    const user = userEvent.setup();
    renderPanel({ viewedAiProfileId: 'profile-a', dirty: true });

    expect(screen.getByRole('tab', { name: /DeepSeek/i })).not.toHaveAccessibleName(/unsaved changes/i);
    expect(screen.getByRole('tab', { name: /Company proxy/i })).not.toHaveAccessibleName(/unsaved changes/i);
    expect(screen.getByRole('status')).toHaveTextContent(/translation has unsaved changes/i);

    await user.click(screen.getByRole('tab', { name: /Company proxy/i }));

    expect(screen.getByRole('tab', { name: /Company proxy/i })).not.toHaveAccessibleName(/unsaved changes/i);
    expect(screen.getByRole('tab', { name: /DeepSeek/i })).not.toHaveAccessibleName(/unsaved changes/i);
    expect(screen.getByRole('status')).toHaveTextContent(/translation has unsaved changes/i);
  });

  it('adds and removes custom header rows with stable accessible labels', async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('button', { name: /add header/i }));
    const name = screen.getByRole('textbox', { name: /header name 1/i });
    expect(name).toHaveFocus();
    await user.type(name, 'X-Workspace');
    const remove = screen.getByRole('button', { name: /remove header X-Workspace/i });
    expect(remove).toBeEnabled();

    await user.click(remove);
    expect(screen.queryByRole('textbox', { name: /header name 1/i })).not.toBeInTheDocument();
  });

  it('does not allow the active profile to be deleted', () => {
    renderPanel({ viewedAiProfileId: 'profile-a' });

    expect(screen.getByRole('button', { name: /delete configuration/i })).toBeDisabled();
    expect(screen.getByText(/choose another configuration or translation API/i)).toBeInTheDocument();
  });

  it('deletes the formerly active AI profile through provider-mode management and restores focus', async () => {
    const user = userEvent.setup();
    renderPanel({ viewedAiProfileId: 'profile-a' });

    await user.click(screen.getByRole('radio', { name: /translation api/i }));
    expect(screen.getByRole('radio', { name: /translation api/i })).toBeChecked();

    await user.click(screen.getByRole('button', { name: /manage AI configurations/i }));
    expect(screen.getByRole('radio', { name: /translation api/i })).toBeChecked();
    expect(screen.getByRole('button', { name: /back to translation API configurations/i })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /delete configuration/i }));
    const dialog = screen.getByRole('dialog', { name: /delete DeepSeek/i });
    await user.click(within(dialog).getByRole('button', { name: /^delete$/i }));

    await waitFor(() => expect(screen.getByRole('tab', { name: /Company proxy/i })).toHaveFocus());
    expect(screen.getByRole('radio', { name: /translation api/i })).toBeChecked();
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: 'provider',
      activeAiProfileId: null,
      aiProfiles: [expect.objectContaining({ id: 'profile-b' })],
    }));

    await user.click(screen.getByRole('button', { name: /back to translation API configurations/i }));
    expect(screen.getByRole('radio', { name: /translation api/i })).toBeChecked();
    expect(screen.getByRole('tablist', { name: /translation APIs/i })).toBeInTheDocument();
  });

  it('switches translation modes without clearing either configuration collection', async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('radio', { name: /translation api/i }));

    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: 'provider',
      aiProfiles: profiles,
      providers,
    }));
    expect(screen.getByRole('tablist', { name: /translation apis/i })).toBeInTheDocument();
  });

  it('shows an actionable empty state and focuses the first profile name after adding', async () => {
    const user = userEvent.setup();
    renderPanel({ value: { activeAiProfileId: null, aiProfiles: [] }, viewedAiProfileId: null });

    const addFirst = screen.getByRole('button', { name: /add first configuration/i });
    expect(screen.getByText(/connect an OpenAI-compatible model/i)).toBeInTheDocument();
    await user.click(addFirst);

    const profileName = screen.getByRole('textbox', { name: /configuration name/i });
    expect(profileName).toHaveFocus();
    const next = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0];
    expect(next?.aiProfiles).toHaveLength(1);
    expect(next?.aiProfiles[0].id).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('tests a filled first AI profile before it is made active', async () => {
    const user = userEvent.setup();
    renderPanel({ value: { activeAiProfileId: null, aiProfiles: [] }, viewedAiProfileId: null });

    await user.click(screen.getByRole('button', { name: /add first configuration/i }));
    await user.type(screen.getByRole('textbox', { name: /configuration name/i }), 'Local model');
    await user.type(screen.getByRole('textbox', { name: /model name/i }), 'llama-3.2');
    await user.type(screen.getByRole('textbox', { name: /base url/i }), 'http://localhost:11434/v1');
    await user.click(screen.getByRole('button', { name: /test connection/i }));

    const profileId = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0].aiProfiles[0].id;
    expect(onTestAiProfile).toHaveBeenCalledWith(profileId);
    expect(screen.queryByText(/current configuration is invalid/i)).not.toBeInTheDocument();
  });

  it('announces a missing active AI profile and routes focus to the available select or add action', () => {
    const selectIssue: TranslationValidationIssue = {
      kind: 'ai',
      profileId: 'profile-a',
      code: 'active_ai_profile_required',
      controlId: 'translation-ai-profile-a-use',
    };
    const selected = renderPanel({
      value: { activeAiProfileId: null },
      viewedAiProfileId: 'profile-a',
      errors: [selectIssue],
    });

    expect(screen.getByRole('alert')).toHaveTextContent(/add an AI configuration or choose one as the current/i);
    expect(focusFirstTranslationIssue([selectIssue])).toBe(true);
    expect(screen.getByRole('button', { name: /use this configuration/i })).toHaveFocus();
    selected.unmount();

    const addIssue = validateTranslationDraft(createDraft({ activeAiProfileId: null, aiProfiles: [] }))[0];
    renderPanel({
      value: { activeAiProfileId: null, aiProfiles: [] },
      viewedAiProfileId: null,
      errors: [addIssue],
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/add an AI configuration or choose one as the current/i);
    expect(focusFirstTranslationIssue([addIssue])).toBe(true);
    expect(screen.getByRole('button', { name: /add first configuration/i })).toHaveFocus();
  });

  it('reuses the master-detail editor for traditional providers without activating on view', async () => {
    const user = userEvent.setup();
    renderPanel({ value: { mode: 'provider' }, viewedProviderId: 'baidu' });

    await user.click(screen.getByRole('tab', { name: /Google/ }));

    expect(screen.getByRole('textbox', { name: /Google project ID/i })).toHaveValue('google-project');
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /use this configuration/i }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ activeProviderId: 'google' }));
  });

  it('supports arrow, Home, and End keys in configuration tablists', async () => {
    const user = userEvent.setup();
    renderPanel({ viewedAiProfileId: 'profile-a' });
    const deepSeek = screen.getByRole('tab', { name: /DeepSeek/ });
    deepSeek.focus();

    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: /Company proxy/ })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: /DeepSeek/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('tab', { name: /Company proxy/ })).toHaveFocus();
  });

  it('links only the selected AI tab to the mounted panel and moves the relationship with keyboard focus', async () => {
    const user = userEvent.setup();
    renderPanel({ viewedAiProfileId: 'profile-a' });
    const tabs = screen.getByRole('tablist', { name: /AI configurations/i });
    const deepSeek = within(tabs).getByRole('tab', { name: /DeepSeek/ });
    const companyProxy = within(tabs).getByRole('tab', { name: /Company proxy/ });
    const initialPanel = screen.getByRole('tabpanel', { name: /DeepSeek/ });
    const initialPanelId = initialPanel.id;

    expect(deepSeek).toHaveAttribute('aria-selected', 'true');
    expect(deepSeek).toHaveAttribute('aria-controls', initialPanel.id);
    expect(companyProxy).toHaveAttribute('aria-selected', 'false');
    expect(companyProxy).not.toHaveAttribute('aria-controls');
    expect(initialPanel).toHaveAttribute('aria-labelledby', deepSeek.id);
    for (const controller of document.querySelectorAll<HTMLElement>('[aria-controls]')) {
      for (const controlledId of controller.getAttribute('aria-controls')!.split(/\s+/)) {
        expect(document.getElementById(controlledId), `${controller.id || controller.tagName} controls ${controlledId}`).not.toBeNull();
      }
    }

    deepSeek.focus();
    await user.keyboard('{ArrowRight}');

    const nextPanel = screen.getByRole('tabpanel', { name: /Company proxy/ });
    expect(companyProxy).toHaveFocus();
    expect(companyProxy).toHaveAttribute('aria-selected', 'true');
    expect(companyProxy).toHaveAttribute('aria-controls', nextPanel.id);
    expect(deepSeek).toHaveAttribute('aria-selected', 'false');
    expect(deepSeek).not.toHaveAttribute('aria-controls');
    expect(nextPanel).toHaveAttribute('aria-labelledby', companyProxy.id);
    expect(document.getElementById(initialPanelId)).not.toBeInTheDocument();
    for (const controller of document.querySelectorAll<HTMLElement>('[aria-controls]')) {
      for (const controlledId of controller.getAttribute('aria-controls')!.split(/\s+/)) {
        expect(document.getElementById(controlledId), `${controller.id || controller.tagName} controls ${controlledId}`).not.toBeNull();
      }
    }
  });

  it('announces test connection loading and success without moving focus', async () => {
    const user = userEvent.setup();
    const request = deferred<AiTranslationTestResult>();
    onTestAiProfile.mockReturnValue(request.promise);
    renderPanel();
    const test = screen.getByRole('button', { name: /test connection/i });

    await user.click(test);
    expect(test).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(/testing connection/i);
    expect(test).toHaveFocus();

    request.resolve({ latencyMs: 87 });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/connection successful.*87 ms/i));
    expect(test).toHaveFocus();
  });

  it('keeps one connection request in flight and discards its stale result after an edit', async () => {
    const user = userEvent.setup();
    const request = deferred<AiTranslationTestResult>();
    onTestAiProfile.mockReturnValue(request.promise);
    renderPanel();
    const test = screen.getByRole('button', { name: /test connection/i });

    await user.click(test);
    await user.type(screen.getByRole('textbox', { name: /model name/i }), '-edited');

    expect(test).toBeDisabled();
    await user.click(test);
    expect(onTestAiProfile).toHaveBeenCalledTimes(1);

    request.resolve({ latencyMs: 19 });
    await waitFor(() => expect(test).toBeEnabled());
    expect(screen.queryByText(/connection successful/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps connection errors visible and offers a retry', async () => {
    const user = userEvent.setup();
    onTestAiProfile.mockRejectedValue({ code: 'authentication', message: 'HTTP 401' });
    renderPanel();

    await user.click(screen.getByRole('button', { name: /test connection/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/authentication failed/i);
    expect(screen.getByRole('button', { name: /retry connection test/i })).toBeEnabled();
  });

  it.each([
    ['network', /could not reach the service.*try again/i],
    ['http', /unexpected HTTP status.*try again/i],
  ])('renders the %s connection-test error distinctly', async (code, message) => {
    const user = userEvent.setup();
    onTestAiProfile.mockRejectedValue({ code, message: 'backend detail' });
    renderPanel();

    await user.click(screen.getByRole('button', { name: /test connection/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: /retry connection test/i })).toBeEnabled();
  });

  it('clears a completed connection error when the profile is edited', async () => {
    const user = userEvent.setup();
    onTestAiProfile.mockRejectedValue({ code: 'network', message: 'backend detail' });
    renderPanel();

    await user.click(screen.getByRole('button', { name: /test connection/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the service/i);

    await user.type(screen.getByRole('textbox', { name: /model name/i }), '-edited');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry connection test/i })).not.toBeInTheDocument();
  });


  it('restores focus after cancelling deletion and focuses a neighbor after confirming', async () => {
    const user = userEvent.setup();
    renderPanel({ viewedAiProfileId: 'profile-b' });
    const trigger = screen.getByRole('button', { name: /delete configuration/i });

    await user.click(trigger);
    let dialog = screen.getByRole('dialog', { name: /delete Company proxy/i });
    expect(within(dialog).getByRole('button', { name: /cancel/i })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(trigger).toHaveFocus());

    await user.click(trigger);
    dialog = screen.getByRole('dialog', { name: /delete Company proxy/i });
    await user.click(within(dialog).getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /DeepSeek/ })).toHaveFocus());
    expect(screen.queryByRole('tab', { name: /Company proxy/ })).not.toBeInTheDocument();
  });

  it('provides accessible mobile list and detail navigation state', async () => {
    const user = userEvent.setup();
    const { container } = renderPanel();
    const workbench = container.querySelector('.translation-workbench');
    expect(workbench).toHaveAttribute('data-mobile-view', 'list');

    await user.click(screen.getByRole('tab', { name: /Company proxy/ }));
    expect(workbench).toHaveAttribute('data-mobile-view', 'detail');
    await user.click(screen.getByRole('button', { name: /back to configurations/i }));
    expect(workbench).toHaveAttribute('data-mobile-view', 'list');
    expect(screen.getByRole('tab', { name: /Company proxy/ })).toHaveFocus();
  });

  it('reveals the controlled mobile detail before validation focus is routed', () => {
    const value = createDraft();
    const issue: TranslationValidationIssue = {
      kind: 'ai',
      profileId: 'profile-b',
      code: 'profile_model_required',
      controlId: aiProfileFieldId('profile-b', 'model'),
    };
    const renderControlled = (viewedAiProfileId: string, errors: TranslationValidationIssue[]) => <I18nProvider>
      <TranslationSettingsPanel
        value={value}
        viewedAiProfileId={viewedAiProfileId}
        viewedProviderId="baidu"
        onChange={vi.fn()}
        onViewedAiProfileChange={vi.fn()}
        onViewedProviderChange={vi.fn()}
        onTestAiProfile={onTestAiProfile}
        errors={errors}
        onErrorsChange={vi.fn()}
        onSave={vi.fn()}
        dirty={false}
        saving={false}
        status="idle"
        errorMessage={null}
      />
    </I18nProvider>;
    const { container, rerender } = render(renderControlled('profile-a', []));
    const workbench = container.querySelector('.translation-workbench');
    expect(workbench).toHaveAttribute('data-mobile-view', 'list');

    rerender(renderControlled('profile-b', [issue]));

    expect(workbench).toHaveAttribute('data-mobile-view', 'detail');
    expect(focusFirstTranslationIssue([issue])).toBe(true);
    expect(screen.getByRole('textbox', { name: /model name/i })).toHaveFocus();
  });
  it('enters provider-mode AI management and reveals the controlled first AI issue before focus', async () => {
    const value = createDraft({
      mode: 'provider',
      aiProfiles: [profiles[0], { ...profiles[1], model: '' }],
    });
    const issue: TranslationValidationIssue = {
      kind: 'ai',
      profileId: 'profile-b',
      code: 'profile_model_required',
      controlId: aiProfileFieldId('profile-b', 'model'),
    };
    const panelOnChange = vi.fn();
    function ControlledPanel({ errors }: { errors: TranslationValidationIssue[] }) {
      const [viewedAiProfileId, setViewedAiProfileId] = useState<string | null>('profile-a');
      return <TranslationSettingsPanel
        value={value}
        viewedAiProfileId={viewedAiProfileId}
        viewedProviderId="baidu"
        onChange={panelOnChange}
        onViewedAiProfileChange={setViewedAiProfileId}
        onViewedProviderChange={vi.fn()}
        onTestAiProfile={onTestAiProfile}
        errors={errors}
        onErrorsChange={vi.fn()}
        onSave={vi.fn()}
        dirty
        saving={false}
        status="idle"
        errorMessage={null}
      />;
    }
    const { container, rerender } = render(<I18nProvider><ControlledPanel errors={[]} /></I18nProvider>);
    expect(screen.getByRole('radio', { name: /translation api/i })).toBeChecked();

    rerender(<I18nProvider><ControlledPanel errors={[issue]} /></I18nProvider>);

    await waitFor(() => expect(screen.getByRole('tab', { name: /Company proxy/i })).toHaveAttribute('aria-selected', 'true'));
    expect(container.querySelector('.translation-workbench')).toHaveAttribute('data-mobile-view', 'detail');
    expect(screen.getByRole('radio', { name: /translation api/i })).toBeChecked();
    expect(panelOnChange).not.toHaveBeenCalled();
    expect(focusFirstTranslationIssue([issue])).toBe(true);
    expect(screen.getByRole('textbox', { name: /model name/i })).toHaveFocus();
  });

  it('leaves provider-mode AI management when the first issue becomes provider-scoped', async () => {
    const value = createDraft({
      mode: 'provider',
      aiProfiles: [profiles[0], { ...profiles[1], model: '' }],
      providers: providers.map((provider) => provider.providerId === 'baidu'
        ? { ...provider, appId: '' }
        : provider),
    });
    const aiIssue: TranslationValidationIssue = {
      kind: 'ai',
      profileId: 'profile-b',
      code: 'profile_model_required',
      controlId: aiProfileFieldId('profile-b', 'model'),
    };
    const providerIssue: TranslationValidationIssue = {
      kind: 'provider',
      providerId: 'baidu',
      code: 'provider_field_required',
      controlId: translationProviderFieldId('baidu', 'appId'),
    };
    const panelOnChange = vi.fn();
    const panelOnViewedProviderChange = vi.fn<[TranslationProviderId], void>();
    function ControlledPanel({ errors }: { errors: TranslationValidationIssue[] }) {
      const [viewedAiProfileId, setViewedAiProfileId] = useState<string | null>('profile-a');
      const [viewedProviderId, setViewedProviderId] = useState<TranslationProviderId>('google');
      return <TranslationSettingsPanel
        value={value}
        viewedAiProfileId={viewedAiProfileId}
        viewedProviderId={viewedProviderId}
        onChange={panelOnChange}
        onViewedAiProfileChange={setViewedAiProfileId}
        onViewedProviderChange={(providerId) => {
          panelOnViewedProviderChange(providerId);
          setViewedProviderId(providerId);
        }}
        onTestAiProfile={onTestAiProfile}
        errors={errors}
        onErrorsChange={vi.fn()}
        onSave={vi.fn()}
        dirty
        saving={false}
        status="idle"
        errorMessage={null}
      />;
    }
    const { container, rerender } = render(<I18nProvider>
      <ControlledPanel errors={[aiIssue, providerIssue]} />
    </I18nProvider>);

    await waitFor(() => expect(screen.getByRole('tab', { name: /Company proxy/i })).toHaveAttribute('aria-selected', 'true'));
    expect(container.querySelector('.ai-profile-editor')).toBeInTheDocument();

    rerender(<I18nProvider><ControlledPanel errors={[providerIssue]} /></I18nProvider>);

    await waitFor(() => expect(screen.getByRole('tab', { name: /Baidu/i })).toHaveAttribute('aria-selected', 'true'));
    expect(container.querySelector('.translation-provider-editor')).toBeInTheDocument();
    expect(container.querySelector('.translation-workbench')).toHaveAttribute('data-mobile-view', 'detail');
    expect(screen.getByRole('radio', { name: /translation api/i })).toBeChecked();
    expect(panelOnChange).not.toHaveBeenCalled();
    expect(panelOnViewedProviderChange).toHaveBeenCalledTimes(1);
    expect(focusFirstTranslationIssue([providerIssue])).toBe(true);
    expect(screen.getByRole('textbox', { name: /app id/i })).toHaveFocus();
  });

  it('blocks connection testing and focuses a cleared configured Header with a blank name', async () => {
    const user = userEvent.setup();
    renderPanel({
      value: {
        aiProfiles: [{
          ...profiles[0],
          headers: [{
            id: 'header-clear',
            name: '',
            valueStatus: 'configured',
            value: '',
            clearValue: true,
          }],
        }, profiles[1]],
      },
    });

    await user.click(screen.getByRole('button', { name: /test connection/i }));

    expect(onTestAiProfile).not.toHaveBeenCalled();
    const nameInput = screen.getByRole('textbox', { name: /header name 1/i });
    await waitFor(() => expect(nameInput).toHaveFocus());
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/header name is required/i)).toHaveAttribute('role', 'alert');
  });

});

describe('translation validation and focus helpers', () => {
  it('returns stable control IDs and validation codes for invalid AI profiles and headers', () => {
    const draft = createDraft({
      activeAiProfileId: null,
      aiProfiles: [{
        ...profiles[0],
        name: ' ',
        baseUrl: 'https://user:secret@example.test/v1',
        model: '',
        headers: [
          { id: 'header-a', name: 'Host', valueStatus: 'missing', value: 'example.test', clearValue: false },
          { id: 'header-b', name: 'X Workspace', valueStatus: 'missing', value: '', clearValue: false },
        ],
      }],
    });

    const issues = validateTranslationDraft(draft);

    expect(issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'ai', profileId: 'profile-a', code: 'active_ai_profile_required', controlId: 'translation-ai-profile-a-use' }),
      expect.objectContaining({ kind: 'ai', profileId: 'profile-a', code: 'profile_name_required', controlId: aiProfileFieldId('profile-a', 'name') }),
      expect.objectContaining({ kind: 'ai', profileId: 'profile-a', code: 'profile_base_url_invalid', controlId: aiProfileFieldId('profile-a', 'baseUrl') }),
      expect.objectContaining({ kind: 'ai', profileId: 'profile-a', code: 'profile_model_required', controlId: aiProfileFieldId('profile-a', 'model') }),
      expect.objectContaining({ kind: 'ai', profileId: 'profile-a', headerId: 'header-a', code: 'header_name_reserved', controlId: aiHeaderFieldId('profile-a', 'header-a', 'name') }),
      expect.objectContaining({ kind: 'ai', profileId: 'profile-a', headerId: 'header-b', code: 'header_name_invalid', controlId: aiHeaderFieldId('profile-a', 'header-b', 'name') }),
      expect.objectContaining({ kind: 'ai', profileId: 'profile-a', headerId: 'header-b', code: 'header_value_required', controlId: aiHeaderFieldId('profile-a', 'header-b', 'value') }),
    ]));
  });
  it.each([
    'https://example.test/v1?tenant=x',
    'https://example.test/v1#fragment',
    'https://example.test/v1?',
    'https://example.test/v1#',
  ])('rejects an AI base URL containing query or fragment data: %s', (baseUrl) => {
    const issues = validateTranslationDraft(createDraft({
      aiProfiles: [{ ...profiles[0], baseUrl }, profiles[1]],
    }));

    expect(issues).toContainEqual({
      kind: 'ai',
      profileId: 'profile-a',
      code: 'profile_base_url_invalid',
      controlId: aiProfileFieldId('profile-a', 'baseUrl'),
    });
  });

  it.each([
    'https://example.test/v1',
    'https://example.test/v1/',
  ])('accepts a path-only AI base URL with an optional trailing slash: %s', (baseUrl) => {
    const issues = validateTranslationDraft(createDraft({
      aiProfiles: [{ ...profiles[0], baseUrl }, profiles[1]],
    }));

    expect(issues.filter((issue) => issue.kind === 'ai'
      && issue.profileId === 'profile-a'
      && issue.code === 'profile_base_url_invalid')).toEqual([]);
  });


  it('orders validation issues by visible field order', () => {
    const issues = validateTranslationDraft(createDraft({
      activeAiProfileId: 'profile-a',
      aiProfiles: [{
        ...profiles[0],
        name: '',
        model: '',
        baseUrl: '',
        headers: [{
          id: 'header-a',
          name: 'X Workspace',
          valueStatus: 'missing',
          value: '',
          clearValue: false,
        }],
      }],
    }));

    expect(issues.map((issue) => issue.code)).toEqual([
      'profile_name_required',
      'profile_model_required',
      'profile_base_url_required',
      'header_name_invalid',
      'header_value_required',
    ]);
  });

  it('validates duplicate names case-insensitively and provider requirements', () => {
    const duplicateHeader = { id: 'header-b', name: 'x-workspace', valueStatus: 'missing' as const, value: 'two', clearValue: false };
    const issues = validateTranslationDraft(createDraft({
      mode: 'provider',
      activeProviderId: 'baidu',
      aiProfiles: [
        { ...profiles[0], name: 'Shared', headers: [
          { id: 'header-a', name: 'X-Workspace', valueStatus: 'missing', value: 'one', clearValue: false },
          duplicateHeader,
        ] },
        { ...profiles[1], name: ' Shared ' },
      ],
      providers: providers.map((provider) => provider.providerId === 'baidu'
        ? { ...provider, appId: '', credentialStatus: 'missing' as const }
        : provider),
    }));

    expect(issues.filter((issue) => issue.code === 'profile_name_duplicate')).toHaveLength(2);
    expect(issues.filter((issue) => issue.code === 'header_name_duplicate')).toHaveLength(2);
    expect(issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'provider', providerId: 'baidu', code: 'provider_field_required', controlId: 'translation-baidu-appId' }),
      expect.objectContaining({ kind: 'provider', providerId: 'baidu', code: 'provider_field_required', controlId: 'translation-baidu-credential' }),
    ]));
  });

  it.each([
    { mode: 'provider' as const, activeAiProfileId: 'profile-a' },
    { mode: 'ai' as const, activeAiProfileId: 'profile-a' },
  ])('accepts an unavailable stored Header on an inactive AI profile in $mode mode', ({ mode, activeAiProfileId }) => {
    const issues = validateTranslationDraft(createDraft({
      mode,
      activeAiProfileId,
      aiProfiles: [profiles[0], {
        ...profiles[1],
        headers: [{
          id: 'header-unavailable',
          name: 'X-Workspace',
          valueStatus: 'unavailable',
          value: '',
          clearValue: false,
        }],
      }],
    }));

    expect(issues.filter((issue) => issue.kind === 'ai' && issue.headerId === 'header-unavailable')).toEqual([]);
  });

  it('requires plaintext for a Header whose stored value is actually missing', () => {
    const issues = validateTranslationDraft(createDraft({
      aiProfiles: [{
        ...profiles[0],
        headers: [{
          id: 'header-missing',
          name: 'X-Workspace',
          valueStatus: 'missing',
          value: '',
          clearValue: false,
        }],
      }, profiles[1]],
    }));

    expect(issues).toContainEqual({
      kind: 'ai',
      profileId: 'profile-a',
      headerId: 'header-missing',
      code: 'header_value_required',
      controlId: aiHeaderFieldId('profile-a', 'header-missing', 'value'),
    });
  });

  it('requires only the Header name when a configured value has an explicit clear intent', () => {
    const issues = validateTranslationDraft(createDraft({
      aiProfiles: [{
        ...profiles[0],
        headers: [{
          id: 'header-clear',
          name: ' ',
          valueStatus: 'configured',
          value: '',
          clearValue: true,
        }],
      }, profiles[1]],
    })).filter((issue) => issue.kind === 'ai' && issue.headerId === 'header-clear');

    expect(issues).toEqual([{
      kind: 'ai',
      profileId: 'profile-a',
      headerId: 'header-clear',
      code: 'header_name_required',
      controlId: aiHeaderFieldId('profile-a', 'header-clear', 'name'),
    }]);
  });

  it('focuses the first invalid control and ignores a missing control', () => {
    render(<><input id="first-error" /><input id="second-error" /></>);
    const issues: TranslationValidationIssue[] = [
      { kind: 'ai', profileId: 'profile-a', code: 'profile_name_required', controlId: 'first-error' },
      { kind: 'ai', profileId: 'profile-a', code: 'profile_model_required', controlId: 'second-error' },
    ];

    expect(focusFirstTranslationIssue(issues)).toBe(true);
    expect(document.getElementById('first-error')).toHaveFocus();
    expect(focusFirstTranslationIssue([{ ...issues[0], controlId: 'not-mounted' }])).toBe(false);
  });
});

describe('translation workbench responsive contract', () => {
  const css = readFileSync('src/styles.css', 'utf8') as string;

  it('caps the translation panel at 920px and preserves 220/190/single-column masters', () => {
    expect(css).toMatch(/\.settings-panel--translation\s*\{[^}]*width:\s*min\(920px, 100%\)/s);
    expect(css).toMatch(/\.translation-workbench\s*\{[^}]*grid-template-columns:\s*220px minmax\(0, 1fr\)/s);
    expect(css).toMatch(/@media \(max-width: 919px\)[\s\S]*?\.translation-workbench\s*\{[^}]*grid-template-columns:\s*190px minmax\(0, 1fr\)/);
    expect(css).toMatch(/@media \(max-width: 719px\)[\s\S]*?\.translation-workbench\s*\{[^}]*grid-template-columns:\s*1fr/);
    expect(css).toContain('.translation-workbench[data-mobile-view="list"] .translation-editor');
    expect(css).toContain('.translation-workbench[data-mobile-view="detail"] .translation-config-list');
  });
});
