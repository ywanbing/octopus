import type { SyncStatus } from '../models/release';

export type Locale = 'zh-CN' | 'en';
export type LocaleMode = 'system' | Locale;

export type MessageDictionary = {
  mainMenu: string;
  downloads: string;
  downloadNavigationLabel(count: string): string;
  downloadPageDescription: string;
  changeDownloadLocation: string;
  openDownloadsFolder: string;
  downloadFilterAll(count: string): string;
  downloadFilterActive(count: string): string;
  downloadFilterCompleted(count: string): string;
  downloadFilterFailed(count: string): string;
  currentDownloadSpeed: string;
  downloadStatusUpdates: string;
  downloadStatus: Record<'queued' | 'downloading' | 'paused' | 'completed' | 'failed' | 'canceled' | 'interrupted', string>;
  downloadSourceLabel: string;
  downloadAddressLabel: string;
  downloadDestinationLabel: string;
  pauseDownload: string;
  resumeDownload: string;
  retryDownload: string;
  openTaskFolder: string;
  downloadErrorRecovery: string;
  downloadRangeRestarted: string;
  downloadActionFailed: string;
  loadingDownloads: string;
  downloadListLoadFailed: string;
  downloadListLoadFailedDescription: string;
  noDownloads: string;
  noDownloadsDescription: string;
  noDownloadsForFilter: string;
  downloadDirectoryLoadFailed: string;
  downloadDirectoryUnavailable: string;
  projects: string;
  settings: string;
  settingsCategories: string;
  generalSettings: string;
  aboutSettings: string;
  appVersion: string;
  projectHomepage: string;
  loadingAppVersion: string;
  appVersionLoadFailed: string;
  copyVersionInfo: string;
  versionInfoCopied: string;
  versionInfoCopyFailed: string;
  generalSettingsDescription: string;
  networkSettingsDescription: string;
  downloadSettings: string;
  downloadSettingsUnsavedName: string;
  downloadSettingsDescription: string;
  downloadDirectory: string;
  chooseDownloadDirectory: string;
  openDownloadDirectory: string;
  openDownloadDirectoryFailed: string;
  downloadDirectoryRestartNotice: string;
  downloadSources: string;
  downloadSourcesDescription: string;
  translationSettingsDescription: string;
  translationProviders: string;
  defaultTranslationProvider: string;
  saveNetworkSettings: string;
  saveDownloadSettings: string;
  saveDownloadSources: string;
  saveTranslationSettings: string;
  saveAndSwitch: string;
  discardChanges: string;
  unsavedCategoryTitle(name: string): string;
  unsavedCategoryDescription(current: string, target: string): string;
  editMirror(index: number, name: string): string;
  unsavedCategoryStatus(name: string): string;
  workspace: string;
  addProject: string;
  createGroup: string;
  searchProjects: string;
  defaultGroup: string;
  releases: string;
  syncNow: string;
  cancelSync: string;
  cancelingSync: string;
  cancelSyncTitle: string;
  cancelSyncDescription: string;
  cancelSyncFailed: string;
  continueSync: string;
  neverSynced: string;
  language: string;
  languageDescription: string;
  languageSystem: string;
  languageChinese: string;
  languageEnglish: string;
  loadingSettings: string;
  settingsLoadFailed: string;
  settingsSaveFailed: string;
  networkSettings: string;
  proxyUrl: string;
  proxyUrlInvalid: string;
  mirrorDirectConnection: string;
  downloadMirrors: string;
  mirrorName(index: number): string;
  mirrorUrlTemplate(index: number): string;
  mirrorEnabled(index: number): string;
  addMirror: string;
  removeMirror(index: number): string;
  moveMirrorUp(index: number): string;
  moveMirrorDown(index: number): string;
  translationSettings: string;
  activeTranslationProvider: string;
  providerEndpoint(provider: string): string;
  providerAppId(provider: string): string;
  providerProjectId(provider: string): string;
  providerRegion(provider: string): string;
  providerCredential(provider: string): string;
  providerFieldRequired: string;
  credentialConfigured: string;
  credentialMissing: string;
  credentialUnavailable: string;
  clearSavedCredential(provider: string): string;
  savingSettings: string;
  settingsSaved: string;
  translationMode: string;
  aiTranslationMode: string;
  providerTranslationMode: string;
  aiConfigurations: string;
  translationApis: string;
  addAiProfile: string;
  addFirstAiProfile: string;
  aiEmptyTitle: string;
  aiEmptyDescription: string;
  unnamedAiProfile: string;
  currentConfiguration: string;
  manageAiConfigurations: string;
  backToProviderConfigurations: string;
  backToConfigurations: string;
  useThisConfiguration: string;
  aiProfileName: string;
  aiModelName: string;
  aiBaseUrl: string;
  aiApiKey: string;
  clearSavedAiApiKey: string;
  customHeaders: string;
  addAiHeader: string;
  aiHeaderName(index: number): string;
  aiHeaderValue(index: number): string;
  removeAiHeader(name: string): string;
  clearSavedAiHeader(index: number): string;
  deleteConfiguration: string;
  activeProfileDeleteHelp: string;
  deleteAiProfileTitle(name: string): string;
  deleteAiProfileDescription(name: string): string;
  delete: string;
  testConnection: string;
  testingConnection: string;
  retryConnectionTest: string;
  connectionSucceeded(latencyMs: number): string;
  testAuthenticationFailed: string;
  testNotFound: string;
  testRateLimited: string;
  testTimeout: string;
  testNetwork: string;
  testHttp: string;
  testProviderFailed: string;
  testInvalidRequest: string;
  activeAiProfileRequired: string;
  aiProfileNameRequired: string;
  aiProfileNameDuplicate: string;
  aiBaseUrlRequired: string;
  aiBaseUrlInvalid: string;
  aiModelRequired: string;
  aiHeaderNameRequired: string;
  aiHeaderValueRequired: string;
  aiHeaderNameInvalid: string;
  aiHeaderNameDuplicate: string;
  aiHeaderNameReserved: string;
  projectNavigation: string;
  projectOwnerAvatar(owner: string): string;
  emptyGroup: string;
  projectReleaseContent: string;
  selectProject: string;
  selectProjectDescription: string;
  loadingProjects: string;
  projectLoadFailed: string;
  projectLoadFailedDescription: string;
  defaultGroupCreateFailed: string;
  defaultGroupCreateFailedDescription: string;
  loadingReleases: string;
  releasesLoadFailed: string;
  releasesLoadFailedDescription: string;
  retry: string;
  releaseTimeline: string;
  releaseReader: string;
  noReleases: string;
  releasesAfterSync: string;
  readerAfterSync: string;
  syncFailed: string;
  tryAgainLater: string;
  prerelease: string;
  translationReady: string;
  translationNotConfigured: string;
  translationUnavailable: string;
  translateToChinese: string;
  translatingToChinese: string;
  viewTranslation: string;
  viewOriginal: string;
  retranslate: string;
  translatedContent: string;
  translationSourceChanged: string;
  translationFailedRecovery: string;
  releaseNotes: string;
  viewOriginalRelease: string;
  openExternalLinkFailed: string;
  originalContent: string;
  assets: string;
  unknownSize: string;
  unknownDownloadCount: string;
  noAssets: string;
  emptyReleaseNotes: string;
  originalDownloadSource: string;
  downloadStarting: string;
  downloadQueued: string;
  downloadFailed: string;
  downloadFrom(filename: string, source: string): string;
  addProjectLoading: string;
  group: string;
  source: string;
  repositoryUrl: string;
  repositoryHelp: string;
  chooseGroupAndRepository: string;
  addFailed: string;
  cancel: string;
  addAndSync: string;
  groupName: string;
  groupNameRequired: string;
  groupAlreadyExists: string;
  confirm: string;
  syncStatus: Record<SyncStatus, string>;
  lastSynced(value: string): string;
  versionCount(value: string): string;
  recognizedRepository(source: string, repository: string): string;
  downloadCount(value: string): string;
};

export const messages: Record<Locale, MessageDictionary> = {
  'zh-CN': {
    mainMenu: '主菜单',
    projects: '项目',
    settings: '设置',
    downloads: '下载',
    downloadNavigationLabel: (count) => `下载，${count} 个活动下载`,
    downloadPageDescription: '管理 Release 文件下载、进度与历史记录',
    changeDownloadLocation: '修改位置',
    openDownloadsFolder: '打开下载文件夹',
    downloadFilterAll: (count) => `全部 ${count}`,
    downloadFilterActive: (count) => `进行中 ${count}`,
    downloadFilterCompleted: (count) => `已完成 ${count}`,
    downloadFilterFailed: (count) => `失败与取消 ${count}`,
    currentDownloadSpeed: '当前速度',
    downloadStatusUpdates: '下载状态更新',
    downloadStatus: {
      queued: '排队中',
      downloading: '下载中',
      paused: '已暂停',
      completed: '已完成',
      failed: '下载失败',
      canceled: '已取消',
      interrupted: '已中断',
    },
    downloadSourceLabel: '下载源',
    downloadAddressLabel: '地址',
    downloadDestinationLabel: '保存到',
    pauseDownload: '暂停',
    resumeDownload: '继续',
    retryDownload: '重新下载',
    openTaskFolder: '打开文件夹',
    downloadErrorRecovery: '请重新下载，或在项目页选择其他下载源。',
    downloadRangeRestarted: '服务器不支持断点续传，下载已从头重新开始。',
    downloadActionFailed: '下载操作失败，请重试。',
    loadingDownloads: '正在加载下载任务',
    downloadListLoadFailed: '下载任务加载失败',
    downloadListLoadFailedDescription: '无法读取下载任务，请重试。',
    noDownloads: '暂无下载任务',
    noDownloadsDescription: '从项目 Release 文件中选择下载源后，任务会显示在这里。',
    noDownloadsForFilter: '当前筛选条件下没有下载任务',
    downloadDirectoryLoadFailed: '无法加载下载目录',
    downloadDirectoryUnavailable: '默认下载目录不可用',
    settingsCategories: '设置分类',
    generalSettings: '常规',
    aboutSettings: '关于',
    appVersion: '当前版本',
    projectHomepage: '项目主页',
    loadingAppVersion: '正在读取版本…',
    appVersionLoadFailed: '无法读取版本信息。',
    copyVersionInfo: '复制版本信息',
    versionInfoCopied: '已复制版本信息',
    versionInfoCopyFailed: '复制失败，请选中版本文本手动复制。',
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
    unsavedCategoryTitle: (name) => `保存${name}设置？`,
    unsavedCategoryDescription: (current, target) => `${current}存在未保存的修改。切换到${target}前，请保存或放弃这些修改。`,
    editMirror: (index, name) => `编辑镜像 ${index}：${name}`,
    unsavedCategoryStatus: (name) => `${name}有未保存的修改`,
    workspace: '工作区',
    addProject: '添加项目',
    createGroup: '新建分组',
    searchProjects: '搜索项目',
    defaultGroup: '默认',
    releases: 'Release',
    syncNow: '立即同步',
    cancelSync: '取消同步',
    cancelingSync: '正在取消同步…',
    cancelSyncTitle: '确认取消同步？',
    cancelSyncDescription: '将停止本次同步，已有版本数据和上次同步时间不会改变。',
    cancelSyncFailed: '取消同步失败，请重试。',
    continueSync: '继续同步',
    neverSynced: '未同步',
    language: '语言',
    languageDescription: '选择 Octopus 的界面语言',
    languageSystem: '系统默认',
    languageChinese: '中文',
    languageEnglish: 'English',
    loadingSettings: '正在加载设置',
    settingsLoadFailed: '无法加载设置',
    settingsSaveFailed: '无法保存设置，请重试。',
    networkSettings: '网络',
    proxyUrl: '代理地址',
    proxyUrlInvalid: '代理地址必须是 http 或 https URL，且不能包含用户名或密码。',
    mirrorDirectConnection: '镜像始终直接连接，即使配置了代理。',
    downloadMirrors: '下载镜像',
    mirrorName: (index) => `镜像 ${index} 名称`,
    mirrorUrlTemplate: (index) => `镜像 ${index} URL 模板`,
    mirrorEnabled: (index) => `启用镜像 ${index}`,
    addMirror: '添加镜像',
    removeMirror: (index) => `删除镜像 ${index}`,
    moveMirrorUp: (index) => `上移镜像 ${index}`,
    moveMirrorDown: (index) => `下移镜像 ${index}`,
    translationSettings: '翻译',
    activeTranslationProvider: '当前翻译服务',
    providerEndpoint: (provider) => `${provider} 服务地址`,
    providerAppId: (provider) => `${provider} App ID`,
    providerProjectId: (provider) => `${provider} 项目 ID`,
    providerRegion: (provider) => `${provider} 区域`,
    providerCredential: (provider) => provider === 'libretranslate' ? 'LibreTranslate API 密钥' : provider === 'baidu' ? 'Baidu 密钥' : provider === 'google' ? 'Google API 密钥' : 'Microsoft 订阅密钥',
    providerFieldRequired: '此字段为必填项。',
    credentialConfigured: '凭据已配置',
    credentialMissing: '凭据未配置',
    credentialUnavailable: '无法读取凭据状态',
    clearSavedCredential: (provider) => `清除已保存的 ${provider} 凭据`,
    savingSettings: '正在保存设置',
    settingsSaved: '设置已保存',
    translationMode: '翻译方式',
    aiTranslationMode: 'AI 大模型',
    providerTranslationMode: '翻译接口',
    aiConfigurations: 'AI 配置',
    translationApis: '翻译接口',
    addAiProfile: '添加配置',
    addFirstAiProfile: '添加第一个配置',
    aiEmptyTitle: '尚未配置 AI 模型',
    aiEmptyDescription: '连接一个 OpenAI 兼容模型，以使用 AI 翻译。',
    unnamedAiProfile: '未命名模型',
    currentConfiguration: '当前使用',
    manageAiConfigurations: '管理 AI 配置',
    backToProviderConfigurations: '返回翻译接口配置',
    backToConfigurations: '返回配置列表',
    useThisConfiguration: '设为当前使用',
    aiProfileName: '配置名称',
    aiModelName: '模型名称',
    aiBaseUrl: 'Base URL',
    aiApiKey: 'API Key',
    clearSavedAiApiKey: '清除已保存的 API Key',
    customHeaders: '自定义 HTTP Header',
    addAiHeader: '添加 Header',
    aiHeaderName: (index) => `Header 名称 ${index}`,
    aiHeaderValue: (index) => `Header 值 ${index}`,
    removeAiHeader: (name) => `删除 Header ${name}`,
    clearSavedAiHeader: (index) => `清除 Header ${index} 已保存的值`,
    deleteConfiguration: '删除配置',
    activeProfileDeleteHelp: '请先选择其他配置或翻译接口，再删除当前使用的配置。',
    deleteAiProfileTitle: (name) => `删除${name}？`,
    deleteAiProfileDescription: (name) => `将删除 ${name} 及其自定义 Header。保存更改前可放弃此操作。`,
    delete: '删除',
    testConnection: '测试连接',
    testingConnection: '正在测试连接',
    retryConnectionTest: '重试连接测试',
    connectionSucceeded: (latencyMs) => `连接成功，模型响应正常（${latencyMs} ms）。`,
    testAuthenticationFailed: '认证失败。请检查 API Key 或 Authorization Header。',
    testNotFound: '未找到接口路径或模型。',
    testRateLimited: '请求受限，请稍后重试。',
    testTimeout: '连接超时，请检查网络或服务地址。',
    testNetwork: '无法连接到服务。请检查网络和 Base URL，然后重试。',
    testHttp: '服务返回了意外的 HTTP 状态。请检查 Base URL 和模型，然后重试。',
    testProviderFailed: '服务返回了无效响应，请重试。',
    testInvalidRequest: '当前配置无效，请修正标记的字段。',
    activeAiProfileRequired: '请添加一个 AI 配置，或将现有配置设为当前使用。',
    aiProfileNameRequired: '配置名称不能为空。',
    aiProfileNameDuplicate: '配置名称必须唯一。',
    aiBaseUrlRequired: 'Base URL 不能为空。',
    aiBaseUrlInvalid: 'Base URL 必须是完整的 http 或 https 地址，且不能包含用户名或密码。',
    aiModelRequired: '模型名称不能为空。',
    aiHeaderNameRequired: 'Header 名称不能为空。',
    aiHeaderValueRequired: 'Header 值不能为空。',
    aiHeaderNameInvalid: 'Header 名称必须符合 HTTP token 格式。',
    aiHeaderNameDuplicate: 'Header 名称不能重复。',
    aiHeaderNameReserved: 'Host、Content-Length 和 Content-Type 由客户端管理。',
    projectNavigation: '项目导航',
    projectOwnerAvatar: (owner) => `${owner} 的账号头像`,
    emptyGroup: '该分组暂无项目',
    projectReleaseContent: '项目版本内容',
    selectProject: '选择一个项目',
    selectProjectDescription: '左侧按分组选择项目后，这里会显示版本更新内容。',
    loadingProjects: '正在加载项目',
    projectLoadFailed: '项目加载失败',
    projectLoadFailedDescription: '无法读取项目分组，请重试。',
    defaultGroupCreateFailed: '默认分组创建失败',
    defaultGroupCreateFailedDescription: '无法创建默认分组，请重试。',
    loadingReleases: '正在加载版本',
    releasesLoadFailed: '版本加载失败',
    releasesLoadFailedDescription: '无法读取项目版本，请重试。',
    retry: '重试',
    releaseTimeline: 'Release timeline',
    releaseReader: 'Release reader',
    noReleases: '没有找到 Release 或 Tag',
    releasesAfterSync: '同步后将在这里显示版本。',
    readerAfterSync: '同步成功后会显示最新版本的原始更新内容。',
    syncFailed: '同步失败',
    tryAgainLater: '请稍后重试。',
    prerelease: '预发布',
    translationReady: '中文已翻译',
    translationNotConfigured: '中文未配置',
    translationUnavailable: '中文翻译未配置，请先在设置中配置翻译服务。',
    releaseNotes: 'Release notes',
    translateToChinese: '翻译为中文',
    translatingToChinese: '正在翻译为中文',
    viewTranslation: '查看译文',
    viewOriginal: '查看原文',
    retranslate: '重新翻译',
    translatedContent: '中文译文',
    translationSourceChanged: 'Release 已更改，请重新翻译。',
    translationFailedRecovery: '翻译失败，请重试。',
    viewOriginalRelease: '在浏览器中查看原始发布页',
    openExternalLinkFailed: '无法打开浏览器，请检查系统默认浏览器设置。',
    originalContent: '原始更新内容',
    assets: '附件',
    unknownSize: '未知大小',
    unknownDownloadCount: '下载数未知',
    noAssets: '没有附件',
    emptyReleaseNotes: '该版本没有发布说明',
    originalDownloadSource: '原始地址',
    downloadStarting: '正在加入下载…',
    downloadQueued: '已加入下载。',
    downloadFailed: '下载失败，请重试。',
    downloadFrom: (filename, source) => `从 ${source} 下载 ${filename}`,
    addProjectLoading: '正在创建默认分组，请稍候再添加项目。',
    group: '分组',
    source: '来源',
    repositoryUrl: '仓库地址',
    repositoryHelp: '可粘贴 GitHub/Gitee 仓库地址，或手动填写 Owner 与 Repo。',
    chooseGroupAndRepository: '请选择分组并填写仓库 Owner/Repo',
    addFailed: '添加失败',
    cancel: '取消',
    addAndSync: '添加并同步',
    groupName: '分组名称',
    groupNameRequired: '分组名称不能为空',
    groupAlreadyExists: '分组已存在',
    confirm: '确定',
    syncStatus: {
      ready: '已同步',
      syncing: '同步中',
      retrying: '同步重试中',
      blocked: '需要处理',
      failed: '同步失败',
      idle: '未同步',
    },
    lastSynced: (value) => `最近同步：${value}`,
    versionCount: (value) => `${value} 个版本`,
    recognizedRepository: (source, repository) => `已识别：${source} ${repository}`,
    downloadCount: (value) => `${value} 次下载`,
  },
  en: {
    mainMenu: 'Main menu',
    projects: 'Projects',
    settings: 'Settings',
    downloads: 'Downloads',
    downloadNavigationLabel: (count) => `Downloads, ${count} active downloads`,
    downloadPageDescription: 'Manage Release downloads, progress, and history',
    changeDownloadLocation: 'Change location',
    openDownloadsFolder: 'Open downloads folder',
    downloadFilterAll: (count) => `All ${count}`,
    downloadFilterActive: (count) => `Active ${count}`,
    downloadFilterCompleted: (count) => `Completed ${count}`,
    downloadFilterFailed: (count) => `Failed & canceled ${count}`,
    currentDownloadSpeed: 'Current speed',
    downloadStatusUpdates: 'Download status updates',
    downloadStatus: {
      queued: 'Queued',
      downloading: 'Downloading',
      paused: 'Paused',
      completed: 'Completed',
      failed: 'Download failed',
      canceled: 'Canceled',
      interrupted: 'Interrupted',
    },
    downloadSourceLabel: 'Source',
    downloadAddressLabel: 'Address',
    downloadDestinationLabel: 'Saved to',
    pauseDownload: 'Pause',
    resumeDownload: 'Resume',
    retryDownload: 'Download again',
    openTaskFolder: 'Open folder',
    downloadErrorRecovery: 'Download again, or choose another source from the project page.',
    downloadRangeRestarted: 'The server does not support resuming, so the download restarted from the beginning.',
    downloadActionFailed: 'The download action failed. Try again.',
    loadingDownloads: 'Loading downloads',
    downloadListLoadFailed: 'Could not load downloads',
    downloadListLoadFailedDescription: 'Could not read download tasks. Please try again.',
    noDownloads: 'No downloads yet',
    noDownloadsDescription: 'Choose a source for a Release file and its download will appear here.',
    noDownloadsForFilter: 'No downloads match this filter',
    downloadDirectoryLoadFailed: 'Could not load the download directory',
    downloadDirectoryUnavailable: 'Default download directory unavailable',
    settingsCategories: 'Settings categories',
    generalSettings: 'General',
    aboutSettings: 'About',
    appVersion: 'Current version',
    projectHomepage: 'Project homepage',
    loadingAppVersion: 'Loading version…',
    appVersionLoadFailed: 'Could not load version information.',
    copyVersionInfo: 'Copy version information',
    versionInfoCopied: 'Version information copied',
    versionInfoCopyFailed: 'Could not copy. Select the version text and copy it manually.',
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
    unsavedCategoryTitle: (name) => `Save ${name} settings?`,
    unsavedCategoryDescription: (current, target) => `${current} has unsaved changes. Save or discard them before switching to ${target}.`,
    editMirror: (index, name) => `Edit mirror ${index}: ${name}`,
    unsavedCategoryStatus: (name) => `${name} has unsaved changes`,
    workspace: 'Workspace',
    addProject: 'Add project',
    createGroup: 'New group',
    searchProjects: 'Search projects',
    defaultGroup: 'Default',
    releases: 'Releases',
    syncNow: 'Sync now',
    cancelSync: 'Cancel sync',
    cancelingSync: 'Canceling sync…',
    cancelSyncTitle: 'Cancel this sync?',
    cancelSyncDescription: 'This sync will stop. Existing releases and the last synced time will not change.',
    cancelSyncFailed: 'Could not cancel sync. Try again.',
    continueSync: 'Continue syncing',
    neverSynced: 'Never',
    language: 'Language',
    languageDescription: 'Choose the Octopus interface language',
    languageSystem: 'System default',
    languageChinese: '中文',
    languageEnglish: 'English',
    loadingSettings: 'Loading settings',
    settingsLoadFailed: 'Could not load settings',
    settingsSaveFailed: 'Could not save settings. Try again.',
    networkSettings: 'Network',
    proxyUrl: 'Proxy URL',
    proxyUrlInvalid: 'Proxy URL must use http or https and cannot include a username or password.',
    mirrorDirectConnection: 'Mirrors always connect directly, even when a proxy is configured.',
    downloadMirrors: 'Download mirrors',
    mirrorName: (index) => `Mirror ${index} name`,
    mirrorUrlTemplate: (index) => `Mirror ${index} URL template`,
    mirrorEnabled: (index) => `Enable mirror ${index}`,
    addMirror: 'Add mirror',
    removeMirror: (index) => `Remove mirror ${index}`,
    moveMirrorUp: (index) => `Move mirror ${index} up`,
    moveMirrorDown: (index) => `Move mirror ${index} down`,
    translationSettings: 'Translation',
    activeTranslationProvider: 'Active translation provider',
    providerEndpoint: (provider) => `${provider} endpoint`,
    providerAppId: (provider) => `${provider} app ID`,
    providerProjectId: (provider) => `${provider} project ID`,
    providerRegion: (provider) => `${provider} region`,
    providerCredential: (provider) => provider === 'libretranslate' ? 'LibreTranslate API key' : provider === 'baidu' ? 'Baidu secret' : provider === 'google' ? 'Google API key' : 'Microsoft subscription key',
    providerFieldRequired: 'This field is required.',
    credentialConfigured: 'Credential configured',
    credentialMissing: 'Credential missing',
    credentialUnavailable: 'Credential status unavailable',
    clearSavedCredential: (provider) => `Clear saved ${provider} credential`,
    savingSettings: 'Saving settings',
    settingsSaved: 'Settings saved',
    translationMode: 'Translation method',
    aiTranslationMode: 'AI models',
    providerTranslationMode: 'Translation API',
    aiConfigurations: 'AI configurations',
    translationApis: 'Translation APIs',
    addAiProfile: 'Add configuration',
    addFirstAiProfile: 'Add first configuration',
    aiEmptyTitle: 'No AI configurations yet',
    aiEmptyDescription: 'Connect an OpenAI-compatible model to use AI translation.',
    unnamedAiProfile: 'Unnamed model',
    currentConfiguration: 'Current configuration',
    manageAiConfigurations: 'Manage AI configurations',
    backToProviderConfigurations: 'Back to Translation API configurations',
    backToConfigurations: 'Back to configurations',
    useThisConfiguration: 'Use this configuration',
    aiProfileName: 'Configuration name',
    aiModelName: 'Model name',
    aiBaseUrl: 'Base URL',
    aiApiKey: 'API key',
    clearSavedAiApiKey: 'Clear saved API key',
    customHeaders: 'Custom HTTP headers',
    addAiHeader: 'Add header',
    aiHeaderName: (index) => `Header name ${index}`,
    aiHeaderValue: (index) => `Header value ${index}`,
    removeAiHeader: (name) => `Remove header ${name}`,
    clearSavedAiHeader: (index) => `Clear saved value for header ${index}`,
    deleteConfiguration: 'Delete configuration',
    activeProfileDeleteHelp: 'Choose another configuration or Translation API before deleting this active configuration.',
    deleteAiProfileTitle: (name) => `Delete ${name}?`,
    deleteAiProfileDescription: (name) => `${name} and its custom headers will be deleted. You can discard this change before saving.`,
    delete: 'Delete',
    testConnection: 'Test connection',
    testingConnection: 'Testing connection',
    retryConnectionTest: 'Retry connection test',
    connectionSucceeded: (latencyMs) => `Connection successful. The model responded normally in ${latencyMs} ms.`,
    testAuthenticationFailed: 'Authentication failed. Check the API key or Authorization header.',
    testNotFound: 'The API path or model was not found.',
    testRateLimited: 'The request was rate limited. Try again later.',
    testTimeout: 'The connection timed out. Check the network and Base URL.',
    testNetwork: 'Could not reach the service. Check the network and Base URL, then try again.',
    testHttp: 'The service returned an unexpected HTTP status. Check the Base URL and model, then try again.',
    testProviderFailed: 'The service returned an invalid response. Try again.',
    testInvalidRequest: 'The current configuration is invalid. Correct the marked fields.',
    activeAiProfileRequired: 'Add an AI configuration or choose one as the current configuration.',
    aiProfileNameRequired: 'Configuration name is required.',
    aiProfileNameDuplicate: 'Configuration names must be unique.',
    aiBaseUrlRequired: 'Base URL is required.',
    aiBaseUrlInvalid: 'Base URL must be a complete http or https URL without a username or password.',
    aiModelRequired: 'Model name is required.',
    aiHeaderNameRequired: 'Header name is required.',
    aiHeaderValueRequired: 'Header value is required.',
    aiHeaderNameInvalid: 'Header name must use valid HTTP token characters.',
    aiHeaderNameDuplicate: 'Header names must be unique.',
    aiHeaderNameReserved: 'Host, Content-Length, and Content-Type are managed by the client.',
    projectNavigation: 'Project navigation',
    projectOwnerAvatar: (owner) => `${owner} account avatar`,
    emptyGroup: 'No projects in this group',
    projectReleaseContent: 'Project release content',
    selectProject: 'Select a project',
    selectProjectDescription: 'Select a grouped project on the left to see its release updates here.',
    loadingProjects: 'Loading projects',
    projectLoadFailed: 'Could not load projects',
    projectLoadFailedDescription: 'Could not read project groups. Please try again.',
    defaultGroupCreateFailed: 'Could not create the default group',
    defaultGroupCreateFailedDescription: 'Could not create the default group. Please try again.',
    loadingReleases: 'Loading releases',
    releasesLoadFailed: 'Could not load releases',
    releasesLoadFailedDescription: 'Could not read project releases. Please try again.',
    retry: 'Retry',
    releaseTimeline: 'Release timeline',
    releaseReader: 'Release reader',
    noReleases: 'No releases or tags found',
    releasesAfterSync: 'Releases will appear here after syncing.',
    readerAfterSync: 'The latest original release content will appear after a successful sync.',
    syncFailed: 'Sync failed',
    tryAgainLater: 'Please try again later.',
    prerelease: 'Prerelease',
    translationReady: 'Chinese translation ready',
    translationNotConfigured: 'Chinese translation not configured',
    translationUnavailable: 'Chinese translation is not configured. Configure a translation service in Settings.',
    translateToChinese: 'Translate to Chinese',
    translatingToChinese: 'Translating to Chinese',
    viewTranslation: 'View translation',
    viewOriginal: 'View original',
    retranslate: 'Retranslate',
    translatedContent: 'Chinese translation',
    translationSourceChanged: 'The release changed. Translate again.',
    translationFailedRecovery: 'Translation failed. Please try again.',
    releaseNotes: 'Release notes',
    viewOriginalRelease: 'View original release in browser',
    openExternalLinkFailed: 'Could not open the browser. Check your system default browser settings.',
    originalContent: 'Original release content',
    assets: 'Assets',
    unknownSize: 'Unknown size',
    unknownDownloadCount: 'Unknown download count',
    noAssets: 'No assets',
    emptyReleaseNotes: 'This release has no notes.',
    originalDownloadSource: 'Original',
    downloadStarting: 'Adding to downloads…',
    downloadQueued: 'Added to downloads.',
    downloadFailed: 'Download failed. Try again.',
    downloadFrom: (filename, source) => `Download ${filename} from ${source}`,
    addProjectLoading: 'Creating the default group. Please wait before adding a project.',
    group: 'Group',
    source: 'Source',
    repositoryUrl: 'Repository URL',
    repositoryHelp: 'Paste a GitHub/Gitee repository URL, or enter Owner and Repo manually.',
    chooseGroupAndRepository: 'Choose a group and enter the repository owner/repo',
    addFailed: 'Could not add project',
    cancel: 'Cancel',
    addAndSync: 'Add and sync',
    groupName: 'Group name',
    groupNameRequired: 'Group name is required',
    groupAlreadyExists: 'Group already exists',
    confirm: 'Confirm',
    syncStatus: {
      ready: 'Synced',
      syncing: 'Syncing',
      retrying: 'Retrying sync',
      blocked: 'Needs attention',
      failed: 'Sync failed',
      idle: 'Not synced',
    },
    lastSynced: (value) => `Last synced: ${value}`,
    versionCount: (value) => `${value} versions`,
    recognizedRepository: (source, repository) => `Recognized: ${source} ${repository}`,
    downloadCount: (value) => `${value} downloads`,
  },
};

export function resolveLocale(mode: LocaleMode, systemLanguage: string): Locale {
  if (mode !== 'system') return mode;
  return systemLanguage.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}
