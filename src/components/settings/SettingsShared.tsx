import React from "react";
import { LiquidGlassSwitch } from "../LiquidGlassSurface";

export type TabId =
  | "appearance"
  | "position"
  | "mixer"
  | "eq"
  | "microhud"
  | "fun"
  | "system";

export const EQ_BAND_LABELS = [
  "31Hz",
  "62Hz",
  "125Hz",
  "250Hz",
  "500Hz",
  "1kHz",
  "2kHz",
  "4kHz",
  "8kHz",
  "16kHz",
];

export function ToggleSwitch({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <LiquidGlassSwitch
      checked={checked}
      onChange={onChange}
      disabled={disabled}
      ariaLabel={ariaLabel}
    />
  );
}

export function SettingsSectionHeader({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <h2
      className={`text-[11px] font-semibold uppercase tracking-wider text-zinc-400 ${className}`}
    >
      {children}
    </h2>
  );
}

export function SettingsCard({
  children,
  divided = false,
  className = "",
}: {
  children: React.ReactNode;
  divided?: boolean;
  className?: string;
}) {
  return (
    <section
      className={`mica-card rounded-2xl p-4 ${
        divided ? "divide-y divide-white/[0.06]" : ""
      } ${className}`}
    >
      {children}
    </section>
  );
}

export function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0.5 last:pb-0.5">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-zinc-100">{title}</div>
        {description && (
          <div className="mt-0.5 text-[11px] leading-snug text-zinc-400">
            {description}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
