import { Radio } from 'antd';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { AiTranslationTestResult, TranslationProviderId } from '../../models/settings';
import { AiTranslationProfileEditor } from './AiTranslationProfileEditor';
import { copyName, createAiHeaderDraft, createAiProfileDraft, type AiProfileDraft, type TranslationSettingsDraft } from './settingsDraft';
import { SettingsSaveBar, type SaveBarProps } from './SettingsSaveBar';
import {
  TRANSLATION_PROVIDER_NAMES,
  TranslationProviderEditor,
} from './TranslationProviderEditor';
import {
  aiProfileFieldId,
  validBaseUrl,
  validateTranslationDraft,
  type TranslationValidationIssue,
} from './translationValidation';

type Props = SaveBarProps & {
  value: TranslationSettingsDraft;
  viewedAiProfileId: string | null;
  viewedProviderId: TranslationProviderId;
  onChange(value: TranslationSettingsDraft): void;
  onViewedAiProfileChange(id: string | null): void;
  onViewedProviderChange(id: TranslationProviderId): void;
  onTestAiProfile(profileId: string): Promise<AiTranslationTestResult>;
  errors: TranslationValidationIssue[];
  onErrorsChange(errors: TranslationValidationIssue[]): void;
  onListModels?(profileId: string): Promise<string[]>;
};

function aiTabId(profileId: string): string {
  return `translation-ai-tab-${encodeURIComponent(profileId)}`;
}

function aiPanelId(profileId: string): string {
  return `translation-ai-panel-${encodeURIComponent(profileId)}`;
}

function providerTabId(providerId: TranslationProviderId): string {
  return `translation-provider-tab-${providerId}`;
}

function providerPanelId(providerId: TranslationProviderId): string {
  return `translation-provider-panel-${providerId}`;
}

function nextTabIndex(event: KeyboardEvent<HTMLButtonElement>, index: number, length: number): number | null {
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') return (index + 1) % length;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') return (index - 1 + length) % length;
  if (event.key === 'Home') return 0;
  if (event.key === 'End') return length - 1;
  return null;
}

function canDeleteAiProfile(value: TranslationSettingsDraft, profileId: string): boolean {
  return value.mode === 'provider' || value.activeAiProfileId !== profileId;
}

function removeAiProfile(value: TranslationSettingsDraft, profileId: string): TranslationSettingsDraft {
  return {
    ...value,
    aiProfiles: value.aiProfiles.filter((profile) => profile.id !== profileId),
    activeAiProfileId: value.activeAiProfileId === profileId ? null : value.activeAiProfileId,
  };
}

export function TranslationSettingsPanel(props: Props) {
  const { locale, t } = useI18n();
  const { onListModels } = props;
  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list');
  const [manageAiInProviderMode, setManageAiInProviderMode] = useState(false);
  const showsAiWorkbench = props.value.mode === 'ai' || manageAiInProviderMode;
  const pendingFocusId = useRef<string | null>(null);
  const viewedAiProfile = props.value.aiProfiles.find((profile) => profile.id === props.viewedAiProfileId)
    ?? props.value.aiProfiles[0]
    ?? null;
  const viewedProvider = props.value.providers.find((provider) => provider.providerId === props.viewedProviderId)
    ?? props.value.providers[0];

  useLayoutEffect(() => {
    if (!pendingFocusId.current) return;
    const target = document.getElementById(pendingFocusId.current);
    if (!(target instanceof HTMLElement)) return;
    pendingFocusId.current = null;
    target.focus();
  });

  useLayoutEffect(() => {
    const issue = props.errors[0];
    if (issue?.kind === 'ai' && issue.profileId !== null) {
      if (props.value.mode === 'provider') setManageAiInProviderMode(true);
      if (issue.profileId !== props.viewedAiProfileId) props.onViewedAiProfileChange(issue.profileId);
      setMobileView('detail');
      return;
    }
    if (props.value.mode === 'provider' && issue?.kind === 'provider') {
      setManageAiInProviderMode(false);
      if (issue.providerId !== props.viewedProviderId) props.onViewedProviderChange(issue.providerId);
      setMobileView('detail');
    }
  }, [props.errors, props.value.mode, props.viewedAiProfileId, props.viewedProviderId]);


  const switchMode = (mode: TranslationSettingsDraft['mode']) => {
    props.onErrorsChange([]);
    setMobileView('list');
    setManageAiInProviderMode(false);
    props.onChange({ ...props.value, mode });
  };
  const selectAiProfile = (profileId: string, focusTab: boolean) => {
    if (focusTab) pendingFocusId.current = aiTabId(profileId);
    props.onViewedAiProfileChange(profileId);
    setMobileView('detail');
  };
  const addAiProfile = (source?: AiProfileDraft) => {
    const profile = createAiProfileDraft();
    if (source) {
      profile.name = copyName(source.name.trim() || t.unnamedAiProfile, props.value.aiProfiles, locale);
      if (validBaseUrl(source.baseUrl.trim())) profile.baseUrl = source.baseUrl;
      profile.model = source.model;
      // Fresh IDs prevent the credential store from reusing the original profile's secrets.
      profile.headers = source.headers.filter((header) => !header.clearValue && header.name.trim())
        .map(({ name }) => ({ ...createAiHeaderDraft(), name }));
    }
    pendingFocusId.current = aiProfileFieldId(profile.id, 'name');
    props.onErrorsChange([]);
    props.onChange({ ...props.value, aiProfiles: [...props.value.aiProfiles, profile] });
    props.onViewedAiProfileChange(profile.id);
    setMobileView('detail');
  };
  const updateAiProfile = (profile: AiProfileDraft) => props.onChange({
    ...props.value,
    aiProfiles: props.value.aiProfiles.map((candidate) => candidate.id === profile.id ? profile : candidate),
  });
  const deleteAiProfile = (profileId: string) => {
    const index = props.value.aiProfiles.findIndex((profile) => profile.id === profileId);
    if (index < 0) return;
    const nextValue = removeAiProfile(props.value, profileId);
    const { aiProfiles } = nextValue;
    const focusTarget = aiProfiles[index] ?? aiProfiles[index - 1] ?? null;
    pendingFocusId.current = focusTarget ? aiTabId(focusTarget.id) : 'translation-add-ai-profile';
    props.onErrorsChange(props.errors.filter((issue) => !issue.controlId.startsWith(`translation-ai-${encodeURIComponent(profileId)}-`)));
    props.onChange(nextValue);
    props.onViewedAiProfileChange(focusTarget?.id ?? null);
    setMobileView('list');
  };
  const returnToList = (focusId: string) => {
    pendingFocusId.current = focusId;
    setMobileView('list');
  };
  const selectProvider = (providerId: TranslationProviderId, focusTab: boolean) => {
    if (focusTab) pendingFocusId.current = providerTabId(providerId);
    props.onViewedProviderChange(providerId);
    setMobileView('detail');
  };

  return <section className="settings-panel settings-panel--translation" aria-labelledby="translation-settings-heading">
    <header className="settings-detail__header">
      <h1 id="translation-settings-heading">{t.translationSettings}</h1>
      <p>{t.translationSettingsDescription}</p>
    </header>

    {props.errors.some((issue) => issue.code === 'active_ai_profile_required') && <div
      className="settings-feedback settings-feedback--error"
      role="alert"
    >{t.activeAiProfileRequired}</div>}

    <fieldset className="translation-mode-choice">
      <legend>{t.translationMode}</legend>
      <Radio.Group value={props.value.mode} onChange={(event) => switchMode(event.target.value as TranslationSettingsDraft['mode'])}>
        <Radio value="ai">{t.aiTranslationMode}</Radio>
        <Radio value="provider">{t.providerTranslationMode}</Radio>
      </Radio.Group>
    </fieldset>

    {props.value.mode === 'provider' && <div className="translation-management-actions">
      <button
        className="settings-secondary-action"
        type="button"
        onClick={() => {
          props.onErrorsChange([]);
          setMobileView('list');
          setManageAiInProviderMode((managing) => !managing);
        }}
      >{manageAiInProviderMode ? t.backToProviderConfigurations : t.manageAiConfigurations}</button>
    </div>}

    {showsAiWorkbench ? <div className="translation-workbench" data-mobile-view={mobileView}>
      <aside className={`translation-config-list${props.value.aiProfiles.length === 0 ? ' translation-config-list--empty' : ''}`} aria-label={t.aiConfigurations}>
        <div className="translation-config-list__heading">
          <h2>{t.aiConfigurations}</h2>
          {props.value.aiProfiles.length > 0 && <button
            id="translation-add-ai-profile"
            className="translation-config-list__add"
            type="button"
            aria-label={t.addAiProfile}
            onClick={() => addAiProfile()}
          >+</button>}
        </div>
        {props.value.aiProfiles.length === 0 ? <div className="translation-empty-state">
          <strong>{t.aiEmptyTitle}</strong>
          <p>{t.aiEmptyDescription}</p>
          <button id="translation-add-ai-profile" className="settings-save" type="button" onClick={() => addAiProfile()}>{t.addFirstAiProfile}</button>
        </div> : <div className="translation-config-tabs" role="tablist" aria-label={t.aiConfigurations}>
          {props.value.aiProfiles.map((profile, index) => {
            const selected = profile.id === viewedAiProfile?.id;
            const current = profile.id === props.value.activeAiProfileId;
            const displayName = profile.name.trim() || t.unnamedAiProfile;
            const accessibleName = [
              displayName,
              profile.model.trim(),
              current ? t.currentConfiguration : '',
            ].filter(Boolean).join(', ');
            return <button
              className="translation-config-tab"
              id={aiTabId(profile.id)}
              key={profile.id}
              type="button"
              role="tab"
              aria-label={accessibleName}
              aria-selected={selected}
              aria-controls={selected ? aiPanelId(profile.id) : undefined}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectAiProfile(profile.id, false)}
              onKeyDown={(event) => {
                const nextIndex = nextTabIndex(event, index, props.value.aiProfiles.length);
                if (nextIndex === null) return;
                event.preventDefault();
                selectAiProfile(props.value.aiProfiles[nextIndex].id, true);
              }}
            >
              <span className="translation-config-tab__name">{displayName}</span>
              <span className="translation-config-tab__model">{profile.model}</span>
              <span className="translation-config-tab__states">
                {current && <span>{t.currentConfiguration}</span>}
              </span>
            </button>;
          })}
        </div>}
      </aside>
      {viewedAiProfile && <div
        className="translation-editor"
        id={aiPanelId(viewedAiProfile.id)}
        role="tabpanel"
        aria-labelledby={aiTabId(viewedAiProfile.id)}
      >
        <AiTranslationProfileEditor
          key={viewedAiProfile.id}
          profile={viewedAiProfile}
          active={viewedAiProfile.id === props.value.activeAiProfileId}
          canDelete={canDeleteAiProfile(props.value, viewedAiProfile.id)}
          errors={props.errors}
          onErrorsChange={props.onErrorsChange}
          onChange={updateAiProfile}
          onUse={() => props.onChange({ ...props.value, activeAiProfileId: viewedAiProfile.id })}
          onDelete={() => deleteAiProfile(viewedAiProfile.id)}
          onCopy={() => addAiProfile(viewedAiProfile)}
          onListModels={onListModels && (() => onListModels(viewedAiProfile.id))}
          onBack={() => returnToList(aiTabId(viewedAiProfile.id))}
          onValidate={() => validateTranslationDraft(props.value).filter(
            (issue) => issue.kind === 'ai'
              && issue.profileId === viewedAiProfile.id
              && issue.code !== 'active_ai_profile_required',
          )}
          onTest={() => props.onTestAiProfile(viewedAiProfile.id)}
        />
      </div>}
    </div> : <div className="translation-workbench" data-mobile-view={mobileView}>
      <aside className="translation-config-list" aria-label={t.translationApis}>
        <div className="translation-config-list__heading"><h2>{t.translationApis}</h2></div>
        <div className="translation-config-tabs" role="tablist" aria-label={t.translationApis}>
          {props.value.providers.map((provider, index) => {
            const selected = provider.providerId === viewedProvider.providerId;
            const current = provider.providerId === props.value.activeProviderId;
            const status = provider.credentialStatus === 'configured' ? t.credentialConfigured
              : provider.credentialStatus === 'missing' ? t.credentialMissing : t.credentialUnavailable;
            return <button
              className="translation-config-tab"
              id={providerTabId(provider.providerId)}
              key={provider.providerId}
              type="button"
              role="tab"
              aria-label={[TRANSLATION_PROVIDER_NAMES[provider.providerId], status, current ? t.currentConfiguration : ''].filter(Boolean).join(', ')}
              aria-selected={selected}
              aria-controls={selected ? providerPanelId(provider.providerId) : undefined}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectProvider(provider.providerId, false)}
              onKeyDown={(event) => {
                const nextIndex = nextTabIndex(event, index, props.value.providers.length);
                if (nextIndex === null) return;
                event.preventDefault();
                selectProvider(props.value.providers[nextIndex].providerId, true);
              }}
            >
              <span className="translation-config-tab__name">{TRANSLATION_PROVIDER_NAMES[provider.providerId]}</span>
              <span className="translation-config-tab__model">{status}</span>
              {current && <span className="translation-config-tab__states">{t.currentConfiguration}</span>}
            </button>;
          })}
        </div>
      </aside>
      <div
        className="translation-editor"
        id={providerPanelId(viewedProvider.providerId)}
        role="tabpanel"
        aria-labelledby={providerTabId(viewedProvider.providerId)}
      >
        <TranslationProviderEditor
          provider={viewedProvider}
          active={viewedProvider.providerId === props.value.activeProviderId}
          errors={props.errors}
          onErrorsChange={props.onErrorsChange}
          onChange={(provider) => props.onChange({
            ...props.value,
            providers: props.value.providers.map((candidate) => candidate.providerId === provider.providerId ? provider : candidate),
          })}
          onUse={() => props.onChange({ ...props.value, activeProviderId: viewedProvider.providerId })}
          onBack={() => returnToList(providerTabId(viewedProvider.providerId))}
        />
      </div>
    </div>}

    <SettingsSaveBar category={t.translationSettings} label={t.saveTranslationSettings} disabled={!props.dirty}
      status={props.status} dirty={props.dirty} saving={props.saving} errorMessage={props.errorMessage} onSave={props.onSave} />
  </section>;
}
