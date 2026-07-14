import { Modal } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import { aiTranslationTestErrorCode, type AiTranslationTestErrorCode } from '../../lib/commands';
import type { MessageDictionary } from '../../i18n/messages';
import type { AiTranslationTestResult } from '../../models/settings';
import { createAiHeaderDraft, type AiProfileDraft } from './settingsDraft';
import {
  aiHeaderFieldId,
  aiProfileFieldId,
  aiProfileUseActionId,
  focusFirstTranslationIssue,
  type TranslationValidationCode,
  type TranslationValidationIssue,
} from './translationValidation';

interface Props {
  profile: AiProfileDraft;
  active: boolean;
  canDelete: boolean;
  errors: TranslationValidationIssue[];
  onErrorsChange(errors: TranslationValidationIssue[]): void;
  onChange(value: AiProfileDraft): void;
  onUse(): void;
  onDelete(): void;
  onBack(): void;
  onValidate(): TranslationValidationIssue[];
  onTest(): Promise<AiTranslationTestResult>;
}

type TestState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'success'; latencyMs: number }
  | { status: 'error'; code: AiTranslationTestErrorCode };

function validationMessage(t: MessageDictionary, code: TranslationValidationCode): string {
  switch (code) {
    case 'active_ai_profile_required': return t.activeAiProfileRequired;
    case 'profile_name_required': return t.aiProfileNameRequired;
    case 'profile_name_duplicate': return t.aiProfileNameDuplicate;
    case 'profile_base_url_required': return t.aiBaseUrlRequired;
    case 'profile_base_url_invalid': return t.aiBaseUrlInvalid;
    case 'profile_model_required': return t.aiModelRequired;
    case 'header_name_required': return t.aiHeaderNameRequired;
    case 'header_value_required': return t.aiHeaderValueRequired;
    case 'header_name_invalid': return t.aiHeaderNameInvalid;
    case 'header_name_duplicate': return t.aiHeaderNameDuplicate;
    case 'header_name_reserved': return t.aiHeaderNameReserved;
    case 'provider_field_required': return t.providerFieldRequired;
  }
}

function testErrorMessage(t: MessageDictionary, code: AiTranslationTestErrorCode): string {
  switch (code) {
    case 'authentication': return t.testAuthenticationFailed;
    case 'not_found': return t.testNotFound;
    case 'rate_limited': return t.testRateLimited;
    case 'network': return t.testNetwork;
    case 'timeout': return t.testTimeout;
    case 'http': return t.testHttp;
    case 'invalid_request': return t.testInvalidRequest;
    case 'provider': return t.testProviderFailed;
  }
}

export function AiTranslationProfileEditor({
  profile,
  active,
  canDelete,
  errors,
  onErrorsChange,
  onChange,
  onUse,
  onDelete,
  onBack,
  onValidate,
  onTest,
}: Props) {
  const { t } = useI18n();
  const [testState, setTestState] = useState<TestState>({ status: 'idle' });
  const [deleteOpen, setDeleteOpen] = useState(false);
  const activeTest = useRef<{ invalidated: boolean } | null>(null);
  const pendingHeaderFocus = useRef<string | null>(null);
  const headerNameInputs = useRef(new Map<string, HTMLInputElement>());
  const addHeaderButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelDeleteButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (!pendingHeaderFocus.current) return;
    const target = headerNameInputs.current.get(pendingHeaderFocus.current);
    if (!target) return;
    pendingHeaderFocus.current = null;
    target.focus();
  });

  useEffect(() => {
    if (!deleteOpen) return;
    const timer = window.setTimeout(() => cancelDeleteButton.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [deleteOpen]);

  const invalidateTestResult = () => {
    if (activeTest.current) {
      activeTest.current.invalidated = true;
      return;
    }
    setTestState({ status: 'idle' });
  };
  const clearFieldError = (controlId: string) => {
    onErrorsChange(errors.filter((issue) => issue.controlId !== controlId));
    invalidateTestResult();
  };
  const update = (patch: Partial<AiProfileDraft>, controlId?: string) => {
    if (controlId) clearFieldError(controlId);
    else invalidateTestResult();
    onChange({ ...profile, ...patch });
  };
  const fieldError = (controlId: string) => errors.find((issue) => issue.controlId === controlId);
  const addHeader = () => {
    const header = createAiHeaderDraft();
    pendingHeaderFocus.current = header.id;
    invalidateTestResult();
    onChange({ ...profile, headers: [...profile.headers, header] });
  };
  const removeHeader = (index: number) => {
    const remaining = profile.headers.filter((_, headerIndex) => headerIndex !== index);
    const focusTarget = remaining[index] ?? remaining[index - 1];
    pendingHeaderFocus.current = focusTarget?.id ?? null;
    invalidateTestResult();
    onErrorsChange(errors.filter((issue) => !issue.controlId.includes(`-header-${encodeURIComponent(profile.headers[index].id)}-`)));
    onChange({ ...profile, headers: remaining });
    if (!focusTarget) window.setTimeout(() => addHeaderButton.current?.focus(), 0);
  };
  const updateHeader = (index: number, patch: Partial<AiProfileDraft['headers'][number]>, controlId: string) => {
    clearFieldError(controlId);
    onChange({
      ...profile,
      headers: profile.headers.map((header, headerIndex) => headerIndex === index ? { ...header, ...patch } : header),
    });
  };
  const closeDelete = () => {
    setDeleteOpen(false);
    window.setTimeout(() => deleteButton.current?.focus(), 0);
  };
  const runTest = async () => {
    if (activeTest.current) return;
    const issues = onValidate();
    onErrorsChange(issues);
    if (issues.length) {
      setTestState({ status: 'error', code: 'invalid_request' });
      window.setTimeout(() => focusFirstTranslationIssue(issues), 0);
      return;
    }
    const request = { invalidated: false };
    activeTest.current = request;
    setTestState({ status: 'testing' });
    try {
      const result = await onTest();
      if (!request.invalidated && activeTest.current === request) {
        setTestState({ status: 'success', latencyMs: result.latencyMs });
      }
    } catch (error) {
      const code = aiTranslationTestErrorCode(error);

      if (!request.invalidated && activeTest.current === request) {
        setTestState({ status: 'error', code });
      }
    } finally {
      if (activeTest.current === request) {
        activeTest.current = null;
        if (request.invalidated) setTestState({ status: 'idle' });
      }
    }
  };

  const profileNameError = fieldError(aiProfileFieldId(profile.id, 'name'));
  const modelError = fieldError(aiProfileFieldId(profile.id, 'model'));
  const baseUrlError = fieldError(aiProfileFieldId(profile.id, 'baseUrl'));
  const displayName = profile.name.trim() || t.unnamedAiProfile;
  const deleteHintId = `translation-ai-${encodeURIComponent(profile.id)}-delete-hint`;

  return <div className="ai-profile-editor">
    <button className="translation-mobile-back" type="button" onClick={onBack}>
      {t.backToConfigurations}
    </button>
    <div className="translation-editor__heading">
      <div>
        <h2>{displayName}</h2>
        {active && <span className="translation-current-status">{t.currentConfiguration}</span>}
      </div>
      {!active && <button id={aiProfileUseActionId(profile.id)} className="settings-secondary-action" type="button" onClick={onUse}>{t.useThisConfiguration}</button>}
    </div>

    <div className="translation-editor__fields">
      <label className="settings-field" htmlFor={aiProfileFieldId(profile.id, 'name')}>
        <span>{t.aiProfileName}</span>
        <input
          id={aiProfileFieldId(profile.id, 'name')}
          value={profile.name}
          aria-invalid={Boolean(profileNameError) || undefined}
          aria-describedby={profileNameError ? `${aiProfileFieldId(profile.id, 'name')}-error` : undefined}
          onChange={(event) => update({ name: event.target.value }, aiProfileFieldId(profile.id, 'name'))}
        />
        {profileNameError && <span role="alert" id={`${aiProfileFieldId(profile.id, 'name')}-error`} className="settings-field__error">
          {validationMessage(t, profileNameError.code)}
        </span>}
      </label>
      <label className="settings-field" htmlFor={aiProfileFieldId(profile.id, 'model')}>
        <span>{t.aiModelName}</span>
        <input
          id={aiProfileFieldId(profile.id, 'model')}
          value={profile.model}
          aria-invalid={Boolean(modelError) || undefined}
          aria-describedby={modelError ? `${aiProfileFieldId(profile.id, 'model')}-error` : undefined}
          onChange={(event) => update({ model: event.target.value }, aiProfileFieldId(profile.id, 'model'))}
        />
        {modelError && <span role="alert" id={`${aiProfileFieldId(profile.id, 'model')}-error`} className="settings-field__error">
          {validationMessage(t, modelError.code)}
        </span>}
      </label>
      <label className="settings-field" htmlFor={aiProfileFieldId(profile.id, 'baseUrl')}>
        <span>{t.aiBaseUrl}</span>
        <input
          id={aiProfileFieldId(profile.id, 'baseUrl')}
          value={profile.baseUrl}
          inputMode="url"
          aria-invalid={Boolean(baseUrlError) || undefined}
          aria-describedby={baseUrlError ? `${aiProfileFieldId(profile.id, 'baseUrl')}-error` : undefined}
          onChange={(event) => update({ baseUrl: event.target.value }, aiProfileFieldId(profile.id, 'baseUrl'))}
        />
        {baseUrlError && <span role="alert" id={`${aiProfileFieldId(profile.id, 'baseUrl')}-error`} className="settings-field__error">
          {validationMessage(t, baseUrlError.code)}
        </span>}
      </label>
      <label className="settings-field" htmlFor={aiProfileFieldId(profile.id, 'apiKey')}>
        <span>{t.aiApiKey}</span>
        <input
          id={aiProfileFieldId(profile.id, 'apiKey')}
          type="password"
          autoComplete="new-password"
          value={profile.apiKey}
          onChange={(event) => update({ apiKey: event.target.value, clearApiKey: false })}
        />
        <span className={`credential-status credential-status--${profile.apiKeyStatus}`}>
          {profile.apiKeyStatus === 'configured' ? t.credentialConfigured
            : profile.apiKeyStatus === 'missing' ? t.credentialMissing : t.credentialUnavailable}
        </span>
      </label>
      {profile.apiKeyStatus === 'configured' && <label className="settings-check settings-check--danger">
        <input type="checkbox" checked={profile.clearApiKey} onChange={(event) => update({
          clearApiKey: event.target.checked,
          apiKey: event.target.checked ? '' : profile.apiKey,
        })} />
        <span>{t.clearSavedAiApiKey}</span>
      </label>}
    </div>

    <section className="ai-headers" aria-labelledby={`translation-ai-${encodeURIComponent(profile.id)}-headers-heading`}>
      <div className="ai-headers__heading">
        <h3 id={`translation-ai-${encodeURIComponent(profile.id)}-headers-heading`}>{t.customHeaders}</h3>
        <button ref={addHeaderButton} className="settings-secondary-action" type="button" onClick={addHeader}>{t.addAiHeader}</button>
      </div>
      <div className="ai-headers__rows">
        {profile.headers.map((header, index) => {
          const nameId = aiHeaderFieldId(profile.id, header.id, 'name');
          const valueId = aiHeaderFieldId(profile.id, header.id, 'value');
          const nameError = fieldError(nameId);
          const valueError = fieldError(valueId);
          const headerLabel = header.name.trim() || String(index + 1);
          return <div className="ai-header-row" key={header.id}>
            <label className="settings-field" htmlFor={nameId}>
              <span>{t.aiHeaderName(index + 1)}</span>
              <input
                id={nameId}
                ref={(element) => {
                  if (element) headerNameInputs.current.set(header.id, element);
                  else headerNameInputs.current.delete(header.id);
                }}
                value={header.name}
                aria-invalid={Boolean(nameError) || undefined}
                aria-describedby={nameError ? `${nameId}-error` : undefined}
                onChange={(event) => updateHeader(index, { name: event.target.value }, nameId)}
              />
              {nameError && <span role="alert" id={`${nameId}-error`} className="settings-field__error">{validationMessage(t, nameError.code)}</span>}
            </label>
            <label className="settings-field" htmlFor={valueId}>
              <span>{t.aiHeaderValue(index + 1)}</span>
              <input
                id={valueId}
                type="password"
                autoComplete="new-password"
                value={header.value}
                aria-invalid={Boolean(valueError) || undefined}
                aria-describedby={valueError ? `${valueId}-error` : undefined}
                onChange={(event) => updateHeader(index, { value: event.target.value, clearValue: false }, valueId)}
              />
              {valueError && <span role="alert" id={`${valueId}-error`} className="settings-field__error">{validationMessage(t, valueError.code)}</span>}
              {header.valueStatus !== 'missing' && <span className={`credential-status credential-status--${header.valueStatus}`}>
                {header.valueStatus === 'configured' ? t.credentialConfigured : t.credentialUnavailable}
              </span>}
            </label>
            <button className="ai-header-row__remove" type="button" aria-label={t.removeAiHeader(headerLabel)} onClick={() => removeHeader(index)}>×</button>
            {header.valueStatus !== 'missing' && <label className="settings-check settings-check--danger ai-header-row__clear">
              <input type="checkbox" checked={header.clearValue} onChange={(event) => updateHeader(index, {
                clearValue: event.target.checked,
                value: event.target.checked ? '' : header.value,
              }, valueId)} />
              <span>{t.clearSavedAiHeader(index + 1)}</span>
            </label>}
          </div>;
        })}
      </div>
    </section>

    {testState.status === 'testing' && <div className="translation-test-result" role="status" aria-live="polite">{t.testingConnection}</div>}
    {testState.status === 'success' && <div className="translation-test-result translation-test-result--success" role="status" aria-live="polite">
      {t.connectionSucceeded(testState.latencyMs)}
    </div>}
    {testState.status === 'error' && <div className="translation-test-result translation-test-result--error" role="alert">
      <span>{testErrorMessage(t, testState.code)}</span>
      <button type="button" disabled={false} aria-label={t.retryConnectionTest} onClick={() => void runTest()}>{t.retry}</button>
    </div>}

    <div className="translation-editor__actions">
      <button
        ref={deleteButton}
        className="settings-danger-action"
        type="button"
        disabled={!canDelete}
        aria-describedby={!canDelete ? deleteHintId : undefined}
        onClick={() => setDeleteOpen(true)}
      >{t.deleteConfiguration}</button>
      <button className="settings-secondary-action" type="button" disabled={testState.status === 'testing'} onClick={() => void runTest()}>
        {testState.status === 'testing' ? t.testingConnection : t.testConnection}
      </button>
    </div>
    {!canDelete && <p id={deleteHintId} className="translation-delete-hint">{t.activeProfileDeleteHelp}</p>}

    <Modal
      open={deleteOpen}
      title={t.deleteAiProfileTitle(displayName)}
      focusTriggerAfterClose={false}
      onCancel={closeDelete}
      footer={null}
    >
      <p>{t.deleteAiProfileDescription(displayName)}</p>
      <div className="settings-panel__actions">
        <button ref={cancelDeleteButton} type="button" onClick={closeDelete}>{t.cancel}</button>
        <button className="settings-danger-action" type="button" onClick={() => { setDeleteOpen(false); onDelete(); }}>{t.delete}</button>
      </div>
    </Modal>
  </div>;
}
