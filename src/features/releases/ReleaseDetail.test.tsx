import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import { ReleaseDetail } from './ReleaseDetail';
import type { ReleaseView } from '../../models/release';

const release: ReleaseView = {
  id: 'r1',
  projectId: 'p1',
  tagName: 'v2.4.1',
  title: 'Octopus 2.4.1',
  originalBody: '### Fixed\n- Windows tray refresh',
  publishedAt: '2026-06-30T08:15:00Z',
  sourceUrl: 'https://github.com/octocat/octopus/releases/tag/v2.4.1',
  authorName: 'octocat',
  isPrerelease: false,
  assets: [{ id: 'a1', name: 'octopus.msi', downloadUrl: 'https://example.test/octopus.msi', contentType: 'application/x-msi', sizeBytes: 10, downloadCount: 42 }],
  translation: { language: 'zh-CN', providerId: 'unconfigured', status: 'blocked', blockedReason: 'provider_unconfigured', translatedBody: null },
};

function renderDetail() {
  return render(<I18nProvider><ReleaseDetail release={release} /></I18nProvider>);
}

it('shows original release metadata and unconfigured Chinese translation callout', () => {
  renderDetail();

  expect(screen.getByText('中文翻译未配置，当前显示原文更新内容。')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /octopus.msi/ })).toBeInTheDocument();
});

it('renders markdown-like release notes as scanable semantic content', () => {
  renderDetail();

  expect(screen.getByRole('heading', { name: 'Fixed', level: 3 })).toBeInTheDocument();
  expect(screen.getByRole('listitem', { name: 'Windows tray refresh' })).toBeInTheDocument();
});

it('communicates that the original release link opens in browser context', () => {
  renderDetail();

  expect(screen.getByRole('link', { name: /在浏览器中查看原始发布页/ })).toHaveAttribute('href', 'https://github.com/octocat/octopus/releases/tag/v2.4.1');
});
