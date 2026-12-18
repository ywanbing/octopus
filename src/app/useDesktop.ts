import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useRef } from 'react';

export type LeaveGuard = (leave: () => void) => void;

export function useDesktop(tray: boolean, chinese: boolean, warn: (text: string) => void) {
  const guard = useRef<LeaveGuard | null>(null);
  const notify = useRef(warn);
  notify.current = warn;
  const trayReady = useRef(false);
  const registerLeaveGuard = useCallback((next: LeaveGuard | null) => { guard.current = next; }, []);
  const leave = useCallback((proceed: () => void) => {
    if (guard.current) guard.current(proceed);
    else proceed();
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void invoke<boolean>('pending_cleanup').then(pending => {
      if (pending && active) notify.current(chinese ? '部分下载临时文件无法清理，请检查目录权限。下次启动将重试。' : 'Check download folder permissions. Cleanup will retry on next launch.');
    });
    const win = getCurrentWindow();
    const exit = () => leave(() => void win.destroy());
    const unregister = [win.onCloseRequested(event => {
      if (!active) return;
      event.preventDefault();
      if (trayReady.current) void win.hide();
      else exit();
    }), listen('octopus://quit', () => { if (active) exit(); })];
    return () => {
      active = false;
      for (const promise of unregister) void promise.then(fn => fn());
    };
  }, [leave]);
  const trayQueue = useRef(Promise.resolve());
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    trayReady.current = false;
    trayQueue.current = trayQueue.current.then(async () => {
      if (!active) return;
      try {
        await invoke('set_tray', { enabled: tray, chinese });
        if (active) trayReady.current = tray;
      } catch {
        if (active) notify.current(chinese ? '系统托盘不可用，关闭窗口将退出应用。' : 'Tray unavailable. Closing the window will exit Octopus.');
      }
    });
    return () => { active = false; };
  }, [tray, chinese]);
  return { leave, registerLeaveGuard };
}
