import { Dialog } from "./Dialog";
import { DateField } from "./DateField";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import {
  CURRENCY_SYMBOLS,
  PLAN_OPTIONS,
  PROVIDER_CURRENCIES,
} from "../types/account";
import type {
  AccountRecord,
  BillingCycle,
  CurrencyCode,
} from "../types/account";
import { isFreePlan } from "../dashboard/accountSummary";

interface Props {
  editingAccount: AccountRecord;
  saving: boolean;
  onChange: (account: AccountRecord) => void;
  onClose: () => void;
  onSave: () => void;
}

export function EditAccountDialog({
  editingAccount,
  saving,
  onChange,
  onClose,
  onSave,
}: Props) {
  const { t } = useTranslation();
  return (
    <Dialog
      onClose={onClose}
      dismissible={!saving}
      width={440}
      className="edit-account"
    >
      {(titleId) => (
        <>
          <div className="modal-header">
            <h2 id={titleId} className="modal-title">
              {t("editModalTitle")}
            </h2>
            <button
              className="icon-btn"
              aria-label={t("cancel")}
              disabled={saving}
              onClick={onClose}
            >
              <X size={14} />
            </button>
          </div>

          <div className="edit-account-body">
            <div className="field">
              <label htmlFor={`${titleId}-name`}>{t("nameLabel")}</label>
              <input
                id={`${titleId}-name`}
                value={editingAccount.name}
                onChange={(e) =>
                  onChange({ ...editingAccount, name: e.target.value })
                }
              />
            </div>

            <div className="field">
              <label htmlFor={`${titleId}-email`}>{t("emailLabel")}</label>
              <input
                id={`${titleId}-email`}
                value={editingAccount.email}
                onChange={(e) =>
                  onChange({ ...editingAccount, email: e.target.value })
                }
              />
            </div>

            <div className="field">
              <label htmlFor={`${titleId}-plan`}>{t("planLabel")}</label>
              {(() => {
                const presets = PLAN_OPTIONS[editingAccount.provider];
                const isCustomPlan = !presets.includes(editingAccount.plan);
                return (
                  <>
                    <select
                      id={`${titleId}-plan`}
                      value={isCustomPlan ? "__custom__" : editingAccount.plan}
                      onChange={(e) => {
                        const val = e.target.value;
                        const nextPlan = val === "__custom__" ? "" : val;
                        onChange({
                          ...editingAccount,
                          plan: nextPlan,
                          ...(isFreePlan(nextPlan)
                            ? {
                                billing: {
                                  ...editingAccount.billing,
                                  currency: "NONE" as CurrencyCode,
                                  amount: 0,
                                },
                                renewalDate: "",
                              }
                            : {}),
                        });
                      }}
                    >
                      {presets.map((tier) => (
                        <option key={tier} value={tier}>
                          {tier}
                        </option>
                      ))}
                      <option value="__custom__">{t("customOption")}</option>
                    </select>
                    {isCustomPlan && (
                      <input
                        placeholder={t("customPlanPlaceholder")}
                        value={editingAccount.plan}
                        onChange={(e) =>
                          onChange({
                            ...editingAccount,
                            plan: e.target.value,
                          })
                        }
                      />
                    )}
                  </>
                );
              })()}
            </div>

            {!isFreePlan(editingAccount.plan) && (
              <>
                <div className="field">
                  <label>{t("costLabel")}</label>
                  <div className="billing-row">
                    <div className="billing-cell">
                      <span className="billing-cell-label">
                        {t("billingCurrency")}
                      </span>
                      <select
                        value={editingAccount.billing.currency}
                        onChange={(e) =>
                          onChange({
                            ...editingAccount,
                            billing: {
                              ...editingAccount.billing,
                              currency: e.target.value as CurrencyCode,
                            },
                          })
                        }
                      >
                        <option value="NONE">{t("notSetOption")}</option>
                        {PROVIDER_CURRENCIES[editingAccount.provider].map(
                          (code) => (
                            <option key={code} value={code}>
                              {code} ({CURRENCY_SYMBOLS[code]})
                            </option>
                          ),
                        )}
                        <option value="CUSTOM">{t("customOption")}</option>
                      </select>
                    </div>
                    <div className="billing-cell">
                      <span className="billing-cell-label">
                        {t("billingAmount")}
                      </span>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={editingAccount.billing.amount}
                        onChange={(e) =>
                          onChange({
                            ...editingAccount,
                            billing: {
                              ...editingAccount.billing,
                              amount: Math.max(0, Number(e.target.value) || 0),
                            },
                          })
                        }
                      />
                    </div>
                    <div className="billing-cell">
                      <span className="billing-cell-label">
                        {t("billingCycle")}
                      </span>
                      <select
                        value={editingAccount.billing.cycle}
                        onChange={(e) =>
                          onChange({
                            ...editingAccount,
                            billing: {
                              ...editingAccount.billing,
                              cycle: e.target.value as BillingCycle,
                            },
                          })
                        }
                      >
                        <option value="monthly">/{t("cycle_monthly")}</option>
                        <option value="quarterly">
                          /{t("cycle_quarterly")}
                        </option>
                        <option value="yearly">/{t("cycle_yearly")}</option>
                        <option value="one_time">{t("cycle_one_time")}</option>
                        <option value="custom">{t("customOption")}</option>
                      </select>
                    </div>
                  </div>
                  {(editingAccount.billing.currency === "CUSTOM" ||
                    editingAccount.billing.cycle === "custom") && (
                    <div className="custom-inline-row">
                      {editingAccount.billing.currency === "CUSTOM" ? (
                        <input
                          placeholder={t("customCurrencyPlaceholder")}
                          value={
                            editingAccount.billing.customCurrencySymbol || ""
                          }
                          onChange={(e) =>
                            onChange({
                              ...editingAccount,
                              billing: {
                                ...editingAccount.billing,
                                customCurrencySymbol: e.target.value,
                              },
                            })
                          }
                        />
                      ) : (
                        <div />
                      )}
                      {editingAccount.billing.cycle === "custom" ? (
                        <input
                          placeholder={t("customCyclePlaceholder")}
                          value={editingAccount.billing.customCycleLabel || ""}
                          onChange={(e) =>
                            onChange({
                              ...editingAccount,
                              billing: {
                                ...editingAccount.billing,
                                customCycleLabel: e.target.value,
                              },
                            })
                          }
                        />
                      ) : (
                        <div />
                      )}
                    </div>
                  )}
                </div>

                <div className="field">
                  <label htmlFor={`${titleId}-renewal`}>
                    {t("expiryLabel")}
                  </label>
                  <DateField
                    id={`${titleId}-renewal`}
                    value={editingAccount.renewalDate}
                    onChange={(renewalDate) =>
                      onChange({ ...editingAccount, renewalDate })
                    }
                  />
                </div>
              </>
            )}
          </div>

          <div className="modal-actions edit-account-actions">
            <button
              className="btn-secondary"
              disabled={saving}
              onClick={onClose}
            >
              {t("cancel")}
            </button>
            <button className="btn-primary" disabled={saving} onClick={onSave}>
              {t("saveChanges")}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
