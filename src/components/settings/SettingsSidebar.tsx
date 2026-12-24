import {
  LayoutTemplate,
  Palette,
  PanelTop,
  Settings2,
  ShieldCheck,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  isTrayProviderVisible,
  type TrayAppearance,
} from "../../dashboard/trayAppearance";
import { ProviderIcon } from "../ProviderIcon";
import {
  SETTINGS_NAV_ITEMS,
  SETTINGS_PROVIDERS,
  type SettingsNavId,
} from "./settingsShared";

interface SettingsSidebarProps {
  titleId: string;
  activeNav: SettingsNavId;
  trayDraft: TrayAppearance;
  onSelectNav: (nav: SettingsNavId) => void;
}

export function SettingsSidebar({
  titleId,
  activeNav,
  trayDraft,
  onSelectNav,
}: SettingsSidebarProps) {
  const { t } = useTranslation();

  return (
    <aside className="settings-nav">
      <h2 id={titleId} className="settings-nav-title">
        {t("cardStyle.title")}
      </h2>
      <nav
        className="settings-nav-tabs"
        aria-label={t("cardStyle.title")}
        onKeyDown={(event) => {
          const index = SETTINGS_NAV_ITEMS.indexOf(activeNav);
          const last = SETTINGS_NAV_ITEMS.length - 1;
          const next = {
            ArrowUp: index === 0 ? last : index - 1,
            ArrowDown: index === last ? 0 : index + 1,
            Home: 0,
            End: last,
          }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          const value = SETTINGS_NAV_ITEMS[next];
          onSelectNav(value);
          document.getElementById(`${titleId}-nav-${value}`)?.focus();
        }}
      >
        <button
          id={`${titleId}-nav-general`}
          type="button"
          className={activeNav === "general" ? "is-active" : undefined}
          aria-current={activeNav === "general" ? "page" : undefined}
          onClick={() => onSelectNav("general")}
        >
          <Settings2 size={15} aria-hidden="true" />
          {t("cardStyle.tabGeneral")}
        </button>
        <button
          id={`${titleId}-nav-auth`}
          type="button"
          className={activeNav === "auth" ? "is-active" : undefined}
          aria-current={activeNav === "auth" ? "page" : undefined}
          onClick={() => onSelectNav("auth")}
        >
          <ShieldCheck size={15} aria-hidden="true" />
          {t("cardStyle.tabAuth")}
        </button>

        <div className="settings-nav-group" role="presentation">
          <div className="settings-nav-group-label">
            {t("cardStyle.navCardGroup")}
          </div>
          <button
            id={`${titleId}-nav-card-theme`}
            type="button"
            className={activeNav === "card-theme" ? "is-active" : undefined}
            aria-current={activeNav === "card-theme" ? "page" : undefined}
            onClick={() => onSelectNav("card-theme")}
          >
            <Palette size={15} aria-hidden="true" />
            {t("cardStyle.navCardTheme")}
          </button>
          <button
            id={`${titleId}-nav-card-common`}
            type="button"
            className={activeNav === "card-common" ? "is-active" : undefined}
            aria-current={activeNav === "card-common" ? "page" : undefined}
            onClick={() => onSelectNav("card-common")}
          >
            <LayoutTemplate size={15} aria-hidden="true" />
            {t("cardStyle.navCardCommon")}
          </button>
          {SETTINGS_PROVIDERS.map((value) => {
            const id = `card:${value}` as const;
            return (
              <button
                key={id}
                id={`${titleId}-nav-${id}`}
                type="button"
                className={activeNav === id ? "is-active" : undefined}
                aria-current={activeNav === id ? "page" : undefined}
                onClick={() => onSelectNav(id)}
              >
                <ProviderIcon provider={value} size={15} />
                {t(`tab_${value}`)}
              </button>
            );
          })}
        </div>

        <div className="settings-nav-group" role="presentation">
          <div className="settings-nav-group-label">
            {t("cardStyle.navTrayGroup")}
          </div>
          <button
            id={`${titleId}-nav-tray-common`}
            type="button"
            className={activeNav === "tray-common" ? "is-active" : undefined}
            aria-current={activeNav === "tray-common" ? "page" : undefined}
            onClick={() => onSelectNav("tray-common")}
          >
            <PanelTop size={15} aria-hidden="true" />
            {t("cardStyle.navTrayCommon")}
          </button>
          {SETTINGS_PROVIDERS.map((value) => {
            const id = `tray:${value}` as const;
            const visible = isTrayProviderVisible(value, trayDraft);
            return (
              <button
                key={id}
                id={`${titleId}-nav-${id}`}
                type="button"
                className={`${activeNav === id ? "is-active" : ""}${visible ? "" : " is-dimmed"}`}
                aria-current={activeNav === id ? "page" : undefined}
                onClick={() => onSelectNav(id)}
              >
                <ProviderIcon provider={value} size={15} />
                <span>{t(`tab_${value}`)}</span>
                {!visible && <small>{t("trayStyle.providerHidden")}</small>}
              </button>
            );
          })}
        </div>
      </nav>
    </aside>
  );
}
