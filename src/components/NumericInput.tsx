import { useEffect, useRef, useState } from "react";

interface NumericInputProps {
  value: number;
  onChange: (value: number) => void;
  onCommit?: (committedValue: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  title?: string;
  className?: string;
}

/**
 * Yazma sırasında boş bırakmaya veya kısmi sayı ("1", "0.", "-") girmeye izin veren,
 * yalnızca `onBlur` / `Enter` sırasında `[min, max]` aralığına kırpan sayı giriş bileşeni.
 */
export function NumericInput({
  value,
  onChange,
  onCommit,
  min,
  max,
  step,
  disabled,
  title,
  className,
}: NumericInputProps) {
  const [draft, setDraft] = useState<string>(() => String(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(String(value));
    }
  }, [value]);

  const clamp = (n: number) => {
    let v = n;
    if (min !== undefined && v < min) v = min;
    if (max !== undefined && v > max) v = max;
    return v;
  };

  return (
    <input
      type="number"
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      title={title}
      value={draft}
      className={className}
      onFocus={(e) => {
        focusedRef.current = true;
        e.currentTarget.select();
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (raw.trim() === "") return;
        const parsed = Number(raw.replace(",", "."));
        if (!Number.isFinite(parsed)) return;
        if (min !== undefined && parsed < min) return;
        if (max !== undefined && parsed > max) return;
        onChange(parsed);
      }}
      onBlur={() => {
        focusedRef.current = false;
        const trimmed = draft.trim();
        if (trimmed === "") {
          setDraft(String(value));
          onCommit?.(value);
          return;
        }
        const parsed = Number(trimmed.replace(",", "."));
        if (!Number.isFinite(parsed)) {
          setDraft(String(value));
          onCommit?.(value);
          return;
        }
        const next = clamp(parsed);
        setDraft(String(next));
        if (next !== value) {
          onChange(next);
        }
        onCommit?.(next);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(String(value));
          focusedRef.current = false;
          e.currentTarget.blur();
        }
      }}
    />
  );
}
