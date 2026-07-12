import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { SourceKind } from '../../models/release';

const ownerApiBase: Record<SourceKind, string> = {
  github: 'https://api.github.com/users',
  gitee: 'https://gitee.com/api/v5/users',
};

async function fetchOwnerAvatar(source: SourceKind, owner: string): Promise<string> {
  const response = await fetch(`${ownerApiBase[source]}/${encodeURIComponent(owner)}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Owner lookup failed with HTTP ${response.status}`);

  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || !('avatar_url' in payload)) {
    throw new Error('Owner response has no avatar URL');
  }
  const avatarUrl = payload.avatar_url;
  if (typeof avatarUrl !== 'string' || !avatarUrl.trim()) {
    throw new Error('Owner response has no avatar URL');
  }
  return avatarUrl;
}

export function ProjectAvatar({ source, owner }: { source: SourceKind; owner: string }) {
  const { t } = useI18n();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const avatar = useQuery({
    queryKey: ['owner-avatar', source, owner],
    queryFn: () => fetchOwnerAvatar(source, owner),
    staleTime: Infinity,
  });
  const avatarUrl = avatar.data && avatar.data !== failedUrl ? avatar.data : null;

  return <span
    className={`project-row__source project-row__source--${source}`}
  >
    {avatarUrl
      ? <img src={avatarUrl} alt={t.projectOwnerAvatar(owner)} onError={() => setFailedUrl(avatarUrl)} />
      : source === 'github' ? 'GH' : 'GE'}
  </span>;
}
