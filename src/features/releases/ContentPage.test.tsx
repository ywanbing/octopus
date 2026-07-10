// @ts-expect-error -- Vitest runs in Node, while the production TypeScript project intentionally omits Node declarations.
import { readFileSync } from 'node:fs';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import type { ProjectView, ReleaseView, SyncStatus } from '../../models/release';
import { ContentPage } from './ContentPage';

const project: ProjectView = {
  id: 'project-octopus',
  groupId: 'desktop-tools',
  source: 'github',
  owner: 'octocat-labs',
  repo: 'octopus-desktop',
  displayName: 'octocat-labs/octopus-desktop',
  repoUrl: 'https://github.com/octocat-labs/octopus-desktop',
  syncStatus: 'ready',
  syncMessage: null,
  latestReleaseId: 'release-241',
};

const releases: ReleaseView[] = [
  {
    id: 'release-241',
    projectId: project.id,
    tagName: 'v2.4.1-東京',
    title: 'Édition 東京 — café fixes',
    originalBody: '### 修正原文\n- Keep café mode intact',
    publishedAt: '2026-06-30T08:15:00Z',
    sourceUrl: 'https://github.com/octocat-labs/octopus-desktop/releases/tag/v2.4.1-%E6%9D%B1%E4%BA%AC',
    authorName: 'Renée 原作者',
    isPrerelease: false,
    assets: [
      {
        id: 'asset-windows',
        name: '安装包-ß-x64.zip',
        downloadUrl: 'https://downloads.example.test/octopus/%E5%AE%89%E8%A3%85%E5%8C%85-%C3%9F-x64.zip',
        contentType: 'application/zip',
        sizeBytes: null,
        downloadCount: null,
      },
    ],
    translation: {
      language: 'zh-CN',
      providerId: 'unconfigured',
      status: 'blocked',
      blockedReason: 'provider_unconfigured',
      translatedBody: null,
    },
  },
  {
    id: 'release-250-rc1',
    projectId: project.id,
    tagName: 'v2.5.0-rc.1',
    title: 'Deuxième Δ preview',
    originalBody: '### Original preview\n- Experimental renderer',
    publishedAt: '2026-07-08T12:30:00Z',
    sourceUrl: 'https://gitee.com/octopus-labs/octopus/releases/tag/v2.5.0-rc.1',
    authorName: 'Miyuki 山田',
    isPrerelease: true,
    assets: [
      {
        id: 'asset-preview',
        name: 'octopus-preview.AppImage',
        downloadUrl: 'https://downloads.example.test/octopus/octopus-preview.AppImage',
        contentType: 'application/vnd.appimage',
        sizeBytes: 98765432,
        downloadCount: 12345,
      },
    ],
    translation: {
      language: 'zh-CN',
      providerId: 'translator-prod',
      status: 'ready',
      blockedReason: null,
      translatedBody: '### 已翻译预览\n- 实验性渲染器',
    },
  },
];

type ContentPageProps = React.ComponentProps<typeof ContentPage>;

const stylesCss = readFileSync('src/styles.css', 'utf8') as string;

function renderContentPage(overrides: Partial<ContentPageProps> = {}) {
  const props: ContentPageProps = {
    project,
    releases,
    selectedReleaseId: releases[0].id,
    onSelectRelease: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };

  const view = render(<I18nProvider><ContentPage {...props} /></I18nProvider>);
  return { ...view, props };
}

function useEnglishLocale() {
  localStorage.setItem('octopus.locale', 'en');
}

function declarationFor(selector: string, property: string) {
  const ruleStart = stylesCss.indexOf(`\n${selector} {`);
  const declarationStart = stylesCss.indexOf('{', ruleStart) + 1;
  const declarationEnd = stylesCss.indexOf('}', declarationStart);
  if (ruleStart < 0 || declarationStart === 0 || declarationEnd < 0) throw new Error(`Missing CSS rule for ${selector}`);

  const declaration = stylesCss.slice(declarationStart, declarationEnd)
    .split(';')
    .map((part: string) => part.trim())
    .find((part: string) => part.startsWith(`${property}:`));
  return declaration?.slice(property.length + 1).trim() ?? '';
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

describe('ContentPage release workspace', () => {
  it('reserves grid flow for a failed-sync alert without shrinking the normal workspace', () => {
    expect(declarationFor('.content-page', 'grid-template-rows')).toBe('64px auto minmax(0, 1fr)');
    expect(declarationFor('.content-page', 'grid-template-columns')).toBe('minmax(0, 1fr)');
    expect(declarationFor('.release-workspace', 'grid-row')).toBe('2 / 4');
    expect(declarationFor('.project-sync-error', 'grid-row')).toBe('2');
    expect(declarationFor('.project-sync-error', 'position')).toBe('');
    expect(declarationFor('.project-sync-error + .release-workspace', 'grid-row')).toBe('3');
  });
  it('centers empty-state children together without implicit grid rows', () => {
    expect(declarationFor('.content-page--empty', 'display')).toBe('flex');
    expect(declarationFor('.content-page--empty', 'flex-direction')).toBe('column');
    expect(declarationFor('.content-page--empty', 'justify-content')).toBe('center');
    expect(declarationFor('.content-page--empty', 'align-items')).toBe('center');
    expect(declarationFor('.content-page--empty', 'grid-template-rows')).toBe('');
  });
  it('wraps unbroken external release and failed-sync content within the available width', () => {
    expect(declarationFor('.project-sync-error span', 'min-width')).toBe('0');
    expect(declarationFor('.project-sync-error span', 'overflow-wrap')).toBe('anywhere');
    expect(declarationFor('.release-document', 'overflow-wrap')).toBe('anywhere');
  });

  it('exposes a named flat timeline region and a named release reader article', () => {
    useEnglishLocale();
    const { container } = renderContentPage();

    const workspace = container.querySelector('.release-workspace');
    const timeline = screen.getByRole('region', { name: 'Release timeline' });
    const reader = screen.getByRole('article', { name: 'Release reader' });

    expect(workspace).not.toBeNull();
    expect(timeline).toHaveClass('release-timeline');
    expect(reader).toHaveClass('release-reader');
    expect(timeline.parentElement).toBe(workspace);
    expect(reader.parentElement).toBe(workspace);
    expect(Array.from(workspace!.children)).toEqual([timeline, reader]);
    expect(within(timeline).getByRole('list')).toBeInTheDocument();
    expect(container.querySelector('.ant-card')).not.toBeInTheDocument();
    expect(container.querySelector('.ant-timeline')).not.toBeInTheDocument();
    expect(container.querySelector('.release-document')).toBeInTheDocument();
  });

  it('marks only the selected release as current', () => {
    useEnglishLocale();
    const { container } = renderContentPage({ selectedReleaseId: releases[1].id });

    const entries = container.querySelectorAll('button.release-entry');
    expect(entries).toHaveLength(2);
    expect(screen.getByRole('button', { name: /v2\.5\.0-rc\.1/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: /v2\.4\.1-東京/ })).not.toHaveAttribute('aria-current');
  });

  it('reports the exact full release object when another version is selected', async () => {
    useEnglishLocale();
    const user = userEvent.setup();
    const onSelectRelease = vi.fn();
    renderContentPage({ onSelectRelease });

    await user.click(screen.getByRole('button', { name: /v2\.5\.0-rc\.1/ }));

    expect(onSelectRelease).toHaveBeenCalledOnce();
    expect(onSelectRelease).toHaveBeenCalledWith(releases[1]);
    expect(onSelectRelease.mock.calls[0][0]).toBe(releases[1]);
  });

  it('localizes the no-project state from the deterministic system locale', () => {
    const { container } = renderContentPage({ project: null, releases: [], selectedReleaseId: null });

    const emptyPage = container.querySelector('.content-page--empty');
    expect(emptyPage).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '选择一个项目', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('左侧按分组选择项目后，这里会显示版本更新内容。')).toBeInTheDocument();
    expect(container.querySelector('.release-workspace')).not.toBeInTheDocument();
  });

  it('honors an explicit English locale for the no-project state', () => {
    useEnglishLocale();
    renderContentPage({ project: null, releases: [], selectedReleaseId: null });

    expect(screen.getByRole('heading', { name: 'Select a project', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('Select a grouped project on the left to see its release updates here.')).toBeInTheDocument();
  });

  it.each([
    {
      name: 'a completed sync with no versions',
      syncStatus: 'ready' as const,
      timelineMessage: 'No releases or tags found',
    },
    {
      name: 'a pending sync with no versions',
      syncStatus: 'syncing' as const,
      timelineMessage: 'Releases will appear here after syncing.',
    },
  ])('uses the fixed empty-state messages for $name', ({ syncStatus, timelineMessage }) => {
    useEnglishLocale();
    renderContentPage({
      project: { ...project, syncStatus },
      releases: [],
      selectedReleaseId: null,
    });


    const timeline = screen.getByRole('region', { name: 'Release timeline' });
    const reader = screen.getByRole('article', { name: 'Release reader' });
    expect(within(timeline).getByText(timelineMessage)).toBeInTheDocument();
    expect(within(reader).getByText('The latest original release content will appear after a successful sync.')).toBeInTheDocument();
    if (syncStatus === 'ready') expect(within(timeline).queryByRole('list')).not.toBeInTheDocument();
  });

  it('keeps the reader empty when versions exist but none is selected', () => {
    useEnglishLocale();
    renderContentPage({ selectedReleaseId: null });

    const reader = screen.getByRole('article', { name: 'Release reader' });
    expect(within(reader).getByText('The latest original release content will appear after a successful sync.')).toBeInTheDocument();
    expect(within(reader).queryByText(releases[0].title!)).not.toBeInTheDocument();
  });

  it.each([
    { name: 'backend detail', syncMessage: 'GitHub API quota exhausted', expected: 'GitHub API quota exhausted' },
    { name: 'localized fallback', syncMessage: null, expected: 'Please try again later.' },
  ])('surfaces the failed-sync $name', ({ syncMessage, expected }) => {
    useEnglishLocale();
    renderContentPage({ project: { ...project, syncStatus: 'failed', syncMessage } });

    const alert = screen.getByText(expected).closest('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(within(alert as HTMLElement).getByText('Sync failed')).toBeInTheDocument();
    const workspace = screen.getByRole('region', { name: 'Release timeline' }).parentElement;
    expect(alert?.nextElementSibling).toBe(workspace);
  });

  it.each<[SyncStatus, string]>([
    ['idle', 'Not synced'],
    ['syncing', 'Syncing'],
    ['ready', 'Synced'],
    ['retrying', 'Retrying sync'],
    ['blocked', 'Needs attention'],
    ['failed', 'Sync failed'],
  ])('localizes the %s project status as %s', (syncStatus, expectedStatus) => {
    useEnglishLocale();
    renderContentPage({ project: { ...project, syncStatus, syncMessage: syncStatus === 'failed' ? 'Backend unavailable' : null } });

    expect(screen.getAllByText(expectedStatus).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeInTheDocument();
  });

  it('shows translated-release, prerelease, and numeric asset chrome', () => {
    useEnglishLocale();
    renderContentPage({ selectedReleaseId: releases[1].id });

    expect(screen.getByText('Prerelease')).toBeInTheDocument();
    expect(screen.getByText('Chinese translation ready')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '已翻译预览', level: 3 })).toBeInTheDocument();
    expect(screen.getByText('实验性渲染器')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Original preview' })).not.toBeInTheDocument();
    expect(screen.getByText('98,765,432 bytes · 12,345 downloads')).toBeInTheDocument();
  });

  it('shows untranslated-release and unknown-asset fallback chrome', () => {
    useEnglishLocale();
    renderContentPage();

    expect(screen.getByText('Chinese translation not configured')).toBeInTheDocument();
    expect(screen.getByText('Chinese translation is not configured. Showing the original release content.')).toBeInTheDocument();
    expect(screen.getByText('Unknown size · Unknown download count')).toBeInTheDocument();
  });

  it('uses fixed fallbacks for empty release notes and assets', () => {
    useEnglishLocale();
    const emptyRelease: ReleaseView = {
      ...releases[0],
      id: 'release-empty',
      title: null,
      originalBody: '   ',
      assets: [],
    };
    renderContentPage({ releases: [emptyRelease], selectedReleaseId: emptyRelease.id });

    expect(screen.getByText('This release has no notes.')).toBeInTheDocument();
    expect(screen.getByText('No assets')).toBeInTheDocument();
  });

  it('localizes English chrome, dates, and numbers without translating external release data', () => {
    useEnglishLocale();
    renderContentPage();

    const page = screen.getByRole('region', { name: 'Project release content' });
    const reader = within(page).getByRole('article', { name: 'Release reader' });
    const expectedDate = new Intl.DateTimeFormat('en').format(new Date(releases[0].publishedAt!));

    expect(within(page).getByText('Release timeline')).toBeInTheDocument();
    expect(within(page).getByText('2 versions')).toBeInTheDocument();
    expect(within(reader).getByText('Release notes')).toBeInTheDocument();
    expect(within(reader).getByText('Original release content')).toBeInTheDocument();
    expect(within(reader).getByText('Assets')).toBeInTheDocument();
    expect(within(reader).getAllByText(expectedDate).length).toBeGreaterThan(0);

    expect(within(page).getAllByText(project.displayName).length).toBeGreaterThan(0);
    expect(within(page).getByText(project.repoUrl)).toBeInTheDocument();
    expect(within(reader).getByRole('heading', { name: releases[0].title!, level: 2 })).toBeInTheDocument();
    expect(within(reader).getByText(releases[0].tagName)).toBeInTheDocument();
    expect(within(reader).getByText(releases[0].authorName!)).toBeInTheDocument();
    expect(within(reader).getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
    expect(within(reader).getByText('Keep café mode intact')).toBeInTheDocument();
    expect(within(reader).getByRole('link', { name: releases[0].assets[0].name })).toHaveAttribute('href', releases[0].assets[0].downloadUrl);
    expect(within(reader).getByRole('link', { name: 'View original release in browser' })).toHaveAttribute('href', releases[0].sourceUrl);
  });
});
