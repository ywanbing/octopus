import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';

const storageKey = 'octopus.sidebar.width';
const initialWidth = 264;
const minimum = 224;
const compact = '(max-width: 960px)';
const maxWidth = () => Math.min(420, Math.max(minimum, window.innerWidth - 640));

export function useSidebarCollapse() {
  const [collapsed, setCollapsed] = useState(() => window.matchMedia(compact).matches);
  useEffect(() => {
    const media = window.matchMedia(compact);
    const change = () => setCollapsed(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  return [collapsed, setCollapsed] as const;
}

type Props = { collapsed: boolean; toggle(): void; controls: string };

export function SidebarSplitter({ collapsed, toggle, controls }: Props) {
  const { locale } = useI18n();
  const [preferred, setPreferred] = useState(() => Number(localStorage.getItem(storageKey)) || initialWidth);
  const [maximum, setMaximum] = useState(maxWidth);
  const width = Math.min(maximum, Math.max(minimum, preferred));
  const drag = useRef<{ start: number; width: number; id: number } | null>(null);

  useEffect(() => {
    const resize = () => setMaximum(maxWidth());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useLayoutEffect(() => {
    const parent = document.getElementById(controls)?.parentElement;
    if (collapsed) drag.current = null;
    if (!parent) return;
    const previous = parent.style.getPropertyValue('--sidebar-width');
    parent.style.setProperty('--sidebar-width', collapsed ? '48px' : `${width}px`);
    return () => { parent.style.setProperty('--sidebar-width', previous); };
  }, [controls, collapsed, width]);

  function resize(next: number, persist = true) {
    const value = Math.min(maximum, Math.max(minimum, Math.round(next)));
    setPreferred(value);
    if (persist) localStorage.setItem(storageKey, String(value));
  }

  if (collapsed) return null;
  return <div className="sidebar-splitter" role="separator" tabIndex={0}
    aria-label={locale.startsWith('zh') ? '调整侧边栏宽度' : 'Resize sidebar'}
    aria-controls={controls} aria-orientation="vertical"
    aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={width}
    title={locale.startsWith('zh') ? '拖动或按左右键调整宽度，双击重置' : 'Drag or use arrow keys to resize. Double-click to reset.'}
    onKeyDown={(event) => {
      switch (event.key) {
        case 'ArrowLeft': resize(width - 8); break;
        case 'ArrowRight': resize(width + 8); break;
        case 'Home': resize(minimum); break;
        case 'End': resize(maximum); break;
        case 'Enter': toggle(); break;
        default: return;
      }
      event.preventDefault();
    }}
    onDoubleClick={() => resize(initialWidth)}
    onPointerDown={(event) => {
      if (event.button !== 0 || drag.current) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { start: event.clientX, width, id: event.pointerId };
    }}
    onPointerMove={(event) => {
      const active = drag.current;
      if (active && active.id === event.pointerId) resize(active.width + event.clientX - active.start, false);
    }}
    onPointerUp={(event) => {
      const active = drag.current;
      if (!active || active.id !== event.pointerId) return;
      resize(active.width + event.clientX - active.start);
      drag.current = null;
    }}
    onLostPointerCapture={() => {
      if (drag.current) setPreferred(drag.current.width);
      drag.current = null;
    }}
  />;
}
