import { describe, expect, it } from 'vitest';
import { messages, resolveLocale } from './messages';

describe('localization messages', () => {
  it('resolves system Chinese and all other system languages to the supported locales', () => {
    expect(resolveLocale('system', 'zh-CN')).toBe('zh-CN');
    expect(resolveLocale('system', 'zh-TW')).toBe('zh-CN');
    expect(resolveLocale('system', 'ZH-hans')).toBe('zh-CN');
    expect(resolveLocale('system', 'en-US')).toBe('en');
    expect(resolveLocale('system', 'fr-FR')).toBe('en');
    expect(resolveLocale('en', 'zh-CN')).toBe('en');
    expect(resolveLocale('zh-CN', 'en-US')).toBe('zh-CN');
  });

  it('keeps Chinese and English dictionaries structurally identical', () => {
    expect(Object.keys(messages.en).sort()).toEqual(Object.keys(messages['zh-CN']).sort());
    expect(Object.keys(messages.en.syncStatus).sort()).toEqual(Object.keys(messages['zh-CN'].syncStatus).sort());
  });

  it('provides the approved bilingual category labels and actions', () => {
    expect(messages['zh-CN']).toMatchObject({
      settingsCategories: '设置分类',
      generalSettings: '常规',
      generalSettingsDescription: '应用语言与基础偏好',
      networkSettingsDescription: '配置 Octopus 的外部连接方式',
      downloadSettings: '下载设置',
      downloadSettingsUnsavedName: '下载',
      downloadSettingsDescription: '设置新下载任务的默认保存位置',
      downloadDirectory: '默认下载位置',
      chooseDownloadDirectory: '选择文件夹',
      openDownloadDirectory: '打开',
      openDownloadDirectoryFailed: '无法打开下载文件夹，请重试。',
      downloadDirectoryRestartNotice: '修改仅影响新的下载任务。重启后，未完成的下载任务仍从原保存位置继续。',
      downloadSources: '下载源',
      downloadSourcesDescription: '按顺序管理下载镜像',
      translationSettingsDescription: '在 AI 大模型和翻译接口之间选择，并管理当前配置',
      translationProviders: '翻译服务商',
      defaultTranslationProvider: '默认翻译服务',
      saveNetworkSettings: '保存网络设置',
      saveDownloadSettings: '保存下载设置',
      saveDownloadSources: '保存下载源设置',
      saveTranslationSettings: '保存翻译设置',
      saveAndSwitch: '保存并切换',
      discardChanges: '放弃修改',
    });
    expect(messages.en).toMatchObject({
      settingsCategories: 'Settings categories',
      generalSettings: 'General',
      generalSettingsDescription: 'Language and basic preferences',
      networkSettingsDescription: 'Configure how Octopus connects externally',
      downloadSettings: 'Downloads',
      downloadSettingsUnsavedName: 'Downloads',
      downloadSettingsDescription: 'Choose where new downloads are saved by default',
      downloadDirectory: 'Default download location',
      chooseDownloadDirectory: 'Choose folder',
      openDownloadDirectory: 'Open',
      openDownloadDirectoryFailed: 'Could not open the download folder. Try again.',
      downloadDirectoryRestartNotice: 'Changes apply to new downloads only. After restart, incomplete downloads continue from their original save location.',
      downloadSources: 'Download sources',
      downloadSourcesDescription: 'Manage download mirrors in order',
      translationSettingsDescription: 'Choose between AI models and translation APIs, then manage the current configuration',
      translationProviders: 'Translation providers',
      defaultTranslationProvider: 'Default translation provider',
      saveNetworkSettings: 'Save network settings',
      saveDownloadSettings: 'Save download settings',
      saveDownloadSources: 'Save download sources',
      saveTranslationSettings: 'Save translation settings',
      saveAndSwitch: 'Save and switch',
      discardChanges: 'Discard changes',
    });
  });

  it('provides the approved bilingual AI translation workbench copy', () => {
    expect(messages['zh-CN']).toMatchObject({
      translationMode: '翻译方式',
      aiTranslationMode: 'AI 大模型',
      providerTranslationMode: '翻译接口',
      addAiProfile: '添加配置',
      addFirstAiProfile: '添加第一个配置',
      testConnection: '测试连接',
      useThisConfiguration: '设为当前使用',
      deleteConfiguration: '删除配置',
      backToConfigurations: '返回配置列表',
      manageAiConfigurations: '管理 AI 配置',
      backToProviderConfigurations: '返回翻译接口配置',
      activeAiProfileRequired: '请添加一个 AI 配置，或将现有配置设为当前使用。',
    });
    expect(messages.en).toMatchObject({
      translationMode: 'Translation method',
      aiTranslationMode: 'AI models',
      providerTranslationMode: 'Translation API',
      addAiProfile: 'Add configuration',
      addFirstAiProfile: 'Add first configuration',
      testConnection: 'Test connection',
      useThisConfiguration: 'Use this configuration',
      deleteConfiguration: 'Delete configuration',
      backToConfigurations: 'Back to configurations',
      manageAiConfigurations: 'Manage AI configurations',
      backToProviderConfigurations: 'Back to Translation API configurations',
      activeAiProfileRequired: 'Add an AI configuration or choose one as the current configuration.',
    });
    expect(messages.en.removeAiHeader('X-Workspace')).toBe('Remove header X-Workspace');
    expect(messages['zh-CN'].removeAiHeader('X-Workspace')).toBe('删除 Header X-Workspace');
    expect(messages.en.deleteAiProfileTitle('Company proxy')).toBe('Delete Company proxy?');
    expect(messages['zh-CN'].deleteAiProfileTitle('公司代理')).toBe('删除公司代理？');
  });

  it('provides distinct actionable bilingual network, HTTP, timeout, and invalid-response messages', () => {
    expect(messages['zh-CN']).toMatchObject({
      testNetwork: '无法连接到服务。请检查网络和 Base URL，然后重试。',
      testHttp: '服务返回了意外的 HTTP 状态。请检查 Base URL 和模型，然后重试。',
      testTimeout: '连接超时，请检查网络或服务地址。',
      testProviderFailed: '服务返回了无效响应，请重试。',
    });
    expect(messages.en).toMatchObject({
      testNetwork: 'Could not reach the service. Check the network and Base URL, then try again.',
      testHttp: 'The service returned an unexpected HTTP status. Check the Base URL and model, then try again.',
      testTimeout: 'The connection timed out. Check the network and Base URL.',
      testProviderFailed: 'The service returned an invalid response. Try again.',
    });
  });

  it('renders the approved bilingual unsaved-category dialog and accessibility copy', () => {
    expect(messages['zh-CN'].unsavedCategoryTitle('网络')).toBe('保存网络设置？');
    expect(messages.en.unsavedCategoryTitle('Network')).toBe('Save Network settings?');
    expect(messages['zh-CN'].unsavedCategoryTitle(messages['zh-CN'].downloadSettingsUnsavedName)).toBe('保存下载设置？');
    expect(messages.en.unsavedCategoryTitle(messages.en.downloadSettingsUnsavedName)).toBe('Save Downloads settings?');
    expect(messages['zh-CN'].unsavedCategoryDescription('网络', '下载源')).toBe(
      '网络存在未保存的修改。切换到下载源前，请保存或放弃这些修改。',
    );
    expect(messages.en.unsavedCategoryDescription('Network', 'Download sources')).toBe(
      'Network has unsaved changes. Save or discard them before switching to Download sources.',
    );
    expect(messages['zh-CN'].editMirror(2, '主镜像')).toBe('编辑镜像 2：主镜像');
    expect(messages.en.editMirror(2, 'Primary')).toBe('Edit mirror 2: Primary');
    expect(messages['zh-CN'].unsavedCategoryStatus('翻译')).toBe('翻译有未保存的修改');
    expect(messages.en.unsavedCategoryStatus('Translation')).toBe('Translation has unsaved changes');
  });

  it('provides the fixed chrome and interpolated messages required by later UI tasks', () => {
    expect(messages['zh-CN']).toMatchObject({
      settings: '设置',
      projectNavigation: '项目导航',
      releaseTimeline: 'Release timeline',
      releaseReader: 'Release reader',
      addProject: '添加项目',
      createGroup: '新建分组',
      emptyReleaseNotes: '该版本没有发布说明',
      retranslate: '重新翻译',
    });
    expect(messages.en).toMatchObject({
      settings: 'Settings',
      projectNavigation: 'Project navigation',
      releaseTimeline: 'Release timeline',
      releaseReader: 'Release reader',
      addProject: 'Add project',
      createGroup: 'New group',
      emptyReleaseNotes: 'This release has no notes.',
      retranslate: 'Retranslate',
    });
    expect(messages['zh-CN'].versionCount('1,234')).toBe('1,234 个版本');
    expect(messages.en.versionCount('1,234')).toBe('1,234 versions');
    expect(messages.en.recognizedRepository('GitHub', 'octopus/repo')).toBe('Recognized: GitHub octopus/repo');
    expect(messages['zh-CN'].downloadNavigationLabel('3')).toBe('下载，3 个活动下载');
    expect(messages.en.downloadNavigationLabel('3')).toBe('Downloads, 3 active downloads');
    expect(messages['zh-CN'].noDownloadsForFilter).toBe('当前筛选条件下没有下载任务');
    expect(messages.en.noDownloadsForFilter).toBe('No downloads match this filter');
    expect(messages['zh-CN'].downloadDirectoryLoadFailed).toBe('无法加载下载目录');
    expect(messages.en.downloadDirectoryLoadFailed).toBe('Could not load the download directory');
  });

  it('provides approved bilingual repository sync cancellation copy', () => {
    expect(messages['zh-CN']).toMatchObject({
      cancelSync: '取消同步',
      cancelingSync: '正在取消同步…',
      cancelSyncTitle: '确认取消同步？',
      cancelSyncDescription: '将停止本次同步，已有版本数据和上次同步时间不会改变。',
      cancelSyncFailed: '取消同步失败，请重试。',
      continueSync: '继续同步',
    });
    expect(messages.en).toMatchObject({
      cancelSync: 'Cancel sync',
      cancelingSync: 'Canceling sync…',
      cancelSyncTitle: 'Cancel this sync?',
      cancelSyncDescription: 'This sync will stop. Existing releases and the last synced time will not change.',
      cancelSyncFailed: 'Could not cancel sync. Try again.',
      continueSync: 'Continue syncing',
    });
  });

  it('preserves API, provider, Owner, and Repo terminology in localized settings and repository labels', () => {
    expect.soft(messages['zh-CN'].providerCredential('libretranslate')).toContain('LibreTranslate API');
    expect.soft(messages['zh-CN'].providerCredential('google')).toContain('Google API');
    expect.soft(messages['zh-CN'].repositoryHelp).toContain('Owner');
    expect.soft(messages['zh-CN'].repositoryHelp).toContain('Repo');
    expect.soft(messages['zh-CN'].chooseGroupAndRepository).toContain('Owner');
    expect.soft(messages['zh-CN'].chooseGroupAndRepository).toContain('Repo');
  });
});
