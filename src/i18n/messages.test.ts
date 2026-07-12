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

  it('provides the fixed chrome and interpolated messages required by later UI tasks', () => {
    expect(messages['zh-CN']).toMatchObject({
      settings: '设置',
      projectNavigation: '项目导航',
      releaseTimeline: 'Release timeline',
      releaseReader: 'Release reader',
      addProject: '添加项目',
      createGroup: '新建分组',
      emptyReleaseNotes: '该版本没有发布说明',
    });
    expect(messages.en).toMatchObject({
      settings: 'Settings',
      projectNavigation: 'Project navigation',
      releaseTimeline: 'Release timeline',
      releaseReader: 'Release reader',
      addProject: 'Add project',
      createGroup: 'New group',
      emptyReleaseNotes: 'This release has no notes.',
    });
    expect(messages['zh-CN'].versionCount('1,234')).toBe('1,234 个版本');
    expect(messages.en.versionCount('1,234')).toBe('1,234 versions');
    expect(messages.en.recognizedRepository('GitHub', 'octopus/repo')).toBe('Recognized: GitHub octopus/repo');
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
