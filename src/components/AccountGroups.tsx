import "./accounts.scss";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PROVIDER_ORDER } from "../types/account";
import type { AccountRecord, ProviderKind } from "../types/account";
import type { FilterTab } from "../dashboard/accountSummary";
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
  const gridRef = useRef<HTMLDivElement>(null);
  // One clock keeps all quota windows in sync.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  // Flat list: provider order, then vault add order within each provider.
  const orderedAccounts = useMemo(() => {
    const visible = new Set(visibleProviders);
    return accounts
      .map((acc, index) => ({ acc, index }))
      .filter(
        ({ acc }) =>
          visible.has(acc.provider) && (filter !== "in_use" || acc.isCurrent),
      )
      .sort((left, right) => {
        const providerDiff =
          PROVIDER_ORDER.indexOf(left.acc.provider) -
          PROVIDER_ORDER.indexOf(right.acc.provider);
        if (providerDiff !== 0) return providerDiff;
        return left.index - right.index;
      })
      .map(({ acc }) => acc);
  }, [accounts, visibleProviders, filter]);

  // Keep every card as tall as the tallest one; width still follows the grid.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;

    let frame = 0;
    let lastApplied = "";

    const syncEqualHeight = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const cards = [...grid.querySelectorAll<HTMLElement>(".account-card")];
        if (cards.length === 0) {
          lastApplied = "";
          grid.style.removeProperty("--equal-card-height");
          return;
        }

        // Measure natural content height without the equalized min-height.
        grid.classList.add("is-measuring");
        const tallest = Math.ceil(
          cards.reduce((max, card) => Math.max(max, card.offsetHeight), 0),
        );
        grid.classList.remove("is-measuring");

        const next = tallest > 0 ? `${tallest}px` : "";
        if (next === lastApplied) return;
        lastApplied = next;
        if (next) {
          grid.style.setProperty("--equal-card-height", next);
        } else {
          grid.style.removeProperty("--equal-card-height");
        }
      });
    };

    syncEqualHeight();

    // Only watch grid width — card height changes would loop if observed.
    const resizeObserver = new ResizeObserver(syncEqualHeight);
    resizeObserver.observe(grid);
    window.addEventListener("resize", syncEqualHeight);
    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      window.removeEventListener("resize", syncEqualHeight);
      grid.classList.remove("is-measuring");
      grid.style.removeProperty("--equal-card-height");
    };
  }, [orderedAccounts, appearance, now, switchingAccountId, launchingProvider]);

  return (
    <div className="accounts-flow-grid" ref={gridRef}>
      {orderedAccounts.map((acc) => (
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
