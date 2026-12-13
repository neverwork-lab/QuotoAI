import { ExternalLink, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AccountRecord } from "../types/account";
import type { PendingUiAuth } from "../dashboard/useAccountDashboard";
import { hasOAuth } from "../dashboard/accountSummary";
import { Dialog } from "./Dialog";

interface Props {
  account: AccountRecord;
  pendingAuth: PendingUiAuth | null;
  onClose: () => void;
  onOpenHelp?: () => void;
}

export function ReauthorizeDialog({
  account,
  pendingAuth,
  onClose,
  onOpenHelp,
}: Props) {
  const { t } = useTranslation();

  return (
    <Dialog onClose={onClose} width={440}>
      {(titleId) => (
        <>
          <h2 id={titleId} className="modal-title">
            {t("signInAgainTitle")}
          </h2>
          <p className="modal-subtitle">
            {t(
              hasOAuth(account.provider)
                ? "signInAgainBrowserDesc"
                : "signInAgainLocalDesc",
              {
                provider: t(`providerTitle_${account.provider}`),
                account: account.email || account.name,
              },
            )}
          </p>
          <div className="oauth-pending-box" role="status">
            <Loader2 size={18} className="spin" />
            {t("signInAgainWaiting")}
            {pendingAuth?.userCode && (
              <div className="device-code-pill">{pendingAuth.userCode}</div>
            )}
          </div>
          <div className="modal-actions auth-actions-row">
            {onOpenHelp && (
              <button className="icon-btn" type="button" onClick={onOpenHelp}>
                <ExternalLink size={13} />
                {t("signInAgainHelp")}
              </button>
            )}
            <button className="btn-secondary" type="button" onClick={onClose}>
              {t("cancel")}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
