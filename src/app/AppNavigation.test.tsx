import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider';
import { AppNavigation } from './AppNavigation';

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

describe('AppNavigation', () => {
  it('marks the current destination and reports settings navigation', async () => {
    const onChange = vi.fn();
    render(<I18nProvider><AppNavigation currentView="projects" onChange={onChange} /></I18nProvider>);

    expect(screen.getByRole('navigation', { name: '主菜单' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '项目' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: '设置' })).not.toHaveAttribute('aria-current');

    await userEvent.click(screen.getByRole('button', { name: '设置' }));

    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith('settings');
  });
});
