import { useQuery } from '@tanstack/react-query';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { SourceKind } from '../../models/release';

export function ProjectAvatar({ source, owner }: { source: SourceKind; owner: string }) {
  const { t } = useI18n();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const desktop = isTauri();
  const avatar = useQuery({
    queryKey: ['owner-avatar', source, owner],
    enabled: desktop,
    queryFn: () => invoke<string>('owner_avatar', { source, owner }),
    retry: false,
    staleTime: Infinity,
  });
  const avatarUrl = desktop && avatar.data && avatar.data !== failedUrl
    && /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i.test(avatar.data) ? avatar.data : null;

  return <span
    className={`project-row__source project-row__source--${source}`}
  >
    {avatarUrl
      ? <img src={avatarUrl} alt={t.projectOwnerAvatar(owner)} onError={() => setFailedUrl(avatarUrl)} />
      : source === 'github' ? 'GH' : 'GE'}
  </span>;
}
