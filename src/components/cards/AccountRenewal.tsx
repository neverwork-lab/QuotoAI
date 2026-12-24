import { useLayoutEffect, useRef } from "react";

export function AccountRenewal({
  date,
  label,
  title,
}: {
  date: string;
  label: string;
  title: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const dateRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const dateEl = dateRef.current;
    if (!wrap || !dateEl) return;

    const sync = () => {
      // Show label first, then hide only if the date would ellipsis.
      wrap.dataset.compact = "0";
      const truncated = dateEl.scrollWidth > dateEl.clientWidth + 0.5;
      wrap.dataset.compact = truncated ? "1" : "0";
    };

    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(wrap);
    if (wrap.parentElement) observer.observe(wrap.parentElement);
    return () => observer.disconnect();
  }, [date, label]);

  return (
    <div
      ref={wrapRef}
      className="account-renewal"
      title={title}
      data-compact="0"
    >
      <span className="account-renewal-label">{label}</span>
      <span ref={dateRef} className="account-renewal-date">
        {date}
      </span>
    </div>
  );
}
