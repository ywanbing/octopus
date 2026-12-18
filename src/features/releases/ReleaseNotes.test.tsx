import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
  expect(screen.getByRole('listitem')).toHaveTextContent('Keep café mode intact');
});

it('supports GFM without allowing executable HTML, unsafe schemes or relative navigation', () => {
  const { container } = renderNotes(`| Feature | State |
| --- | --- |
| ~~Legacy~~ | **Done** |

- [x] shipped

[docs](https://example.org/notes) [unsafe](javascript:alert) [local](file:///etc/hosts) [relative](../settings)

<img src="https://example.org/tracker" onerror="alert(1)">`);
  expect(screen.getByRole('table')).toHaveTextContent('Legacy');
  expect(screen.getByRole('checkbox')).toBeChecked();
  expect(screen.getByRole('checkbox')).toBeDisabled();
  expect(container.querySelector('del')).toHaveTextContent('Legacy');
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.org/notes');
  expect(screen.getByRole('link')).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
  expect(container.querySelector('img')).toBeNull();
});

it('requires separate consent for each external image, including linked badges', () => {
  localStorage.setItem('octopus.locale', 'en');
  const { container } = renderNotes('[![Build](https://test.example/badge)](https://test.example/) ![Other](https://test.example/b) ![local](file:///foo)');
  expect(container.querySelector('img')).toBeNull();
  const button = screen.getByRole('button', { name: /Load image.*Build/ });
  expect(button.closest('a')).toBeNull();
  fireEvent.click(button);
  const image = screen.getByRole('img', { name: 'Build' });
  expect(image).toHaveAttribute('loading', 'lazy');
  expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
  expect(image).toHaveAttribute('src', 'https://test.example/badge');
  fireEvent.error(image);
  expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument();
});

it('copies fenced code without delimiters, preserving indentation', async () => {
  localStorage.setItem('octopus.locale', 'en');
  const user = userEvent.setup();
  renderNotes('`inline`\n\n```sh\necho hi\n  echo ok\n```');
  await user.click(screen.getByRole('button', { name: 'Copy code' }));
  expect(await navigator.clipboard.readText()).toBe('echo hi\n  echo ok');
});
