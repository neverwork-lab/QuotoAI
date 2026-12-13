import { Dialog } from "./Dialog";
import { useTranslation } from "react-i18next";
import { ExternalLink, FolderInput, Loader2, LogIn, X } from "lucide-react";
import { useRef, useState } from "react";
import { PROVIDER_ORDER, PROVIDER_THEMES } from "../types/account";
import type { ProviderKind } from "../types/account";
import { hasOAuth } from "../dashboard/accountSummary";
import type { PendingUiAuth } from "../dashboard/useAccountDashboard";
import { ProviderIcon } from "./ProviderIcon";
import { AntigravityOAuthSetup } from "./AntigravityOAuthSetup";
import { antigravityOAuthIsConfigured } from "../services/tauriApi";

interface Props {
  providerCounts: Record<ProviderKind, number>;
  busy: boolean;
  pendingAuth: PendingUiAuth | null;
  /** Enables the demo provider and simulated login completion. */
  simulation: boolean;
  onClose: () => void;
  onCancel: () => void;
  onStart: (provider: ProviderKind, mode: PendingUiAuth["mode"]) => void;
  onImport: (provider: ProviderKind) => void;
  onSimulate: (provider: ProviderKind) => void;
}

export function AddAccountDialog({
  providerCounts,
  busy,
  pendingAuth,
  simulation,
  onClose,
  onCancel,
  onStart,
  onImport,
  onSimulate,
}: Props) {
  const { t } = useTranslation();
  const [settingUpGoogle, setSettingUpGoogle] = useState(false);
  const [checkingGoogle, setCheckingGoogle] = useState(false);
  const [configurationError, setConfigurationError] = useState<string | null>(
    null,
  );
  const closed = useRef(false);

  function close() {
    closed.current = true;
    onClose();
  }

  async function startGoogle() {
    if (simulation) {
      onStart("antigravity", "oauth");
      return;
    }
    setCheckingGoogle(true);
    setConfigurationError(null);
    try {
      const configured = await antigravityOAuthIsConfigured();
      if (closed.current) return;
      if (configured) onStart("antigravity", "oauth");
      else setSettingUpGoogle(true);
    } catch (problem) {
      setConfigurationError(String(problem));
    } finally {
      setCheckingGoogle(false);
    }
  }

  return (
    <Dialog onClose={close} className={settingUpGoogle ? "" : "auth-wide"}>
      {(titleId) => (
        <>
          <div className="modal-header">
            <h2 id={titleId} className="modal-title">
              {t(settingUpGoogle ? "antigravitySetupTitle" : "modalTitle")}
            </h2>
            <button
              className="icon-btn"
              aria-label={t("cancel")}
              onClick={close}
            >
              <X size={14} />
            </button>
          </div>
          {!settingUpGoogle && (
            <div className="modal-subtitle">{t("modalSubtitle")}</div>
          )}
          {configurationError && <p role="alert">{configurationError}</p>}

          {settingUpGoogle ? (
            <AntigravityOAuthSetup
              fieldPrefix={titleId}
              onBack={() => setSettingUpGoogle(false)}
              onConfigured={() => {
                if (closed.current) return;
                setSettingUpGoogle(false);
                onStart("antigravity", "oauth");
              }}
            />
          ) : pendingAuth ? (
            <div className="oauth-pending-box">
              <Loader2 size={24} color="#38bdf8" className="spin" />
              <div style={{ fontSize: 13 }}>
                {pendingAuth.mode === "device-code"
                  ? t("waitingDeviceCode")
                  : t("waitingOAuth")}
              </div>
              {pendingAuth.userCode && (
                <div className="device-code-pill">{pendingAuth.userCode}</div>
              )}
              <div className="modal-actions">
                <button className="btn-secondary" onClick={onCancel}>
                  {t("cancelAuth")}
                </button>
                {simulation && (
                  <button
                    className="btn-primary"
                    onClick={() => onSimulate(pendingAuth.provider)}
                  >
                    <ExternalLink
                      size={12}
                      style={{ marginRight: 5, verticalAlign: "-1px" }}
                    />
                    {t("simCompleteAuth")}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="auth-provider-grid">
              {PROVIDER_ORDER.filter(
                (provider) => simulation || provider !== "muse",
              ).map((provider) => {
                const count = providerCounts[provider];
                const theme = PROVIDER_THEMES[provider];
                const supportsOAuth = hasOAuth(provider);
                const isAntigravity = provider === "antigravity";
                return (
                  <div
                    key={provider}
                    className="auth-provider-card"
                    style={
                      count > 0 ? { borderColor: theme.border } : undefined
                    }
                  >
                    <div className="auth-provider-top">
                      <div>
                        <div className="auth-provider-name">
                          <span
                            style={{
                              color: theme.badgeText,
                              display: "inline-flex",
                            }}
                          >
                            <ProviderIcon provider={provider} size={15} />
                          </span>
                          {t(`providerTitle_${provider}`)}
                        </div>
                        <div className="auth-provider-desc">
                          {t(`providerDesc_${provider}`)}
                        </div>
                      </div>
                      {count > 0 && (
                        <span
                          className="auth-badge"
                          style={{
                            background: theme.softBg,
                            color: theme.badgeText,
                            border: `1px solid ${theme.border}`,
                          }}
                        >
                          {t(
                            isAntigravity
                              ? "addedAccountCount"
                              : "authorizedCount",
                            {
                              count,
                            },
                          )}
                        </span>
                      )}
                    </div>
                    <div className="auth-actions-row">
                      {supportsOAuth ? (
                        <>
                          <button
                            className="btn-outline-brand"
                            style={{
                              background: theme.softBg,
                              border: `1px solid ${theme.border}`,
                              color: theme.badgeText,
                            }}
                            disabled={busy || checkingGoogle}
                            onClick={() => {
                              if (isAntigravity) {
                                void startGoogle();
                                return;
                              }
                              onStart(
                                provider,
                                provider === "copilot"
                                  ? "device-code"
                                  : "oauth",
                              );
                            }}
                          >
                            <LogIn size={13} />
                            {isAntigravity
                              ? t("antigravityBrowserAuth")
                              : count > 0
                                ? t("authAddMoreBtn")
                                : t("authLoginBtn")}
                          </button>
                          {isAntigravity && !simulation && (
                            <button
                              className="icon-btn"
                              disabled={busy || checkingGoogle}
                              onClick={() => {
                                setConfigurationError(null);
                                setSettingUpGoogle(true);
                              }}
                            >
                              {t("antigravitySetupButton")}
                            </button>
                          )}
                          <button
                            className="icon-btn"
                            disabled={busy}
                            onClick={() => onImport(provider)}
                          >
                            <FolderInput size={12} />
                            {t("importLocalBtn")}
                          </button>
                        </>
                      ) : (
                        <button
                          className="btn-outline-brand"
                          style={{
                            background: theme.softBg,
                            border: `1px solid ${theme.border}`,
                            color: theme.badgeText,
                          }}
                          disabled={busy}
                          onClick={() => onImport(provider)}
                        >
                          <FolderInput size={13} />
                          {t("importLocalBtn")}
                        </button>
                      )}
                    </div>
                    {(!supportsOAuth || isAntigravity) && (
                      <div className="auth-hint">
                        {t(
                          isAntigravity
                            ? "antigravityImportHint"
                            : "importHint",
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
