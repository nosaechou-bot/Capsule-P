import {
  Droplets,
  Lock,
  MousePointerClick,
  Sparkles,
} from "lucide-react";
import { AppSettings } from "../../types/ipc";
import { useI18n } from "../../i18n";
import { SettingRow, SettingsButton, ToggleSwitch } from "./SettingsShared";

interface FunTabProps {
  settings: AppSettings;
  onToggleWaterdrop: (enabled: boolean) => Promise<void>;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
}

export function FunTab({
  settings,
  onToggleWaterdrop,
  onUpdateSettings,
}: FunTabProps) {
  const t = useI18n(settings.language);

  return (
    <>
      <header>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[#FAFBFF]">
          {t.fun.title}
        </h1>
      </header>

      {/* Public Production Feature Toggles */}
      <div className="space-y-2">
        <h2 className="flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#98989D]">
          <Sparkles className="h-3.5 w-3.5 text-[#78BDFF]" />
          {t.fun.modulesSection}
        </h2>
        <section className="mica-card divide-y divide-white/[0.07] rounded-[14px] px-4 py-3">
          <SettingRow title={t.fun.dropShelfTitle}>
            <ToggleSwitch
              checked={settings.funDropShelfEnabled}
              onChange={(checked) =>
                void onUpdateSettings({ funDropShelfEnabled: checked })
              }
              ariaLabel={t.fun.dropShelfTitle}
            />
          </SettingRow>

          <SettingRow title={t.fun.hardwareMonitorTitle}>
            <ToggleSwitch
              checked={settings.funHardwareMonitorEnabled}
              onChange={(checked) =>
                void onUpdateSettings({ funHardwareMonitorEnabled: checked })
              }
              ariaLabel={t.fun.hardwareMonitorTitle}
            />
          </SettingRow>
        </section>
      </div>

      {/* Zero-UI Waterdrop Mode */}
      <div className="space-y-2">
        <h2 className="flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#98989D]">
          <Droplets className="h-3.5 w-3.5 text-[#78BDFF]" />
          {t.fun.waterdropSection}
        </h2>
        <section className="mica-card divide-y divide-white/[0.07] rounded-[14px]">
          <div className="px-4 py-3">
            <SettingRow
              title={t.fun.waterdropTitle}
              description={t.fun.waterdropDesc}
            >
              <ToggleSwitch
                checked={settings.funZeroUiWaterdrop}
                onChange={onToggleWaterdrop}
                ariaLabel={t.fun.waterdropTitle}
              />
            </SettingRow>
          </div>

          <div className="grid grid-cols-3 divide-x divide-white/[0.07]">
            <div className="flex flex-col items-center gap-1 px-4 py-3.5 text-center">
              <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-[#FAFBFF]">
                <MousePointerClick className="h-3.5 w-3.5 text-[#78BDFF]" />
                {t.fun.gestures.click.title}
              </div>
              <div className="text-[11px] text-[#98989D]">
                {t.fun.gestures.click.desc}
              </div>
            </div>
            <div className="flex flex-col items-center gap-1 px-4 py-3.5 text-center">
              <div className="text-xs font-medium text-[#FAFBFF]">
                {t.fun.gestures.flick.title}
              </div>
              <div className="text-[11px] text-[#98989D]">
                {t.fun.gestures.flick.desc}
              </div>
            </div>
            <div className="flex flex-col items-center gap-1 px-4 py-3.5 text-center">
              <div className="text-xs font-medium text-[#FAFBFF]">
                {t.fun.gestures.wheel.title}
              </div>
              <div className="text-[11px] text-[#98989D]">
                {t.fun.gestures.wheel.desc}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Developer-Archived Modules (hidden until unlocked via 10x click on service status) */}
      {settings.devModeUnlocked && (
        <div className="space-y-2">
          <h2 className="flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#FFD60A]">
            <Lock className="h-3.5 w-3.5 text-[#FF9F0A]" />
            {t.fun.devModulesSection}
          </h2>
          <section className="mica-card divide-y divide-white/[0.07] rounded-[14px] px-4 py-3 ring-1 ring-[#FF9F0A]/25">
            <SettingRow title={t.fun.weeklyRecapTitle}>
              <ToggleSwitch
                checked={settings.funWeeklyRecapEnabled}
                onChange={(checked) =>
                  void onUpdateSettings({ funWeeklyRecapEnabled: checked })
                }
                ariaLabel={t.fun.weeklyRecapTitle}
              />
            </SettingRow>

            <SettingRow title={t.fun.miniRpgTitle}>
              <ToggleSwitch
                checked={settings.funMiniRpgEnabled}
                onChange={(checked) =>
                  void onUpdateSettings({ funMiniRpgEnabled: checked })
                }
                ariaLabel={t.fun.miniRpgTitle}
              />
            </SettingRow>

            <div className="flex justify-end pt-3">
              <SettingsButton
                variant="danger"
                size="md"
                onClick={() =>
                  void onUpdateSettings({
                    devModeUnlocked: false,
                    funWeeklyRecapEnabled: false,
                    funMiniRpgEnabled: false,
                  })
                }
              >
                {t.fun.devModeCloseButton}
              </SettingsButton>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
