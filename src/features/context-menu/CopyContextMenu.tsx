import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';

type MenuState = {
  text: string;
  x: number;
  y: number;
  error: boolean;
  version: number;
};

function selectedText(target: EventTarget | null): string {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const start = target.selectionStart;
    const end = target.selectionEnd;
    return start === null || end === null ? '' : target.value.slice(start, end);
  }
  if (!(target instanceof Node)) return '';
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return '';
  for (let index = 0; index < selection.rangeCount; index += 1) {
    try {
      if (selection.getRangeAt(index).intersectsNode(target)) return selection.toString();
    } catch {
      return '';
    }
  }
  return '';
}

export function CopyContextMenu() {
  const { t } = useI18n();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const versionRef = useRef(0);
  const invokerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const close = () => {
      versionRef.current += 1;
      setMenu(null);
    };
    const handleContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      const version = versionRef.current + 1;
      versionRef.current = version;
      invokerRef.current = event.target instanceof HTMLElement
        ? event.target
        : event.target instanceof Node ? event.target.parentElement : null;
      setMenu({
        text: selectedText(event.target),
        x: event.clientX,
        y: event.clientY,
        error: false,
        version,
      });
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && event.target instanceof Node && !menuRef.current.contains(event.target)) close();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const invoker = invokerRef.current;
      close();
      if (invoker?.isConnected) invoker.focus();
    };

    document.addEventListener('contextmenu', handleContextMenu, true);
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('scroll', close, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close);
    return () => {
      document.removeEventListener('contextmenu', handleContextMenu, true);
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('scroll', close, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close);
    };
  }, []);

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!menu || !element) return;
    const bounds = element.getBoundingClientRect();
    const x = Math.min(Math.max(0, menu.x), Math.max(0, window.innerWidth - bounds.width));
    const y = Math.min(Math.max(0, menu.y), Math.max(0, window.innerHeight - bounds.height));
    if (x !== menu.x || y !== menu.y) {
      setMenu((current) => current && current.version === menu.version ? { ...current, x, y } : current);
      return;
    }
    if (menu.text) copyRef.current?.focus();
    else element.focus();
  }, [menu]);

  if (!menu) return null;

  const copy = async () => {
    const version = menu.version;
    try {
      await writeText(menu.text);
      if (versionRef.current === version) {
        versionRef.current += 1;
        setMenu(null);
      }
    } catch {
      if (versionRef.current === version) {
        setMenu((current) => current && current.version === version ? { ...current, error: true } : current);
      }
    }
  };

  return <div
    ref={menuRef}
    className="copy-context-menu"
    role="menu"
    aria-label={t.copy}
    tabIndex={-1}
    style={{ left: menu.x, top: menu.y }}
  >
    <button
      ref={copyRef}
      className="copy-context-menu__item"
      type="button"
      role="menuitem"
      disabled={!menu.text}
      onClick={copy}
    >
      {t.copy}
    </button>
    {menu.error && <p className="copy-context-menu__error" role="alert">{t.copyFailed}</p>}
  </div>;
}
