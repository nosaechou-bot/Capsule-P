import React from "react";
import { LiquidGlassSwitch } from "../LiquidGlassControls";

export type TabId =
  | "appearance"
  | "position"
  | "mixer"
  | "eq"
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
      className={`text-[11px] font-semibold uppercase tracking-[0.04em] text-[#98989D] ${className}`}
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
      className={`mica-card rounded-[14px] p-4 ${
        divided ? "divide-y divide-white/[0.07]" : ""
      } ${className}`}
    >
      {children}
    </section>
  );
}

export type SettingsButtonVariant = "secondary" | "primary" | "danger" | "ghost";
export type SettingsButtonSize = "sm" | "md" | "icon";

const SETTINGS_BUTTON_VARIANT_CLASSES: Record<SettingsButtonVariant, string> = {
  secondary:
    "bg-[#2C2C2E] hover:bg-[#3A3A3C] active:bg-[#48484A] text-[#FAFBFF] border border-white/[0.10] rounded-lg",
  primary:
    "bg-[#0A84FF] hover:bg-[#0071E3] active:bg-[#0064CC] text-white border border-white/[0.12] rounded-lg font-medium",
  danger:
    "bg-[#FF453A]/[0.14] hover:bg-[#FF453A]/[0.22] active:bg-[#FF453A]/[0.28] text-[#FF6961] border border-[#FF453A]/[0.28] rounded-lg",
  ghost:
    "bg-white/[0.06] hover:bg-white/[0.11] active:bg-white/[0.16] border border-white/[0.08] text-[#D6D6DE] hover:text-white rounded-lg",
};

const SETTINGS_BUTTON_SIZE_CLASSES: Record<SettingsButtonSize, string> = {
  sm: "px-2.5 py-1 text-[11px] font-medium",
  md: "px-3 py-1.5 text-xs font-medium",
  icon: "h-7 w-7 p-0",
};

export interface SettingsButtonProps {
  variant?: SettingsButtonVariant;
  size?: SettingsButtonSize;
  disabled?: boolean;
  type?: "button" | "submit" | "reset";
  className?: string;
  title?: string;
  ariaLabel?: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  children: React.ReactNode;
}

export function SettingsButton({
  variant = "secondary",
  size = "md",
  disabled = false,
  type = "button",
  className = "",
  title,
  ariaLabel,
  onClick,
  children,
}: SettingsButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      onClick={onClick}
      className={`inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A84FF]/70 disabled:pointer-events-none disabled:opacity-45 ${SETTINGS_BUTTON_VARIANT_CLASSES[variant]} ${SETTINGS_BUTTON_SIZE_CLASSES[size]} ${className}`}
    >
      {children}
    </button>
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
        <div className="text-[13px] font-medium text-[#FAFBFF] lg-track-13">
          {title}
        </div>
        {description && (
          <div className="mt-0.5 text-[11px] leading-snug text-[#98989D]">
            {description}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
