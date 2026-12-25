/**
 * IRON RULE (see AGENTS.md):
 * Never overwrite or break existing homepage card themes (`modern`, `classic`, etc.).
 * Before changing card visuals/layout, confirm whether to add a new theme or
 * maintain one specific theme, and keep all changes strictly isolated to that theme.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PROVIDER_THEMES,
  PROVIDER_USAGE_DASHBOARD_URLS,
} from "../types/account";
import type { AccountRecord, ProviderKind } from "../types/account";
import { supportsDesktopLaunch } from "../services/tauriApi";
import {
  maskAccountLabel,
  resolveAccountPrefix,
} from "../dashboard/accountIdentity";
import {
  getAccountAvailability,
  getEffectiveRemainingPct,
  isFreePlan,
} from "../dashboard/accountSummary";
import {
  isQuotaVisible,
  resolveCardTheme,
  type CardAppearance,
} from "../dashboard/cardAppearance";
import { OpenUsageDialog } from "./OpenUsageDialog";
import { CardFooterActions } from "./cards/CardFooterActions";
import { ClassicAccountCard } from "./cards/ClassicAccountCard";
import { ModernAccountCard } from "./cards/ModernAccountCard";
import {
  formatPrice,
  getPlanTier,
  openUsageDashboard,
} from "./cards/cardHelpers";

interface Props {
  acc: AccountRecord;
  now: number;
  appearance: CardAppearance;
  revealAccountNames?: boolean;
  preview?: boolean;
  refreshing?: boolean;
  onRefresh?: (account: AccountRecord) => void;
  onEdit?: (account: AccountRecord) => void;
  onDelete?: (account: AccountRecord) => void;
  onReauthorize?: (account: AccountRecord) => void;
  onSwitchDesktop?: (account: AccountRecord) => void;
  onLaunchDesktop?: (account: AccountRecord) => void;
  onStats?: (account: AccountRecord) => void;
  switchingAccountId?: string | null;
  launchingProvider?: ProviderKind | null;
}

export function AccountCard({
  acc,
  now,
  appearance,
  revealAccountNames = true,
  preview,
  refreshing = false,
  onRefresh,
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
  const [confirmUsage, setConfirmUsage] = useState(false);
  const theme = PROVIDER_THEMES[acc.provider];
  const usageUrl = PROVIDER_USAGE_DASHBOARD_URLS[acc.provider];
  const showLaunch =
    Boolean(onLaunchDesktop) &&
    supportsDesktopLaunch(acc.provider) &&
    !appearance.actions?.includes("launch");
  const showOpen =
    Boolean(usageUrl) &&
    !acc.authExpired &&
    !appearance.actions?.includes("open");
  const showStats =
    Boolean(onStats || preview) && !appearance.actions?.includes("stats");
  const showEdit = !appearance.actions?.includes("edit");
  const showDelete = !appearance.actions?.includes("delete");
  const showPlan =
    Boolean(acc.plan) && !appearance.membership?.includes("plan");
  const priceLabel = !appearance.membership?.includes("price")
    ? formatPrice(acc, t)
    : null;
  const showRenewal =
    !isFreePlan(acc.plan) &&
    Boolean(acc.renewalDate) &&
    !appearance.membership?.includes("renewal");
  const switchI18nKey =
    acc.provider === "codex"
      ? "codexSwitch"
      : acc.provider === "antigravity"
        ? "antigravitySwitch"
        : null;
  // Codex keeps the switch entry available for reauthorization.
  const showSwitch =
    Boolean(switchI18nKey && onSwitchDesktop) &&
    !acc.isCurrent &&
    (acc.provider === "codex" || !acc.authExpired);
  const switching = switchingAccountId === acc.id;
  const launching = launchingProvider === acc.provider;
  const singleWindowReset =
    acc.bars.length === 1 ? acc.resetTimeIso : undefined;
  const hasFooterActions =
    showLaunch || showSwitch || showOpen || showStats || showEdit || showDelete;
  const { label: accountPrefix, brand: mailboxBrand } = resolveAccountPrefix(
    acc.name,
    acc.email,
  );
  const displayPrefix = revealAccountNames
    ? accountPrefix
    : maskAccountLabel(accountPrefix);
  const accountAddress = acc.email?.trim() || acc.name;
  const displayAddress = revealAccountNames
    ? accountAddress
    : maskAccountLabel(accountAddress);
  const identityHint = revealAccountNames
    ? [acc.name, acc.email, mailboxBrand === "Apple" ? t("appleRelayHint") : ""]
        .filter(Boolean)
        .join("\n")
    : displayPrefix;
  const visibleBars = acc.bars.filter((bar) =>
    isQuotaVisible(acc.provider, bar.labelKey, appearance),
  );
  const heroPct = getEffectiveRemainingPct(acc);
  const availabilityStatus = getAccountAvailability(acc);
  const isExpired = Boolean(acc.authExpired);
  const isExhausted = availabilityStatus === "exhausted";
  const isLowQuota =
    availabilityStatus === "available" && heroPct !== null && heroPct <= 30;
  const planTier = getPlanTier(acc.plan);
  const quotaDenied =
    acc.provider === "antigravity" &&
    Boolean(acc.lastError?.includes("HTTP 403"));
  const missingWeekly =
    acc.provider === "antigravity" &&
    !acc.stale &&
    acc.bars.length > 0 &&
    !acc.bars.some(
      (bar) =>
        bar.labelKey === "agGeminiWeekly" || bar.labelKey === "agClaudeWeekly",
    );

  const footerActions = (
    <CardFooterActions
      acc={acc}
      preview={preview}
      showLaunch={showLaunch}
      showSwitch={showSwitch}
      switchI18nKey={switchI18nKey}
      showStats={showStats}
      showOpen={showOpen}
      showEdit={showEdit}
      showDelete={showDelete}
      launching={launching}
      switching={switching}
      launchingProvider={launchingProvider}
      switchingAccountId={switchingAccountId}
      onLaunchDesktop={onLaunchDesktop}
      onSwitchDesktop={onSwitchDesktop}
      onStats={onStats}
      onOpenUsage={() => setConfirmUsage(true)}
      onEdit={onEdit}
      onDelete={onDelete}
    />
  );

  const usageDialog =
    confirmUsage && usageUrl ? (
      <OpenUsageDialog
        account={acc}
        onClose={() => setConfirmUsage(false)}
        onConfirm={() => {
          setConfirmUsage(false);
          void openUsageDashboard(usageUrl);
        }}
      />
    ) : null;

  if (resolveCardTheme(appearance) === "classic") {
    return (
      <ClassicAccountCard
        acc={acc}
        now={now}
        appearance={appearance}
        theme={theme}
        preview={preview}
        displayAddress={displayAddress}
        mailboxBrand={mailboxBrand}
        identityHint={identityHint}
        showPlan={showPlan}
        priceLabel={priceLabel}
        showRenewal={showRenewal}
        hasFooterActions={hasFooterActions}
        visibleBars={visibleBars}
        singleWindowReset={singleWindowReset}
        onReauthorize={onReauthorize}
        footerActions={footerActions}
        usageDialog={usageDialog}
      />
    );
  }

  return (
    <ModernAccountCard
      acc={acc}
      now={now}
      appearance={appearance}
      theme={theme}
      preview={preview}
      refreshing={refreshing}
      onRefresh={onRefresh}
      displayPrefix={displayPrefix}
      displayAddress={displayAddress}
      identityHint={identityHint}
      showPlan={showPlan}
      planTier={planTier}
      priceLabel={priceLabel}
      showRenewal={showRenewal}
      hasFooterActions={hasFooterActions}
      visibleBars={visibleBars}
      singleWindowReset={singleWindowReset}
      availabilityStatus={availabilityStatus}
      heroPct={heroPct}
      isExpired={isExpired}
      isExhausted={isExhausted}
      isLowQuota={isLowQuota}
      quotaDenied={quotaDenied}
      missingWeekly={missingWeekly}
      onReauthorize={onReauthorize}
      footerActions={footerActions}
      usageDialog={usageDialog}
    />
  );
}
