import { useState, type ReactNode } from 'react';

/** Asks once more in place, and confirms what was shown then even if `target` has changed since. */
export function ConfirmIconButton<T>({
  icon,
  label,
  confirmLabel,
  target,
  disabled,
  onConfirm,
}: {
  icon: ReactNode;
  label: string;
  confirmLabel: string;
  target: T;
  disabled: boolean;
  onConfirm: (reviewed: T) => void;
}) {
  const [reviewed, setReviewed] = useState<{ target: T } | null>(null);
  if (!reviewed) {
    return (
      <button
        type="button"
        className="nara-icon-btn"
        title={label}
        aria-label={label}
        disabled={disabled}
        onClick={() => setReviewed({ target })}
      >
        {icon}
      </button>
    );
  }
  return (
    <button
      type="button"
      className="nara-btn nara-btn-ghost nara-mcp-confirm"
      disabled={disabled}
      autoFocus
      onBlur={() => setReviewed(null)}
      onClick={() => {
        setReviewed(null);
        onConfirm(reviewed.target);
      }}
    >
      {icon}
      <span>{confirmLabel}</span>
    </button>
  );
}
