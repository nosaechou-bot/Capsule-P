import { Droplets, MousePointerClick } from "lucide-react";
import { AppSettings } from "../../types/ipc";
import { useI18n } from "../../i18n";
import { SettingRow, ToggleSwitch } from "./SettingsShared";

interface FunTabProps {
  settings: AppSettings;
  onToggleWaterdrop: (enabled: boolean) => Promise<void>;
}

export function FunTab({ settings, onToggleWaterdrop }: FunTabProps) {
  const t = useI18n(settings.language);

  return (
    <>
      <header>
        <h1 className="text-lg font-semibold tracking-tight text-white">
          {t.fun.title}
        </h1>
      </header>

      <div className="space-y-2">
        <h2 className="flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          <Droplets className="h-3.5 w-3.5 text-sky-400" />
          {t.fun.waterdropSection}
        </h2>
        <section className="mica-card divide-y divide-white/[0.06] rounded-2xl">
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

          <div className="grid grid-cols-3 divide-x divide-white/[0.06]">
            <div className="flex flex-col items-center gap-1 px-4 py-3.5 text-center">
              <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-zinc-100">
                <MousePointerClick className="h-3.5 w-3.5 text-sky-400" />
                {t.fun.gestures.click.title}
              </div>
              <div className="text-[11px] text-zinc-400">
                {t.fun.gestures.click.desc}
              </div>
            </div>
            <div className="flex flex-col items-center gap-1 px-4 py-3.5 text-center">
              <div className="text-xs font-medium text-zinc-100">
                {t.fun.gestures.flick.title}
              </div>
              <div className="text-[11px] text-zinc-400">
                {t.fun.gestures.flick.desc}
              </div>
            </div>
            <div className="flex flex-col items-center gap-1 px-4 py-3.5 text-center">
              <div className="text-xs font-medium text-zinc-100">
                {t.fun.gestures.wheel.title}
              </div>
              <div className="text-[11px] text-zinc-400">
                {t.fun.gestures.wheel.desc}
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
