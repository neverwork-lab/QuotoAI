import { Dialog } from "./Dialog";
import { useTranslation } from "react-i18next";
import { ExternalLink, FolderInput, Loader2, LogIn, X } from "lucide-react";
import { PROVIDER_ORDER, PROVIDER_THEMES } from "../types/account";
import type { ProviderKind } from "../types/account";
import { hasOAuth } from "../dashboard/accountSummary";
import type { PendingUiAuth } from "../dashboard/useAccountDashboard";
import { ProviderIcon } from "./ProviderIcon";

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
  function close() {
    onClose();
  }

  return (
    <Dialog onClose={close} className="auth-wide">
      {(titleId) => (
        <>
          <div className="modal-header">
            <h2 id={titleId} className="modal-title">
              {t("modalTitle")}
            </h2>
            <button
              className="icon-btn"
              aria-label={t("cancel")}
              onClick={close}
            >
              <X size={14} />
            </button>
          </div>
          <div className="modal-subtitle">{t("modalSubtitle")}</div>

          {pendingAuth ? (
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
                const isCursor = provider === "cursor";
                return (
                  <div
                    key={provider}
                    className="auth-provider-card"
                    style={
                      count > 0 ? { borderColor: theme.border } : undefined
                    }
                  >
                    <div className="auth-provider-top">
                      <div className="auth-provider-name">
                        <span
                          style={{
                            color: theme.badgeText,
                            display: "inline-flex",
                          }}
                        >
                          <ProviderIcon provider={provider} size={18} />
                        </span>
                        {t(`providerTitle_${provider}`)}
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
                    <div className="auth-provider-body">
                      <div className="auth-provider-desc">
                        {t(`providerDesc_${provider}`)}
                      </div>
                      {(!supportsOAuth || isAntigravity || isCursor) && (
                        <div className="auth-hint">
                          {t(
                            isAntigravity
                              ? "antigravityImportHint"
                              : isCursor
                                ? "cursorImportHint"
                                : "importHint",
                          )}
                        </div>
                      )}
                    </div>
                    <div
                      className={`auth-actions-row${supportsOAuth ? "" : " auth-actions-row--import-only"}`}
                    >
                      {supportsOAuth ? (
                        <>
                          <button
                            className="btn-outline-brand"
                            style={{
                              background: theme.softBg,
                              border: `1px solid ${theme.border}`,
                              color: theme.badgeText,
                            }}
                            disabled={busy}
                            onClick={() => {
                              if (isAntigravity) {
                                onStart("antigravity", "oauth");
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
                            {count > 0
                              ? t("authAddMoreBtn")
                              : t("authLoginBtn")}
                          </button>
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
