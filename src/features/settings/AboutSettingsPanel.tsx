import { CopyOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { getVersion } from '@tauri-apps/api/app';
import { isTauri } from '@tauri-apps/api/core';
import { Tooltip } from 'antd';
import { useState } from 'react';
import { version as previewVersion } from '../../../src-tauri/tauri.conf.json';
import { ExternalLink } from '../../components/ExternalLink';
import { useI18n } from '../../i18n/I18nProvider';

export function AboutSettingsPanel() {
  const { t } = useI18n();
  const versionQuery = useQuery({
    queryKey: ['app-version'],
    queryFn: async () => {
      const version = isTauri() ? await getVersion() : previewVersion;
      if (!version.trim()) throw new Error('App version unavailable');
      return version;
    },
    retry: false,
    staleTime: Infinity,
  });
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copying' | 'success' | 'error'>('idle');
  const version = versionQuery.data;

  const copyVersion = async () => {
    if (!version || copyStatus === 'copying') return;
    setCopyStatus('copying');
    try {
      await navigator.clipboard.writeText(`Octopus v${version}`);
      setCopyStatus('success');
    } catch {
      setCopyStatus('error');
    }
  };

  return <section className="settings-panel settings-panel--about" aria-labelledby="about-settings-heading">
    <header className="settings-detail__header">
      <h1 id="about-settings-heading">{t.aboutSettings}</h1>
    </header>
    <h2 className="about-settings__name">Octopus</h2>
    <dl className="about-settings__details">
      <div>
        <dt>{t.appVersion}</dt>
        <dd>
          <div className="about-settings__version">
            {versionQuery.isPending && <span role="status">{t.loadingAppVersion}</span>}
            {versionQuery.isError && <span role="alert">{t.appVersionLoadFailed}</span>}
            {version && <span className="about-settings__version-text">v{version}</span>}
            <Tooltip title={t.copyVersionInfo}>
              <button className="about-settings__copy" type="button" aria-label={t.copyVersionInfo}
                disabled={!version || copyStatus === 'copying'} onClick={() => void copyVersion()}>
                <CopyOutlined aria-hidden="true" />
              </button>
            </Tooltip>
            {versionQuery.isError && <button className="settings-retry" type="button"
              disabled={versionQuery.isFetching} onClick={() => void versionQuery.refetch()}>{t.retry}</button>}
          </div>
          {copyStatus === 'success' && <p className="about-settings__feedback" role="status">{t.versionInfoCopied}</p>}
          {copyStatus === 'error' && <p className="about-settings__feedback about-settings__feedback--error" role="alert">{t.versionInfoCopyFailed}</p>}
        </dd>
      </div>
      <div>
        <dt>{t.projectHomepage}</dt>
        <dd><ExternalLink href="https://gitee.com/work-cat/octopus">https://gitee.com/work-cat/octopus</ExternalLink></dd>
      </div>
    </dl>
  </section>;
}
