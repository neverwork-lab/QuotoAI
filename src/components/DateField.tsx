import { useRef } from "react";
import { CalendarDays } from "lucide-react";
import { useTranslation } from "react-i18next";
import "./dateField.scss";

interface Props {
  id?: string;
  value: string;
  onChange: (value: string) => void;
}

function parseYmd(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

export function DateField({ id, value, onChange }: Props) {
  const { t, i18n } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const selected = parseYmd(value);
  const locale = i18n.language?.startsWith("zh") ? "zh-CN" : "en-US";
  const display = selected
    ? selected.toLocaleDateString(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
    : t("expiryUnsetHint");

  const openPicker = () => {
    const input = inputRef.current;
    if (!input) return;
    try {
      if (typeof input.showPicker === "function") {
        input.showPicker();
        return;
      }
    } catch {
      // Fall through to focus/click for browsers that reject showPicker.
    }
    input.focus();
    input.click();
  };

  return (
    <div className={`date-field${selected ? "" : " is-empty"}`}>
      <div className="date-field-face" aria-hidden>
        <span>{display}</span>
        <CalendarDays size={14} />
      </div>
      <input
        ref={inputRef}
        id={id}
        className="date-field-input"
        type="date"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onClick={openPicker}
        aria-label={t("expiryLabel")}
      />
    </div>
  );
}
