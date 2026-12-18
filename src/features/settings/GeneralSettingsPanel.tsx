import { Radio } from 'antd';
import { useI18n } from '../../i18n/I18nProvider';
import type { LocaleMode } from '../../i18n/messages';

export function GeneralSettingsPanel({ generalExtras }: { generalExtras?: React.ReactNode }) {
  const { mode, setMode, t } = useI18n();
  return <section className="settings-panel" aria-labelledby="general-settings-heading">
    <header className="settings-detail__header">
      <h1 id="general-settings-heading">{t.generalSettings}</h1>
      <p>{t.generalSettingsDescription}</p>
    </header>
    <section className="settings-section settings-section--language" aria-labelledby="settings-language-heading" aria-describedby="settings-language-description">
      <div>
        <h2 id="settings-language-heading">{t.language}</h2>
        <p id="settings-language-description">{t.languageDescription}</p>
      </div>
      <Radio.Group value={mode} onChange={(event) => setMode(event.target.value as LocaleMode)}>
        <Radio value="system">{t.languageSystem}</Radio>
        <Radio value="zh-CN">{t.languageChinese}</Radio>
        <Radio value="en">{t.languageEnglish}</Radio>
      </Radio.Group>
    </section>
    {generalExtras}
  </section>;
}
