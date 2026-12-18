import { CopyOutlined, DownOutlined, RightOutlined } from '@ant-design/icons';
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
  onCopy(): void;
  onListModels?(): Promise<string[]>;
  onBack(): void;
  onValidate(): TranslationValidationIssue[];
  onTest(): Promise<AiTranslationTestResult & { sample?: string }>;
}

type TestState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'success'; latencyMs: number; sample?: string }
  | { status: 'error'; code: AiTranslationTestErrorCode };

type ModelState =
  | { status: 'idle' | 'loading' }
  | { status: 'success'; models: string[] }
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
  onCopy,
  onListModels,
  onBack,
  onValidate,
  onTest,
}: Props) {
  const { locale, t } = useI18n();
  const zh = locale.startsWith('zh');
  const [models, setModels] = useState<ModelState>({ status: 'idle' });
  const modelRevision = useRef(0);
  const [headersOpen, setHeadersOpen] = useState(profile.headers.length > 0);
  const headersId = `translation-ai-${encodeURIComponent(profile.id)}-headers`;
  const copyHint = zh ? '不复制 API 密钥和请求头值' : 'Excludes API key and header values';
  const [testState, setTestState] = useState<TestState>({ status: 'idle' });
  const [deleteOpen, setDeleteOpen] = useState(false);
  const activeTest = useRef<{ invalidated: boolean } | null>(null);
  const pendingHeaderFocus = useRef<string | null>(null);
  const headerNameInputs = useRef(new Map<string, HTMLInputElement>());
  const addHeaderButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelDeleteButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (errors.some((issue) => issue.kind === 'ai' && issue.profileId === profile.id && issue.headerId)) setHeadersOpen(true);
  }, [errors, profile.id]);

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

  const invalidateTestResult = (resetModels = true) => {
    if (resetModels) {
      modelRevision.current += 1;
      setModels({ status: 'idle' });
    }
    if (activeTest.current) {
      activeTest.current.invalidated = true;
      return;
    }
    setTestState({ status: 'idle' });
  };
  const clearFieldError = (controlId: string) => {
    onErrorsChange(errors.filter((issue) => issue.controlId !== controlId));
    invalidateTestResult(controlId !== aiProfileFieldId(profile.id, 'model') && controlId !== aiProfileFieldId(profile.id, 'name'));
  };
  const update = (patch: Partial<AiProfileDraft>, controlId?: string) => {
    if (controlId) clearFieldError(controlId);
    else invalidateTestResult();
    onChange({ ...profile, ...patch });
  };
  const fieldError = (controlId: string) => errors.find((issue) => issue.controlId === controlId);
  const addHeader = () => {
    const header = createAiHeaderDraft();
    setHeadersOpen(true);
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
  const listModels = async () => {
    if (!onListModels || models.status === 'loading') return;
    const issues = onValidate().filter(({ code }) => code.startsWith('header_') || code.startsWith('profile_base_url_'));
    onErrorsChange(issues);
    if (issues.length) {
      window.setTimeout(() => focusFirstTranslationIssue(issues), 0);
      return;
    }
    const revision = ++modelRevision.current;
    setModels({ status: 'loading' });
    try {
      const names = await onListModels();
      if (revision === modelRevision.current) {
        setModels({ status: 'success', models: [...new Set(names.map((name) => name.trim()).filter(Boolean))] });
      }
    } catch (error) {
      if (revision === modelRevision.current) setModels({ status: 'error', code: aiTranslationTestErrorCode(error) });
    }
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
        setTestState({ status: 'success', latencyMs: result.latencyMs, sample: result.sample });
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
      <button className="settings-secondary-action ai-copy" type="button" title={copyHint} onClick={onCopy}>
        <CopyOutlined aria-hidden="true" /> {zh ? '复制配置' : 'Copy configuration'}
      </button>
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
          placeholder="gpt-4o-mini"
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
          placeholder="https://api.openai.com/v1"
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
    {onListModels && <div className="ai-model-picker">
      <button type="button" className="settings-secondary-action" disabled={models.status === 'loading'} onClick={() => void listModels()}>
        {models.status === 'loading' ? (zh ? '正在获取…' : 'Loading models…') : (zh ? '获取模型列表' : 'List models')}
      </button>
      {models.status === 'idle' && <span>{zh ? '从当前服务获取可用模型，也可手动填写。' : 'Find models at this endpoint or enter a name manually.'}</span>}
      {models.status === 'error' && <span role="alert">{testErrorMessage(t, models.code)}</span>}
      {models.status === 'success' && (models.models.length ? <select
        aria-label={zh ? '可用模型' : 'Available models'}
        value={models.models.includes(profile.model) ? profile.model : ''}
        onChange={(event) => update({ model: event.target.value }, aiProfileFieldId(profile.id, 'model'))}>
        <option disabled value="">{zh ? '选择模型' : 'Select a model'}</option>
        {models.models.map((name) => <option key={name} value={name}>{name}</option>)}
      </select> : <span role="status">{zh ? '服务未返回模型，请手动填写。' : 'No models returned. Enter a name manually.'}</span>)}
    </div>}

    <section className="ai-headers" aria-labelledby={`${headersId}-heading`}>
      <div className="ai-headers__heading">
        <h3 id={`${headersId}-heading`}>
          <button type="button" aria-expanded={headersOpen} aria-controls={headersId} onClick={() => setHeadersOpen(!headersOpen)}>
            {headersOpen ? <DownOutlined aria-hidden="true" /> : <RightOutlined aria-hidden="true" />}
            {zh ? '高级' : 'Advanced'} · {t.customHeaders} ({profile.headers.length})
          </button>
        </h3>
        <button ref={addHeaderButton} className="settings-secondary-action" type="button" onClick={addHeader}>{t.addAiHeader}</button>
      </div>
      <div id={headersId} className="ai-headers__rows" hidden={!headersOpen}>
        {!profile.headers.length && <p>{zh ? '仅在服务要求额外请求头时添加。' : 'Only add headers your service requires.'}</p>}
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

    {testState.status === 'idle' && <p className="translation-delete-hint">
      {zh ? '测试连接会发送“Hello”，并显示模型的翻译结果。' : 'The connection test sends “Hello” and previews the model’s translation.'}
    </p>}
    {testState.status === 'testing' && <div className="translation-test-result" role="status" aria-live="polite">{t.testingConnection}</div>}
    {testState.status === 'success' && <div className="translation-test-result translation-test-result--success" role="status" aria-live="polite">
      <div>
        {t.connectionSucceeded(testState.latencyMs)}
        {testState.sample && <div className="ai-translation-preview">
          <strong>{zh ? '翻译预览' : 'Translation preview'}</strong>
          <span>Hello → <bdi>{testState.sample}</bdi></span>
        </div>}
      </div>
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
      className="settings-dialog"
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
