import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from './I18nProvider';

function Probe() {
  const { locale, mode, setMode, t, formatDate, formatDateTime, formatNumber } = useI18n();
  return <>
    <span data-testid="locale">{locale}</span>
    <span data-testid="mode">{mode}</span>
    <span>{t.settings}</span>
    <span data-testid="date">{formatDate('2026-07-08T00:00:00Z')}</span>
    <span data-testid="date-time">{formatDateTime('2026-07-08T13:04:59Z')}</span>
    <span data-testid="number">{formatNumber(1234.5)}</span>
    <button onClick={() => setMode('en')}>English</button>
    <button onClick={() => setMode('zh-CN')}>中文</button>
    <button onClick={() => setMode('system')}>System</button>
  </>;
}
function OutsideProbe() {
  useI18n();
  return null;
}

function StatefulProbe() {
  const { locale, setMode } = useI18n();
  const [count, setCount] = useState(0);
  return <>
    <span data-testid="stateful-locale">{locale}</span>
    <span data-testid="count">{count}</span>
    <button onClick={() => setCount((value) => value + 1)}>Increment</button>
    <button onClick={() => setMode('en')}>Stateful English</button>
  </>;
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

describe('I18nProvider', () => {
  it('uses the system locale when no preference exists', () => {
    render(<I18nProvider><Probe /></I18nProvider>);

    expect(screen.getByTestId('locale')).toHaveTextContent('zh-CN');
    expect(screen.getByTestId('mode')).toHaveTextContent('system');
    expect(screen.getByText('设置')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(localStorage.getItem('octopus.locale')).toBeNull();
  });

  it('falls back to English for a non-Chinese system language', () => {
    Object.defineProperty(navigator, 'language', { configurable: true, value: 'fr-FR' });

    render(<I18nProvider><Probe /></I18nProvider>);

    expect(screen.getByTestId('locale')).toHaveTextContent('en');
    expect(screen.getByTestId('mode')).toHaveTextContent('system');
    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
  });

  it('restores only valid explicit locale overrides', () => {
    localStorage.setItem('octopus.locale', 'en');

    const { unmount } = render(<I18nProvider><Probe /></I18nProvider>);
    expect(screen.getByTestId('locale')).toHaveTextContent('en');
    expect(screen.getByTestId('mode')).toHaveTextContent('en');
    unmount();

    localStorage.setItem('octopus.locale', 'system');
    render(<I18nProvider><Probe /></I18nProvider>);
    expect(screen.getByTestId('locale')).toHaveTextContent('zh-CN');
    expect(screen.getByTestId('mode')).toHaveTextContent('system');
  });

  it('switches immediately and persists the explicit locale mode', async () => {
    render(<I18nProvider><Probe /></I18nProvider>);

    await userEvent.click(screen.getByRole('button', { name: 'English' }));

    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByTestId('mode')).toHaveTextContent('en');
    expect(localStorage.getItem('octopus.locale')).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('removes the stored override when returning to system mode', async () => {
    localStorage.setItem('octopus.locale', 'en');
    render(<I18nProvider><Probe /></I18nProvider>);

    await userEvent.click(screen.getByRole('button', { name: 'System' }));

    expect(screen.getByTestId('locale')).toHaveTextContent('zh-CN');
    expect(screen.getByTestId('mode')).toHaveTextContent('system');
    expect(localStorage.getItem('octopus.locale')).toBeNull();
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('formats dates and numbers with the active locale', async () => {
    render(<I18nProvider><Probe /></I18nProvider>);
    const input = new Date('2026-07-08T13:04:59Z');
    const zhDateTime = new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).format(input);

    expect(screen.getByTestId('date')).toHaveTextContent(new Intl.DateTimeFormat('zh-CN').format(new Date('2026-07-08T00:00:00Z')));
    expect(screen.getByTestId('number')).toHaveTextContent(new Intl.NumberFormat('zh-CN').format(1234.5));
    expect(screen.getByTestId('date-time')).toHaveTextContent(zhDateTime);

    await userEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByTestId('date')).toHaveTextContent(new Intl.DateTimeFormat('en').format(new Date('2026-07-08T00:00:00Z')));
    expect(screen.getByTestId('number')).toHaveTextContent(new Intl.NumberFormat('en').format(1234.5));
    const enDateTime = new Intl.DateTimeFormat('en', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).format(input);
    expect(screen.getByTestId('date-time')).toHaveTextContent(enDateTime);
  });
  it('changes locale without remounting descendants', async () => {
    render(<I18nProvider><StatefulProbe /></I18nProvider>);

    await userEvent.click(screen.getByRole('button', { name: 'Increment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stateful English' }));

    expect(screen.getByTestId('count')).toHaveTextContent('1');
    expect(screen.getByTestId('stateful-locale')).toHaveTextContent('en');
  });

  it('rejects useI18n outside the provider', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<OutsideProbe />)).toThrow('useI18n must be used inside I18nProvider');
    consoleError.mockRestore();
  });
});
