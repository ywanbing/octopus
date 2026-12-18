import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { it, expect, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider';
import { Updates } from './Updates';
import { subscribed, type FeedItem } from './useLibrary';
import type { ProjectView } from '../models/release';

const release: FeedItem = { id: 'v1', projectId: 'one', title: null, tag: 'v1.0', latest: true, prerelease: false, read: false, publishedAt: null };
const preview = { ...release, id: 'v2', tag: 'V2.0-RC.1', prerelease: true };
const project: ProjectView = { id: 'one', owner: 'test', repo: 'one', displayName:'test/one', repoUrl: 'https://github.com/test/one', groupId:'tools', source:'github', syncStatus: 'ready', lastSuccessAt: null, latestReleaseId:'v1', syncMessage:null };

it('applies case-insensitive tag keywords and release channel together', () => {
  expect(subscribed([release, preview], { pattern: 'nightly， rc.1, ', channel:'preview' })).toEqual([preview]);
  expect(subscribed([release, preview], { pattern: 'rc.1', channel:'stable' })).toEqual([]);
});

it('marks only currently filtered unread releases and opens the exact version', async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  const read = vi.fn();
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('en');
  localStorage.clear();
  render(<I18nProvider><Updates items={[release, preview, {...preview, id:'earlier', tag:'v1-beta', read:true}]} open={open} read={read}
    groups={[{ id:'tools', name:'Tools', sortOrder:0, projects:[project] }]} sync={vi.fn()} retry={vi.fn()} loading={false} failed={false} add={vi.fn()} progress={null} /></I18nProvider>);
  await user.click(screen.getByRole('radio', {name: 'Prerelease'}).closest('label')!);
  const page = within(screen.getByRole('main'));
  await user.click(page.getByRole('button', {name:'Mark list as read'}));
  expect(read).toHaveBeenCalledWith(['v2']);
  await user.click(page.getByRole('button', {name:/V2.0-RC/}));
  expect(open).toHaveBeenCalledWith(preview);
});
