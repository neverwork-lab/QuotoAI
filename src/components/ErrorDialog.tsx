import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Dialog } from "./Dialog";

interface Props {
  title: string;
  message: string;
  onClose: () => void;
}

export function ErrorDialog({ title, message, onClose }: Props) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard access can be unavailable in restricted contexts; ignore silently.
    }
  };

  return (
    <Dialog onClose={onClose} width={440}>
      {(titleId) => (
        <>
          <div className="error-dialog-header">
            <AlertCircle
              size={18}
              color="var(--red)"
              className="error-dialog-icon"
              aria-hidden="true"
            />
            <h2 id={titleId} className="modal-title">
              {title}
            </h2>
          </div>
          <div className="error-dialog-message" role="alert">
            {message}
          </div>
          <div className="modal-actions">
            <button
              className="btn-secondary error-dialog-copy"
              type="button"
              onClick={() => void handleCopy()}
            >
              {copied ? (
                <>
                  <Check size={13} aria-hidden="true" />
                  {t("errorDialog.copied")}
                </>
              ) : (
                <>
                  <Copy size={13} aria-hidden="true" />
                  {t("errorDialog.copy")}
                </>
              )}
            </button>
            <button
              className="btn-primary"
              type="button"
              autoFocus
              onClick={onClose}
            >
              {t("errorDialog.close")}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
