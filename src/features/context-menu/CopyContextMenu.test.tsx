import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import { CopyContextMenu } from './CopyContextMenu';

const { writeTextMock } = vi.hoisted(() => ({
  writeTextMock: vi.fn<[string], Promise<void>>(),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: writeTextMock,
}));

const copyName = /^(复制|Copy)$/i;

function renderMenu(children: ReactNode) {
  return render(<I18nProvider>{children}<CopyContextMenu /></I18nProvider>);
}

function selectNodeContents(node: Node) {
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(node);
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function openContextMenu(target: Element, clientX = 120, clientY = 80) {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    detail: 1,
  });
  fireEvent(target, event);
  return event;
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('en');
  writeTextMock.mockReset();
  writeTextMock.mockResolvedValue(undefined);
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('CopyContextMenu', () => {
  it('prevents the native menu and copies the exact body selection before closing', async () => {
    renderMenu(<p data-testid="body-copy-source">Alpha selected words omega</p>);
    const source = screen.getByTestId('body-copy-source');
    const text = source.firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 6);
    range.setEnd(text, 20);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    const event = openContextMenu(source);

    expect(event.defaultPrevented).toBe(true);
    await userEvent.click(screen.getByRole('menuitem', { name: copyName }));
    expect(writeTextMock).toHaveBeenCalledOnce();
    expect(writeTextMock).toHaveBeenCalledWith('selected words');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  });

  it.each([
    { element: 'input' as const, value: 'prefix input choice suffix', start: 7, end: 19, expected: 'input choice' },
    { element: 'textarea' as const, value: 'before\ntextarea choice\nafter', start: 7, end: 22, expected: 'textarea choice' },
  ])('copies only the selected substring from a $element', async ({ element, value, start, end, expected }) => {
    const control = element === 'input'
      ? <input aria-label="copy source" defaultValue={value} />
      : <textarea aria-label="copy source" defaultValue={value} />;
    renderMenu(control);
    const source = screen.getByLabelText('copy source') as HTMLInputElement | HTMLTextAreaElement;
    source.focus();
    source.setSelectionRange(start, end);

    openContextMenu(source);
    await userEvent.click(screen.getByRole('menuitem', { name: copyName }));

    expect(writeTextMock).toHaveBeenCalledOnce();
    expect(writeTextMock).toHaveBeenCalledWith(expected);
  });

  it('shows exactly one disabled Copy item when no text is selected', () => {
    renderMenu(<input aria-label="empty copy source" defaultValue="nothing selected" />);

    openContextMenu(screen.getByLabelText('empty copy source'));

    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
    expect(within(menu).getByRole('menuitem', { name: copyName })).toBeDisabled();
  });

  it('disables Copy when the pointer target is outside the active document range', async () => {
    renderMenu(<>
      <p data-testid="selected-range">selected range text</p>
      <p data-testid="outside-range">outside the selection</p>
    </>);
    selectNodeContents(screen.getByTestId('selected-range'));

    openContextMenu(screen.getByTestId('outside-range'));

    const copy = screen.getByRole('menuitem', { name: copyName });
    expect(copy).toBeDisabled();
    await userEvent.click(copy);
    expect(writeTextMock).not.toHaveBeenCalled();
  });

  it('keeps a failed copy recoverable and closes after a successful retry', async () => {
    writeTextMock.mockRejectedValueOnce(new Error('clipboard unavailable'));
    renderMenu(<p data-testid="retry-source">retry this selection</p>);
    const source = screen.getByTestId('retry-source');
    selectNodeContents(source);
    openContextMenu(source);
    const copy = screen.getByRole('menuitem', { name: copyName });

    await userEvent.click(copy);

    await waitFor(() => expect(writeTextMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(copy).toBeEnabled();

    await userEvent.click(copy);
    expect(writeTextMock).toHaveBeenNthCalledWith(2, 'retry this selection');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  });

  const dismissalCases: Array<[string, () => void]> = [
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
    ['an outside pointerdown', () => fireEvent.pointerDown(document.body)],
    ['window blur', () => fireEvent(window, new Event('blur'))],
    ['window resize', () => fireEvent(window, new Event('resize'))],
    ['window scroll', () => fireEvent(window, new Event('scroll'))],
  ];

  it.each(dismissalCases)('closes an open menu on %s', (_reason, dismiss) => {
    renderMenu(<p data-testid="dismiss-source">dismissable selection</p>);
    const source = screen.getByTestId('dismiss-source');
    selectNodeContents(source);
    openContextMenu(source);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    dismiss();

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes when a nested overflow container scrolls', () => {
    renderMenu(<div data-testid="overflow-container" style={{ overflow: 'auto', maxHeight: 40 }}>
      <p data-testid="nested-scroll-source">nested scroll selection</p>
      <div style={{ height: 200 }} />
    </div>);
    const source = screen.getByTestId('nested-scroll-source');
    selectNodeContents(source);
    openContextMenu(source);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.scroll(screen.getByTestId('overflow-container'));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('restores focus to the invoking element when Escape closes a keyboard-opened menu', () => {
    renderMenu(<button type="button">Keyboard invoker</button>);
    const invoker = screen.getByRole('button', { name: 'Keyboard invoker' });
    invoker.focus();

    fireEvent.contextMenu(invoker, { bubbles: true, cancelable: true, clientX: 0, clientY: 0, detail: 0 });
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(invoker).toHaveFocus();
  });

  it('clamps the menu rectangle inside the viewport at the bottom-right edge', () => {
    vi.stubGlobal('innerWidth', 320);
    vi.stubGlobal('innerHeight', 200);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 120,
      height: 44,
      top: 0,
      right: 120,
      bottom: 44,
      left: 0,
      toJSON: () => ({}),
    });
    renderMenu(<p data-testid="edge-source">edge selection</p>);
    const source = screen.getByTestId('edge-source');
    selectNodeContents(source);

    openContextMenu(source, 319, 199);

    const menu = screen.getByRole('menu');
    const left = Number.parseFloat(menu.style.left);
    const top = Number.parseFloat(menu.style.top);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(left + 120).toBeLessThanOrEqual(window.innerWidth);
    expect(top + 44).toBeLessThanOrEqual(window.innerHeight);
  });
});
