import { Dialog } from "./Dialog";
import { useTranslation } from "react-i18next";
import type { AccountRecord } from "../types/account";

interface Props {
  account: AccountRecord;
  onClose: () => void;
  onConfirm: () => void;
}

export function OpenUsageDialog({ account, onClose, onConfirm }: Props) {
  const { t } = useTranslation();
  return (
    <Dialog onClose={onClose} width={380}>
      {(titleId) => (
        <>
          <h2 id={titleId} className="modal-title">
            {t("confirmOpenUsageTitle")}
          </h2>
          <div
            style={{
              fontSize: 13,
              color: "var(--text-secondary)",
              lineHeight: 1.5,
            }}
          >
            {t("confirmOpenUsageDesc", {
              name: account.email || account.name,
            })}
          </div>
          <div className="modal-actions">
            <button className="btn-secondary" type="button" onClick={onClose}>
              {t("cancel")}
            </button>
            <button className="btn-primary" type="button" onClick={onConfirm}>
              {t("confirmOpenUsageBtn")}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
