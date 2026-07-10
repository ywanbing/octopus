import { describe, expect, it } from 'vitest';
import { toReleaseView } from './release';

describe('release models', () => {
  it('maps Rust DTOs without losing original release notes', () => {
    const view = toReleaseView({
      id: 'rel-1', projectId: 'project-1', tagName: 'v2.4.1', title: 'Octopus 2.4.1',
      originalBody: '### Fixed\n- Preserve original release notes', publishedAt: '2026-06-30T08:15:00Z',
      sourceUrl: 'https://github.com/octocat/octopus/releases/tag/v2.4.1', authorName: 'octocat',
      isPrerelease: false, assets: [],
      translation: { language: 'zh-CN', providerId: 'unconfigured', status: 'blocked', blockedReason: 'provider_unconfigured', translatedBody: null },
    });
    expect(view.originalBody).toContain('Preserve original release notes');
    expect(view.translation.status).toBe('blocked');
  });
});
