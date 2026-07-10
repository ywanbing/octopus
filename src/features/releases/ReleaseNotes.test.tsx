import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import { ReleaseNotes } from './ReleaseNotes';

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('zh-CN');
});

function renderNotes(body: string) {
  return render(<I18nProvider><ReleaseNotes body={body} /></I18nProvider>);
}

it('shows the Chinese empty-note message when the release body is blank', () => {
  renderNotes('  \n\r\n  ');

  expect(screen.getByText('该版本没有发布说明')).toBeInTheDocument();
});

it('shows the English empty-note message when English is selected', () => {
  localStorage.setItem('octopus.locale', 'en');
  renderNotes('');

  expect(screen.getByText('This release has no notes.')).toBeInTheDocument();
});

it('preserves external markdown content instead of translating it', () => {
  localStorage.setItem('octopus.locale', 'en');
  renderNotes('### 修正原文\n- Keep café mode intact');

  expect(screen.getByRole('heading', { level: 3, name: '修正原文' })).toBeInTheDocument();
  expect(screen.getByRole('listitem', { name: 'Keep café mode intact' })).toBeInTheDocument();
});
