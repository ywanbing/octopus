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
  it('renders projects, downloads, and settings in order and reports the selected destination', async () => {
    const onChange = vi.fn();
    render(<I18nProvider><AppNavigation currentView="downloads" activeDownloadCount={0} onChange={onChange} /></I18nProvider>);

    const navigation = screen.getByRole('navigation', { name: '主菜单' });
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['项目', '下载', '设置']);
    expect(screen.getByRole('button', { name: '下载' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: '项目' })).not.toHaveAttribute('aria-current');
    expect(navigation).toContainElement(screen.getByRole('button', { name: '设置' }));

    await userEvent.click(screen.getByRole('button', { name: '设置' }));

    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith('settings');
  });

  it('shows an accessible badge only for active downloads', () => {
    const { rerender } = render(<I18nProvider><AppNavigation currentView="projects" activeDownloadCount={3} onChange={vi.fn()} /></I18nProvider>);

    expect(screen.getByLabelText('3 个活动下载')).toHaveTextContent('3');

    rerender(<I18nProvider><AppNavigation currentView="projects" activeDownloadCount={0} onChange={vi.fn()} /></I18nProvider>);
    expect(screen.queryByLabelText(/活动下载/)).not.toBeInTheDocument();
  });
});
