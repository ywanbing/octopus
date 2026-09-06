import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { message } from 'antd';
import type { ReactNode } from 'react';
import { useI18n } from '../i18n/I18nProvider';

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  const { t } = useI18n();
  const [messageApi, contextHolder] = message.useMessage();
  return <>
    {contextHolder}
    <a href={href} target="_blank" rel="noreferrer" onClick={(event) => {
      if (!isTauri()) return;
      event.preventDefault();
      void openUrl(href).catch(() => messageApi.error(t.openExternalLinkFailed));
    }}>{children}</a>
  </>;
}
