import {
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import * as api from "../services/tauriApi";
import type { AccountRecord } from "../types/account";
import type { PendingUiAuth } from "./accountDashboardHelpers";
import { formatErrorMessage } from "./errorFormatting";

interface UseOAuthPollingOptions {
  pendingAuth: PendingUiAuth | null;
  reauthorizingAccount: AccountRecord | null;
  reauthorizingRef: MutableRefObject<boolean>;
  enqueueAccountRequest: <T>(operation: () => Promise<T>) => Promise<T>;
  reloadAccounts: () => Promise<AccountRecord[]>;
  setRealAccounts: Dispatch<SetStateAction<AccountRecord[]>>;
  setPendingAuth: Dispatch<SetStateAction<PendingUiAuth | null>>;
  setShowAddModal: Dispatch<SetStateAction<boolean>>;
  setReauthorizingAccount: Dispatch<SetStateAction<AccountRecord | null>>;
  showToast: (msg: string) => void;
  showError: (message: string, title?: string) => void;
}

export function useOAuthPolling({
  pendingAuth,
  reauthorizingAccount,
  reauthorizingRef,
  enqueueAccountRequest,
  reloadAccounts,
  setRealAccounts,
  setPendingAuth,
  setShowAddModal,
  setReauthorizingAccount,
  showToast,
  showError,
}: UseOAuthPollingOptions) {
  const { t } = useTranslation();

  // Wait for each request before scheduling the next poll. Cleanup also
  // invalidates a response that arrives after the session changes.
  useEffect(() => {
    const sessionId = pendingAuth?.sessionId;
    if (!sessionId) return;

    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const session = await api.pollOAuthLogin(sessionId);
        if (!active) return;
        if (session.status === "pending") {
          timer = window.setTimeout(poll, 1500);
          return;
        }
        if (session.status === "completed" && session.account) {
          const account = session.account;
          if (reauthorizingAccount) {
            await enqueueAccountRequest(async () => {
              if (!active) return;
              setRealAccounts((previous) =>
                previous.map((saved) =>
                  saved.id === account.id ? account : saved,
                ),
              );
            });
          } else {
            await reloadAccounts();
          }
          if (!active) return;
          setPendingAuth(null);
          setShowAddModal(false);
          setReauthorizingAccount(null);
          reauthorizingRef.current = false;
          if (account.provider === "antigravity" && account.stale) {
            showError(
              t("antigravityQuotaNotLoaded", {
                name: account.name,
                error: account.lastError,
              }),
            );
          } else {
            showToast(
              t(reauthorizingAccount ? "signedInAgainToast" : "addedToast", {
                name: account.name,
              }),
            );
          }
        } else {
          setPendingAuth(null);
          setReauthorizingAccount(null);
          reauthorizingRef.current = false;
          if (session.error) showError(formatErrorMessage(session.error));
        }
      } catch (err) {
        if (!active) return;
        setPendingAuth(null);
        setReauthorizingAccount(null);
        reauthorizingRef.current = false;
        showError(formatErrorMessage(err));
      }
    };
    timer = window.setTimeout(poll, 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    pendingAuth?.sessionId,
    reauthorizingAccount,
    reauthorizingRef,
    enqueueAccountRequest,
    reloadAccounts,
    setRealAccounts,
    setPendingAuth,
    setShowAddModal,
    setReauthorizingAccount,
    showToast,
    showError,
    t,
  ]);
}
