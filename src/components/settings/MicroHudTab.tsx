import { Clock, SlidersHorizontal, Timer } from "lucide-react";
import { AppSettings, MicroHudWidget } from "../../types/ipc";
import { useI18n } from "../../i18n";
import { SettingRow, ToggleSwitch } from "./SettingsShared";

interface MicroHudTabProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
}

export function MicroHudTab({
  settings,
  onUpdateSettings,
}: MicroHudTabProps) {
  const t = useI18n(settings.language);

  const widgets: {
    id: MicroHudWidget;
    name: string;
    desc: string;
    icon: typeof Clock;
  }[] = [
    {
      id: "clock",
      ...t.microHud.widgets.clock,
      icon: Clock,
    },
    {
      id: "pomodoro",
      ...t.microHud.widgets.pomodoro,
      icon: Timer,
    },
    {
      id: "mixer",
      ...t.microHud.widgets.mixer,
      icon: SlidersHorizontal,
    },
  ];

  return (
    <>
      <header>
        <h1 className="text-lg font-semibold tracking-tight text-white">
          {t.microHud.title}
        </h1>
      </header>

      <section className="mica-card divide-y divide-white/[0.06] rounded-2xl px-4 py-3">
        <SettingRow
          title={t.microHud.enableTitle}
          description={t.microHud.enableDesc}
        >
          <ToggleSwitch
            checked={settings.microHudEnabled}
            onChange={(v) => onUpdateSettings({ microHudEnabled: v })}
            ariaLabel={t.microHud.enableTitle}
          />
        </SettingRow>
      </section>

      <div className="space-y-2">
        <h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          {t.microHud.defaultWidgetSection}
        </h2>
        <section className="mica-card rounded-2xl p-3">
          <div className="grid grid-cols-3 gap-2.5">
            {widgets.map((w) => {
              const Icon = w.icon;
              const selected = settings.microHudWidget === w.id;
              return (
                <button
                  key={w.id}
                  type="button"
                  disabled={!settings.microHudEnabled}
                  onClick={() => onUpdateSettings({ microHudWidget: w.id })}
                  className={`flex flex-col items-center rounded-xl border p-3.5 text-center transition-all ${
                    selected
                      ? "border-sky-400/70 bg-sky-400/12"
                      : "border-white/[0.08] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.05]"
                  } ${
                    !settings.microHudEnabled
                      ? "cursor-not-allowed opacity-45"
                      : ""
                  }`}
                >
                  <Icon
                    className={`mb-2.5 h-4 w-4 ${
                      selected ? "text-sky-400" : "text-zinc-400"
                    }`}
                  />
                  <div className="text-xs font-semibold text-white">
                    {w.name}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    {w.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </>
  );
}
