import type { SyncStatus } from '../models/release';

export type Locale = 'zh-CN' | 'en';
export type LocaleMode = 'system' | Locale;

export type MessageDictionary = {
  mainMenu: string;
  projects: string;
  settings: string;
  workspace: string;
  addProject: string;
  createGroup: string;
  searchProjects: string;
  defaultGroup: string;
  releases: string;
  syncNow: string;
  language: string;
  languageDescription: string;
  languageSystem: string;
  languageChinese: string;
  languageEnglish: string;
  projectNavigation: string;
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
  releaseNotes: string;
  viewOriginalRelease: string;
  originalContent: string;
  assets: string;
  unknownSize: string;
  unknownDownloadCount: string;
  noAssets: string;
  emptyReleaseNotes: string;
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
  versionCount(value: string): string;
  recognizedRepository(source: string, repository: string): string;
  downloadCount(value: string): string;
};

export const messages: Record<Locale, MessageDictionary> = {
  'zh-CN': {
    mainMenu: '主菜单',
    projects: '项目',
    settings: '设置',
    workspace: '工作区',
    addProject: '添加项目',
    createGroup: '新建分组',
    searchProjects: '搜索项目',
    defaultGroup: '默认',
    releases: 'Release',
    syncNow: '立即同步',
    language: '语言',
    languageDescription: '选择 Octopus 的界面语言',
    languageSystem: '系统默认',
    languageChinese: '中文',
    languageEnglish: 'English',
    projectNavigation: '项目导航',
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
    translationUnavailable: '中文翻译未配置，当前显示原文更新内容。',
    releaseNotes: 'Release notes',
    viewOriginalRelease: '在浏览器中查看原始发布页',
    originalContent: '原始更新内容',
    assets: '附件',
    unknownSize: '未知大小',
    unknownDownloadCount: '下载数未知',
    noAssets: '没有附件',
    emptyReleaseNotes: '该版本没有发布说明',
    addProjectLoading: '正在创建默认分组，请稍候再添加项目。',
    group: '分组',
    source: '来源',
    repositoryUrl: '仓库地址',
    repositoryHelp: '可粘贴 GitHub/Gitee 仓库地址，或手动填写 Owner 与 Repo。',
    chooseGroupAndRepository: '请选择分组并填写仓库 owner/repo',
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
    versionCount: (value) => `${value} 个版本`,
    recognizedRepository: (source, repository) => `已识别：${source} ${repository}`,
    downloadCount: (value) => `${value} 次下载`,
  },
  en: {
    mainMenu: 'Main menu',
    projects: 'Projects',
    settings: 'Settings',
    workspace: 'Workspace',
    addProject: 'Add project',
    createGroup: 'New group',
    searchProjects: 'Search projects',
    defaultGroup: 'Default',
    releases: 'Releases',
    syncNow: 'Sync now',
    language: 'Language',
    languageDescription: 'Choose the Octopus interface language',
    languageSystem: 'System default',
    languageChinese: '中文',
    languageEnglish: 'English',
    projectNavigation: 'Project navigation',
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
    translationUnavailable: 'Chinese translation is not configured. Showing the original release content.',
    releaseNotes: 'Release notes',
    viewOriginalRelease: 'View original release in browser',
    originalContent: 'Original release content',
    assets: 'Assets',
    unknownSize: 'Unknown size',
    unknownDownloadCount: 'Unknown download count',
    noAssets: 'No assets',
    emptyReleaseNotes: 'This release has no notes.',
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
    versionCount: (value) => `${value} versions`,
    recognizedRepository: (source, repository) => `Recognized: ${source} ${repository}`,
    downloadCount: (value) => `${value} downloads`,
  },
};

export function resolveLocale(mode: LocaleMode, systemLanguage: string): Locale {
  if (mode !== 'system') return mode;
  return systemLanguage.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}
