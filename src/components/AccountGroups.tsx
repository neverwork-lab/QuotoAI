import "./accounts.scss";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { PROVIDER_ORDER } from "../types/account";
import type { AccountRecord, ProviderKind } from "../types/account";
import {
  getAccountAvailability,
  getEffectiveRemainingPct,
  type FilterTab,
} from "../dashboard/accountSummary";
import type { CardAppearance } from "../dashboard/cardAppearance";
import { AccountCard } from "./AccountCard";

interface Props {
  accounts: AccountRecord[];
  visibleProviders: ProviderKind[];
  filter: FilterTab;
  appearance: CardAppearance;
  revealAccountNames?: boolean;
  onEdit: (account: AccountRecord) => void;
  onDelete: (account: AccountRecord) => void;
  onReauthorize: (account: AccountRecord) => void;
  onSwitchDesktop?: (account: AccountRecord) => void;
  onLaunchDesktop?: (account: AccountRecord) => void;
  onStats?: (account: AccountRecord) => void;
  switchingAccountId: string | null;
  launchingProvider?: ProviderKind | null;
}

export function AccountGroups({
  accounts,
  visibleProviders,
  filter,
  appearance,
  revealAccountNames = true,
  onEdit,
  onDelete,
  onReauthorize,
  onSwitchDesktop,
  onLaunchDesktop,
  onStats,
  switchingAccountId,
  launchingProvider = null,
}: Props) {
  const { t } = useTranslation();
  // One 1-second clock keeps all live HH:MM:SS countdowns in sync.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  // Show usable accounts first, then exhausted and expired accounts needing action.
  const orderedAccounts = useMemo(() => {
    const visible = new Set(visibleProviders);
    const effectiveQuota = (acc: AccountRecord) =>
      getEffectiveRemainingPct(acc) ?? -1;
    const availabilityTier = (acc: AccountRecord) => {
      const status = getAccountAvailability(acc);
      if (status === "available") return acc.isCurrent ? 0 : 1;
      if (status === "exhausted") return 2;
      if (status === "expired") return 3;
      return 4;
    };

    return accounts
      .map((acc, index) => ({ acc, index }))
      .filter(
        ({ acc }) =>
          visible.has(acc.provider) && (filter !== "in_use" || acc.isCurrent),
      )
      .sort((left, right) => {
        const tierDiff =
          availabilityTier(left.acc) - availabilityTier(right.acc);
        if (tierDiff !== 0) return tierDiff;
        if (availabilityTier(left.acc) <= 1) {
          const quotaDiff =
            effectiveQuota(right.acc) - effectiveQuota(left.acc);
          if (quotaDiff !== 0) return quotaDiff;
        }
        const providerDiff =
          PROVIDER_ORDER.indexOf(left.acc.provider) -
          PROVIDER_ORDER.indexOf(right.acc.provider);
        if (providerDiff !== 0) return providerDiff;
        return left.index - right.index;
      })
      .map(({ acc }) => acc);
  }, [accounts, visibleProviders, filter]);

  return (
    <div className="account-provider-sections">
      {PROVIDER_ORDER.map((provider) => {
        const group = orderedAccounts.filter(
          (account) => account.provider === provider,
        );
        if (group.length === 0) return null;
        return (
          <section
            className="account-provider-section"
            key={provider}
            aria-label={t(`tab_${provider}`)}
          >
            <h2 className="account-provider-heading">
              {t(`tab_${provider}`)}
              <span>{group.length}</span>
            </h2>
            <div className="account-status-sections">
              {(["available", "exhausted", "expired", "unknown"] as const).map(
                (status) => {
                  const statusAccounts = group.filter(
                    (account) => getAccountAvailability(account) === status,
                  );
                  if (statusAccounts.length === 0) return null;
                  return (
                    <section
                      className={`account-status-section status-${status}`}
                      key={status}
                      aria-label={t(`availability_${status}`)}
                    >
                      <h3 className="account-status-heading">
                        <span
                          className="account-status-dot"
                          aria-hidden="true"
                        />
                        {t(`availability_${status}`)}
                        <span className="account-status-count">
                          {statusAccounts.length}
                        </span>
                      </h3>
                      <div className="accounts-flow-grid">
                        {statusAccounts.map((acc) => (
                          <AccountCard
                            key={acc.id}
                            acc={acc}
                            now={now}
                            appearance={appearance}
                            revealAccountNames={revealAccountNames}
                            onEdit={onEdit}
                            onDelete={onDelete}
                            onReauthorize={onReauthorize}
                            onSwitchDesktop={onSwitchDesktop}
                            onLaunchDesktop={onLaunchDesktop}
                            onStats={onStats}
                            switchingAccountId={switchingAccountId}
                            launchingProvider={launchingProvider}
                          />
                        ))}
                      </div>
                    </section>
                  );
                },
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
