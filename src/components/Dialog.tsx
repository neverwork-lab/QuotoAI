import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import "./dialogs.scss";

interface Props {
  children: (titleId: string) => ReactNode;
  onClose: () => void;
  dismissible?: boolean;
  className?: string;
  width?: number;
}

export function Dialog({
  children,
  onClose,
  dismissible = true,
  className = "",
  width,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // The native modal manages focus and makes the background inert.
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="modal-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        // Route Escape through the caller so React state follows the dismissal.
        event.preventDefault();
        if (dismissible) onClose();
      }}
    >
      <div
        className={`modal-card ${className}`}
        style={{ width, maxWidth: "100%" }}
      >
        {children(titleId)}
      </div>
    </dialog>
  );
}
