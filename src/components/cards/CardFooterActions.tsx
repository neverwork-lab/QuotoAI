import { useTranslation } from "react-i18next";
import {
  ArrowLeftRight,
  ChartLine,
  ExternalLink,
  Loader2,
  MoreHorizontal,
  Pencil,
  Play,
  Trash2,
} from "lucide-react";
import type { AccountRecord, ProviderKind } from "../../types/account";
import { Tooltip } from "../Tooltip";

export interface CardFooterActionsProps {
  acc: AccountRecord;
  preview?: boolean;
  showLaunch: boolean;
  showSwitch: boolean;
  switchI18nKey: "codexSwitch" | "antigravitySwitch" | null;
  showStats: boolean;
  showOpen: boolean;
  showEdit: boolean;
  showDelete: boolean;
  launching: boolean;
  switching: boolean;
  launchingProvider?: ProviderKind | null;
  switchingAccountId?: string | null;
  onLaunchDesktop?: (account: AccountRecord) => void;
  onSwitchDesktop?: (account: AccountRecord) => void;
  onStats?: (account: AccountRecord) => void;
  onOpenUsage: () => void;
  onEdit?: (account: AccountRecord) => void;
  onDelete?: (account: AccountRecord) => void;
}

export function CardFooterActions({
  acc,
  preview,
  showLaunch,
  showSwitch,
  switchI18nKey,
  showStats,
  showOpen,
  showEdit,
  showDelete,
  launching,
  switching,
  launchingProvider,
  switchingAccountId,
  onLaunchDesktop,
  onSwitchDesktop,
  onStats,
  onOpenUsage,
  onEdit,
  onDelete,
}: CardFooterActionsProps) {
  const { t } = useTranslation();

  return (
    <div className="card-footer-actions">
      {showLaunch && (
        <Tooltip
          content={t(
            launching ? "desktopClient.launching" : "desktopClient.launchHint",
          )}
        >
          <button
            type="button"
            className="card-footer-btn account-launch-button"
            aria-label={t("desktopClient.launch")}
            aria-busy={launching}
            disabled={preview || Boolean(launchingProvider)}
            onClick={() => onLaunchDesktop?.(acc)}
          >
            {launching ? (
              <Loader2 size={13} className="spin" aria-hidden="true" />
            ) : (
              <Play size={13} aria-hidden="true" />
            )}
          </button>
        </Tooltip>
      )}
      {showSwitch && switchI18nKey && (
        <Tooltip
          content={t(
            switching
              ? `${switchI18nKey}.switching`
              : `${switchI18nKey}.action`,
          )}
        >
          <button
            type="button"
            className="card-footer-btn account-switch-button"
            aria-label={t(`${switchI18nKey}.action`)}
            aria-busy={switching}
            disabled={preview || Boolean(switchingAccountId)}
            onClick={() => onSwitchDesktop?.(acc)}
          >
            {switching ? (
              <Loader2 size={13} className="spin" aria-hidden="true" />
            ) : (
              <ArrowLeftRight size={13} aria-hidden="true" />
            )}
          </button>
        </Tooltip>
      )}
      {showStats && (
        <Tooltip content={t("quotaStats.open")}>
          <button
            className="card-footer-btn"
            type="button"
            aria-label={t("quotaStats.open")}
            disabled={preview}
            onClick={() => onStats?.(acc)}
          >
            <ChartLine size={13} aria-hidden="true" />
          </button>
        </Tooltip>
      )}
      {(showOpen || showEdit || showDelete) && (
        <details
          className="card-more-actions"
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            ) {
              event.currentTarget.open = false;
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }
          }}
        >
          <summary
            className="card-footer-btn"
            aria-label={t("moreActions")}
            title={t("moreActions")}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </summary>
          <div className="card-more-menu">
            {showOpen && (
              <button
                type="button"
                disabled={preview}
                onClick={(event) => {
                  event.currentTarget
                    .closest("details")
                    ?.removeAttribute("open");
                  onOpenUsage();
                }}
              >
                <ExternalLink size={14} aria-hidden="true" />
                {t("openUsageDashboard")}
              </button>
            )}
            {showEdit && (
              <button
                type="button"
                disabled={preview}
                onClick={(event) => {
                  event.currentTarget
                    .closest("details")
                    ?.removeAttribute("open");
                  onEdit?.(acc);
                }}
              >
                <Pencil size={14} aria-hidden="true" />
                {t("editAccount")}
              </button>
            )}
            {showDelete && (
              <button
                type="button"
                className="danger"
                disabled={preview}
                onClick={(event) => {
                  event.currentTarget
                    .closest("details")
                    ?.removeAttribute("open");
                  onDelete?.(acc);
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
                {t("deleteAccount")}
              </button>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
