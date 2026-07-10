import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import { SettingsPage } from './SettingsPage';

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

describe('SettingsPage', () => {
  it('offers all locale modes and applies each selected language behavior', async () => {
    render(<I18nProvider><SettingsPage /></I18nProvider>);

    const system = screen.getByRole('radio', { name: '系统默认' });
    const chinese = screen.getByRole('radio', { name: '中文' });
    const english = screen.getByRole('radio', { name: 'English' });

    expect(system).toHaveAttribute('value', 'system');
    expect(chinese).toHaveAttribute('value', 'zh-CN');
    expect(english).toHaveAttribute('value', 'en');

    await userEvent.click(english);
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(english).toBeChecked();
    expect(localStorage.getItem('octopus.locale')).toBe('en');

    await userEvent.click(screen.getByRole('radio', { name: '中文' }));
    expect(screen.getByRole('heading', { level: 1, name: '设置' })).toBeInTheDocument();
    expect(localStorage.getItem('octopus.locale')).toBe('zh-CN');

    await userEvent.click(screen.getByRole('radio', { name: '系统默认' }));
    expect(screen.getByRole('heading', { level: 1, name: '设置' })).toBeInTheDocument();
    expect(localStorage.getItem('octopus.locale')).toBeNull();
  });
});
