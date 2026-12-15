import "./accounts.scss";
import { useTranslation } from "react-i18next";
import { useEffect, useState, type CSSProperties } from "react";
import { PROVIDER_THEMES } from "../types/account";
import type { AccountRecord, ProviderKind } from "../types/account";
import type { FilterTab } from "../dashboard/accountSummary";
import type { CardAppearance } from "../dashboard/cardAppearance";
import { AccountCard } from "./AccountCard";
import { ProviderIcon } from "./ProviderIcon";

interface Props {
  accounts: AccountRecord[];
  visibleProviders: ProviderKind[];
  filter: FilterTab;
  appearance: CardAppearance;
  onEdit: (account: AccountRecord) => void;
  onDelete: (account: AccountRecord) => void;
  onReauthorize: (account: AccountRecord) => void;
  onSwitchAntigravity?: (account: AccountRecord) => void;
  switchingAccountId: string | null;
}

export function AccountGroups({
  accounts,
  visibleProviders,
  filter,
  appearance,
  onEdit,
  onDelete,
  onReauthorize,
  onSwitchAntigravity,
  switchingAccountId,
}: Props) {
  const { t } = useTranslation();
  // One clock keeps all quota windows in sync.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="groups-flow-grid">
      {visibleProviders.map((provider) => {
        const theme = PROVIDER_THEMES[provider];
        const groupAccounts = accounts.filter(
          (a) =>
            a.provider === provider && (filter !== "in_use" || a.isCurrent),
        );
        const count = groupAccounts.length;
        // A filtered provider gets the full row. In the overview, its card count
        // determines how much space it requests in the outer grid.
        const spanClass =
          filter !== "all" || count >= 4
            ? "span-full"
            : count === 3
              ? "span-3"
              : count === 2
                ? "span-2"
                : "span-1";
        return (
          <section
            key={provider}
            className={`provider-group-box ${spanClass}`}
            style={{
              borderColor: theme.softBg.replace(/[\d.]+\)$/, "0.32)"),
            }}
          >
            <div className="group-box-header">
              <div className="group-box-title">
                <span
                  style={{ color: theme.badgeText, display: "inline-flex" }}
                >
                  <ProviderIcon provider={provider} size={16} />
                </span>
                <span>{t(`providerTitle_${provider}`)}</span>
                <span
                  className="group-box-count"
                  style={{ background: theme.softBg, color: theme.badgeText }}
                >
                  {count}
                </span>
              </div>
            </div>

            <div
              className="group-cards-grid"
              style={
                { "--row-card-count": Math.min(4, count) } as CSSProperties
              }
            >
              {groupAccounts.map((acc) => (
                <AccountCard
                  key={acc.id}
                  acc={acc}
                  now={now}
                  appearance={appearance}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  onReauthorize={onReauthorize}
                  onSwitchAntigravity={onSwitchAntigravity}
                  switchingAccountId={switchingAccountId}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
