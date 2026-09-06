import { open } from '@tauri-apps/plugin-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import {
  buildAiTestRequest,
  getSettings,
  openDownloadFolder,
  saveDownloadSettings,
  saveMirrorSettings,
  saveNetworkSettings,
  saveTranslationSettings,
  testAiTranslation,
} from '../../lib/commands';
import type { Settings, TranslationProviderId } from '../../models/settings';
import { DownloadSettingsPanel } from './DownloadSettingsPanel';
import { AboutSettingsPanel } from './AboutSettingsPanel';
import { GeneralSettingsPanel } from './GeneralSettingsPanel';
import { MirrorSettingsPanel } from './MirrorSettingsPanel';
import { NetworkSettingsPanel } from './NetworkSettingsPanel';
import { SettingsCategoryNav } from './SettingsCategoryNav';
import {
  buildDownloadRequest,
  buildMirrorRequest,
  buildNetworkRequest,
  buildTranslationRequest,
  createSettingsDraft,
  isCategoryDirty,
  isPersistedSettingsCategory,
  reconcileCategorySaveSuccess,
  resetCategoryDraft,
  type PersistedSettingsCategory,
  type SettingsCategory,
  type SettingsDraft,
} from './settingsDraft';
import { TranslationSettingsPanel } from './TranslationSettingsPanel';
import {
  validateTranslationDraft,
  type TranslationValidationIssue,
} from './translationValidation';
import { UnsavedSettingsDialog } from './UnsavedSettingsDialog';

export type CategorySaveState = {
  status: 'idle' | 'saving' | 'saved' | 'error';
  errorMessage: string | null;
};

const initialSaveStates: Record<PersistedSettingsCategory, CategorySaveState> = {
  network: { status: 'idle', errorMessage: null },
  downloads: { status: 'idle', errorMessage: null },
  mirrors: { status: 'idle', errorMessage: null },
  translation: { status: 'idle', errorMessage: null },
};

function loadErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return fallback;
}

function commandErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'code' in error && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return fallback;
}

export function SettingsPage({ initialCategory = 'general' }: { initialCategory?: SettingsCategory }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ queryKey: ['settings'], queryFn: getSettings });
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>(initialCategory);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [baseline, setBaseline] = useState<SettingsDraft | null>(null);
  const draftRef = useRef<SettingsDraft | null>(null);
  const baselineRef = useRef<SettingsDraft | null>(null);
  const [pendingCategory, setPendingCategory] = useState<SettingsCategory | null>(null);
  const pendingTrigger = useRef<HTMLButtonElement | null>(null);
  const [saveStates, setSaveStates] = useState(initialSaveStates);
  const editRevisions = useRef<Record<PersistedSettingsCategory, number>>({ network: 0, downloads: 0, mirrors: 0, translation: 0 });
  const [proxyError, setProxyError] = useState(false);
  const [downloadFolderError, setDownloadFolderError] = useState<string | null>(null);
  const [translationErrors, setTranslationErrors] = useState<TranslationValidationIssue[]>([]);
  const [viewedAiProfileId, setViewedAiProfileId] = useState<string | null>(null);
  const [viewedProviderId, setViewedProviderId] = useState<TranslationProviderId | null>(null);
  const proxyInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!settingsQuery.data || draftRef.current) return;
    const loaded = createSettingsDraft(settingsQuery.data);
    draftRef.current = loaded;
    baselineRef.current = loaded;
    setDraft(loaded);
    setBaseline(loaded);
    setViewedAiProfileId(loaded.translation.activeAiProfileId);
    setViewedProviderId(loaded.translation.activeProviderId);
  }, [settingsQuery.data]);


  const saving = Object.values(saveStates).some((state) => state.status === 'saving');

  const editCategory = (category: PersistedSettingsCategory, update: (current: SettingsDraft) => SettingsDraft) => {
    editRevisions.current[category] += 1;
    setSaveStates((current) => current[category].status === 'saving'
      ? current
      : { ...current, [category]: { status: 'idle', errorMessage: null } });
    setDraft((current) => {
      if (!current) return current;
      const next = update(current);
      draftRef.current = next;
      return next;
    });
  };

  const closeDialogAndRestoreFocus = () => {
    const trigger = pendingTrigger.current;
    setPendingCategory(null);
    pendingTrigger.current = null;
    window.setTimeout(() => trigger?.focus(), 0);
  };

  const applySaveSuccess = async (
    category: PersistedSettingsCategory,
    submitted: SettingsDraft,
    submittedRevision: number,
    canonical: Settings,
    target: SettingsCategory | null,
  ) => {
    queryClient.setQueryData(['settings'], canonical);

    const current = draftRef.current ?? submitted;
    const reconciled = reconcileCategorySaveSuccess(category, current, submitted, canonical);
    draftRef.current = reconciled.draft;
    baselineRef.current = reconciled.baseline;
    setDraft(reconciled.draft);
    setBaseline(reconciled.baseline);

    if (category === 'mirrors') {
      await queryClient.invalidateQueries({ queryKey: ['releases'] }, { throwOnError: true });
    }

    const unchanged = editRevisions.current[category] === submittedRevision;
    setSaveStates((states) => ({
      ...states,
      [category]: unchanged
        ? { status: 'saved', errorMessage: null }
        : { status: 'idle', errorMessage: null },
    }));
    if (target) {
      const trigger = pendingTrigger.current;
      if (unchanged) setActiveCategory(target);
      setPendingCategory(null);
      pendingTrigger.current = null;
      window.setTimeout(() => trigger?.focus(), 0);
    }
  };

  const saveCategory = async (category: PersistedSettingsCategory, target: SettingsCategory | null = null) => {
    const submitted = draftRef.current;
    if (!submitted || saving) return;
    if (category === 'network') {
      const trimmed = submitted.proxyUrl.trim();
      let valid = !trimmed;
      if (trimmed) {
        try {
          const parsed = new URL(trimmed);
          valid = (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
        } catch {
          valid = false;
        }
      }
      if (!valid) {
        setProxyError(true);
        if (target) {
          setPendingCategory(null);
          pendingTrigger.current = null;
        }
        window.setTimeout(() => proxyInput.current?.focus(), 0);
        return;
      }
      setProxyError(false);
    }
    if (category === 'translation') {
      const issues = validateTranslationDraft(submitted.translation);
      setTranslationErrors(issues);
      if (issues.length) {
        const first = issues[0];
        if (first.kind === 'ai') {
          setViewedAiProfileId(first.profileId);
        } else {
          setViewedProviderId(first.providerId);
        }
        if (target) {
          setPendingCategory(null);
          pendingTrigger.current = null;
        }
        window.setTimeout(() => document.getElementById(first.controlId)?.focus(), 0);
        return;
      }
    }

    const submittedRevision = editRevisions.current[category];
    setSaveStates((current) => ({ ...current, [category]: { status: 'saving', errorMessage: null } }));
    try {
      const canonical = category === 'network'
        ? await saveNetworkSettings(buildNetworkRequest(submitted))
        : category === 'downloads'
          ? await saveDownloadSettings(buildDownloadRequest(submitted))
          : category === 'mirrors'
            ? await saveMirrorSettings(buildMirrorRequest(submitted))
            : await saveTranslationSettings(buildTranslationRequest(submitted));
      await applySaveSuccess(category, submitted, submittedRevision, canonical, target);
    } catch (error) {
      setSaveStates((current) => ({
        ...current,
        [category]: { status: 'error', errorMessage: commandErrorMessage(error, t.settingsSaveFailed) },
      }));
      if (target) closeDialogAndRestoreFocus();
    }
  };

  const chooseDownloadDirectory = async () => {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected !== 'string') return;
    editCategory('downloads', (current) => ({ ...current, downloadDirectory: selected }));
  };

  const openConfiguredDownloadDirectory = async () => {
    setDownloadFolderError(null);
    try {
      await openDownloadFolder(null);
    } catch {
      setDownloadFolderError(t.openDownloadDirectoryFailed);
    }
  };

  const selectCategory = (category: SettingsCategory, trigger: HTMLButtonElement) => {
    if (category === activeCategory || saving) return;
    if (draft && baseline && isCategoryDirty(activeCategory, draft, baseline)) {
      setPendingCategory(category);
      pendingTrigger.current = trigger;
      return;
    }
    setActiveCategory(category);
  };

  const discardAndSwitch = () => {
    if (!pendingCategory || !draftRef.current || !baselineRef.current) return;
    const target = pendingCategory;
    const trigger = pendingTrigger.current;
    if (activeCategory === 'network') setProxyError(false);
    const next = resetCategoryDraft(activeCategory, draftRef.current, baselineRef.current);
    if (activeCategory === 'translation') {
      setTranslationErrors([]);
      const restored = next.translation;
      const restoredAiProfileId = restored.activeAiProfileId
        && restored.aiProfiles.some((profile) => profile.id === restored.activeAiProfileId)
        ? restored.activeAiProfileId
        : restored.aiProfiles[0]?.id ?? null;
      const restoredProviderId = restored.providers.some((provider) => provider.providerId === restored.activeProviderId)
        ? restored.activeProviderId
        : restored.providers[0]?.providerId ?? 'libretranslate';
      setViewedAiProfileId(restoredAiProfileId);
      setViewedProviderId(restoredProviderId);
    }
    draftRef.current = next;
    setDraft(next);
    if (isPersistedSettingsCategory(activeCategory)) {
      setSaveStates((current) => ({ ...current, [activeCategory]: { status: 'idle', errorMessage: null } }));
    }
    setActiveCategory(target);
    setPendingCategory(null);
    pendingTrigger.current = null;
    window.setTimeout(() => trigger?.focus(), 0);
  };

  const categoryErrors: Partial<Record<PersistedSettingsCategory, string | null>> = {
    network: saveStates.network.errorMessage,
    downloads: saveStates.downloads.errorMessage,
    mirrors: saveStates.mirrors.errorMessage,
    translation: saveStates.translation.errorMessage,
  };

  return <main className="settings-page">
    <SettingsCategoryNav active={activeCategory} disabled={saving} errors={categoryErrors} onSelect={selectCategory} />
    <div className="settings-detail">
      {activeCategory !== 'about' && settingsQuery.isPending && <div className="settings-feedback" role="status" aria-label={t.loadingSettings}>{t.loadingSettings}</div>}
      {activeCategory !== 'about' && settingsQuery.isError && <div className="settings-feedback settings-feedback--error" role="alert">
        <span>{loadErrorMessage(settingsQuery.error, t.settingsLoadFailed)}</span>
        <button className="settings-retry" type="button" disabled={settingsQuery.isFetching} onClick={() => void settingsQuery.refetch()}>
          {settingsQuery.isFetching ? t.loadingSettings : t.retry}
        </button>
      </div>}
      {activeCategory === 'general' && <GeneralSettingsPanel />}
      {activeCategory === 'about' && <AboutSettingsPanel />}
      {draft && baseline && activeCategory === 'network' && <NetworkSettingsPanel
        value={draft.proxyUrl}
        error={proxyError}
        inputRef={proxyInput}
        onChange={(value) => { setProxyError(false); editCategory('network', (current) => ({ ...current, proxyUrl: value })); }}
        onSave={() => void saveCategory('network')}
        dirty={isCategoryDirty('network', draft, baseline)}
        saving={saveStates.network.status === 'saving'}
        status={saveStates.network.status}
        errorMessage={saveStates.network.errorMessage}
      />}
      {draft && baseline && activeCategory === 'downloads' && <DownloadSettingsPanel
        value={draft.downloadDirectory}
        onChoose={() => void chooseDownloadDirectory()}
        onOpen={() => void openConfiguredDownloadDirectory()}
        onSave={() => void saveCategory('downloads')}
        dirty={isCategoryDirty('downloads', draft, baseline)}
        saving={saveStates.downloads.status === 'saving'}
        status={saveStates.downloads.status}
        errorMessage={saveStates.downloads.errorMessage}
        actionError={downloadFolderError}
      />}
      {draft && baseline && activeCategory === 'mirrors' && <MirrorSettingsPanel
        value={draft.mirrors}
        onChange={(mirrors) => editCategory('mirrors', (current) => ({ ...current, mirrors }))}
        onSave={() => void saveCategory('mirrors')}
        dirty={isCategoryDirty('mirrors', draft, baseline)}
        saving={saveStates.mirrors.status === 'saving'}
        status={saveStates.mirrors.status}
        errorMessage={saveStates.mirrors.errorMessage}
      />}
      {draft && baseline && activeCategory === 'translation' && <TranslationSettingsPanel
        value={draft.translation}
        viewedAiProfileId={viewedAiProfileId}
        viewedProviderId={viewedProviderId ?? draft.translation.activeProviderId}
        onChange={(translation) => editCategory('translation', (current) => ({ ...current, translation }))}
        onViewedAiProfileChange={setViewedAiProfileId}
        onViewedProviderChange={setViewedProviderId}
        onTestAiProfile={(profileId) => testAiTranslation(buildAiTestRequest(draftRef.current ?? draft, profileId))}
        errors={translationErrors}
        onErrorsChange={setTranslationErrors}
        onSave={() => void saveCategory('translation')}
        dirty={isCategoryDirty('translation', draft, baseline)}
        saving={saveStates.translation.status === 'saving'}
        status={saveStates.translation.status}
        errorMessage={saveStates.translation.errorMessage}
      />}
    </div>
    {pendingCategory && <UnsavedSettingsDialog
      current={activeCategory}
      target={pendingCategory}
      saving={isPersistedSettingsCategory(activeCategory) && saveStates[activeCategory].status === 'saving'}
      onSaveAndSwitch={() => { if (isPersistedSettingsCategory(activeCategory)) void saveCategory(activeCategory, pendingCategory); }}
      onDiscard={discardAndSwitch}
      onCancel={closeDialogAndRestoreFocus}
    />}
  </main>;
}
