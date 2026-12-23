import "./accounts.scss";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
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

function resolveSymmetricColumns(
  count: number,
  containerWidth: number,
): number {
  const minCardWidth = containerWidth < 680 ? 226 : 268;
  const gap = containerWidth < 680 ? 10 : 16;
  const maxCols = Math.max(
    1,
    Math.min(4, Math.floor((containerWidth + gap) / (minCardWidth + gap))),
  );
  if (count <= maxCols) return Math.max(1, count);
  for (let cols = maxCols; cols >= 2; cols -= 1) {
    if (count % cols === 0) return cols;
  }
  let bestCols = maxCols;
  let bestRemainder = count % maxCols;
  for (let cols = maxCols - 1; cols >= 2; cols -= 1) {
    const rem = count % cols;
    if (rem > bestRemainder) {
      bestRemainder = rem;
      bestCols = cols;
    }
  }
  return bestCols;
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
  const ungroupedGridRef = useRef<HTMLDivElement>(null);
  const [gridWidth, setGridWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1200,
  );
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (filter !== "ungrouped") return;
    const node = ungroupedGridRef.current;
    if (!node) return;
    const update = () => {
      const width = node.getBoundingClientRect().width;
      if (width > 0) setGridWidth(width);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [filter]);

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

  if (filter === "ungrouped") {
    const providerOrderedAccounts = PROVIDER_ORDER.flatMap((provider) =>
      orderedAccounts.filter((account) => account.provider === provider),
    );
    const cols = resolveSymmetricColumns(
      providerOrderedAccounts.length,
      gridWidth,
    );
    return (
      <div
        ref={ungroupedGridRef}
        className={`accounts-flow-grid accounts-flow-grid--ungrouped${providerOrderedAccounts.length === 1 ? " is-single" : ""}`}
        style={{ "--ungrouped-cols": cols } as CSSProperties}
      >
        {providerOrderedAccounts.map((acc) => (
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
    );
  }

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
