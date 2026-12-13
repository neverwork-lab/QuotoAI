import { Dialog } from "./Dialog";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import type { AccountRecord } from "../types/account";

interface Props {
  deletingAccount: AccountRecord;
  deleting: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function DeleteAccountDialog({
  deletingAccount,
  deleting,
  onClose,
  onConfirm,
}: Props) {
  const { t } = useTranslation();
  return (
    <Dialog onClose={onClose} dismissible={!deleting} width={380}>
      {(titleId) => (
        <>
          <h2 id={titleId} className="modal-title">
            {t("confirmDeleteTitle")}
          </h2>
          <div
            style={{
              fontSize: 13,
              color: "var(--text-secondary)",
              lineHeight: 1.5,
            }}
          >
            {t("confirmDeleteDesc", { name: deletingAccount.name })}
          </div>
          <div className="modal-actions">
            <button
              className="btn-secondary"
              disabled={deleting}
              onClick={onClose}
            >
              {t("cancel")}
            </button>
            <button
              className="btn-danger"
              disabled={deleting}
              onClick={onConfirm}
              aria-busy={deleting}
            >
              {deleting ? (
                <>
                  <Loader2 size={14} className="spin" aria-hidden="true" />
                  {t("deletingAccount")}
                </>
              ) : (
                t("confirmDeleteBtn")
              )}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
