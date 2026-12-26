import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LiquidGlass } from "../LiquidGlass";
import { GlassBeadSlider } from "../LiquidGlassSurface";
import {
  AppSettings,
  BackdropRefreshRate,
  DisplayMode,
  ThemeMode,
} from "../../types/ipc";
import { useI18n } from "../../i18n";
import {
  SettingRow,
  SettingsCard,
  SettingsSectionHeader,
} from "./SettingsShared";

const THEME_PREVIEW: Record<ThemeMode, string> = {
  "liquid-glass":
    "bg-gradient-to-br from-sky-300/25 via-white/15 to-indigo-400/25 border-white/30",
  spotify:
    "bg-gradient-to-br from-zinc-900 via-zinc-950 to-emerald-950/70 border-emerald-500/50",
  dynamic:
    "bg-gradient-to-br from-fuchsia-500/35 via-amber-400/25 to-cyan-400/35 border-fuchsia-300/35",
};

interface AppearanceTabProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
}

export function AppearanceTab({
  settings,
  onUpdateSettings,
}: AppearanceTabProps) {
  const t = useI18n(settings.language);
  const [pauseSleepDraft, setPauseSleepDraft] = useState<number>(
    settings.pauseSleepSeconds
  );
  const [displayMaxHz, setDisplayMaxHz] = useState<number | null>(null);

  useEffect(() => {
    setPauseSleepDraft(settings.pauseSleepSeconds);
  }, [settings.pauseSleepSeconds]);

  useEffect(() => {
    let active = true;
    invoke<number>("get_display_max_refresh_rate")
      .then((hz) => {
        if (active && Number.isFinite(hz) && hz >= 30) {
          setDisplayMaxHz(Math.round(hz));
        }
      })
      .catch(() => {
        // Non-Tauri browser preview: leave null so label renders cleanly without fake Hz
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshRateOptions: { id: BackdropRefreshRate; label: string }[] = [
    { id: "30hz", label: "30Hz" },
    { id: "60hz", label: "60Hz" },
    { id: "auto", label: t.appearance.backdropRefreshAuto(displayMaxHz) },
  ];

  const themeOptions: {
    id: ThemeMode;
    name: string;
    desc: string;
    previewClass: string;
  }[] = [
    {
      id: "liquid-glass",
      name: t.appearance.themes.liquidGlass.name,
      desc: t.appearance.themes.liquidGlass.desc,
      previewClass: THEME_PREVIEW["liquid-glass"],
    },
    {
      id: "spotify",
      name: t.appearance.themes.spotify.name,
      desc: t.appearance.themes.spotify.desc,
      previewClass: THEME_PREVIEW.spotify,
    },
    {
      id: "dynamic",
      name: t.appearance.themes.dynamic.name,
      desc: t.appearance.themes.dynamic.desc,
      previewClass: THEME_PREVIEW.dynamic,
    },
  ];

  const modeOptions: {
    id: DisplayMode;
    name: string;
    desc: string;
  }[] = [
    {
      id: "compact",
      name: t.appearance.modes.compact.name,
      desc: t.appearance.modes.compact.desc,
    },
    {
      id: "expanded",
      name: t.appearance.modes.expanded.name,
      desc: t.appearance.modes.expanded.desc,
    },
    {
      id: "strip",
      name: t.appearance.modes.strip.name,
      desc: t.appearance.modes.strip.desc,
    },
    {
      id: "pulse",
      name: t.appearance.modes.pulse.name,
      desc: t.appearance.modes.pulse.desc,
    },
  ];

  return (
    <>
      <header>
        <h1 className="text-lg font-semibold tracking-tight text-white">
          {t.appearance.title}
        </h1>
      </header>

      <SettingsCard>
        <SettingsSectionHeader className="mb-3">
          {t.appearance.themeSection}
        </SettingsSectionHeader>
        <div className="grid grid-cols-3 gap-3">
          {themeOptions.map((item) => {
            const selected = settings.theme === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onUpdateSettings({ theme: item.id })}
                className={`group flex flex-col rounded-xl border p-3 text-left transition-all ${
                  selected
                    ? "border-sky-400/70 bg-sky-400/10 ring-1 ring-sky-400/30"
                    : "border-white/10 bg-white/[0.025] hover:border-white/20 hover:bg-white/[0.05]"
                }`}
              >
                <div
                  className={`relative mb-2.5 flex h-11 w-full items-center justify-center overflow-hidden rounded-lg border ${item.previewClass}`}
                >
                  {item.id === "liquid-glass" ? (
                    <>
                      <div className="pointer-events-none absolute -left-2 top-0 h-9 w-9 rounded-full bg-sky-400/55 blur-md" />
                      <div className="pointer-events-none absolute bottom-0 right-1 h-9 w-9 rounded-full bg-fuchsia-400/50 blur-md" />
                      <LiquidGlass
                        borderRadius={999}
                        bezelWidth={10}
                        refractScale={40}
                        chromiumBlurPx={1.2}
                        className="h-5 w-16 rounded-full"
                      />
                    </>
                  ) : (
                    <div className="h-3.5 w-14 rounded-full bg-white/25 backdrop-blur-sm" />
                  )}
                </div>
                <div className="text-xs font-semibold text-white">
                  {item.name}
                </div>
                <div className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                  {item.desc}
                </div>
              </button>
            );
          })}
        </div>
      </SettingsCard>

      <SettingsCard>
        <div className="mb-3 flex items-center justify-between gap-2">
          <SettingsSectionHeader>
            {t.appearance.modeSection}
          </SettingsSectionHeader>
          {settings.funZeroUiWaterdrop && (
            <span className="rounded-full border border-sky-400/35 bg-sky-400/15 px-2 py-0.5 text-[10px] text-sky-300">
              {t.appearance.waterdropActiveBadge}
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          {modeOptions.map((mode) => {
            const selected =
              !settings.funZeroUiWaterdrop && settings.displayMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() =>
                  onUpdateSettings({
                    displayMode: mode.id,
                    funZeroUiWaterdrop: false,
                  })
                }
                className={`rounded-xl border px-3.5 py-2.5 text-left transition-all ${
                  selected
                    ? "border-sky-400/70 bg-sky-400/12"
                    : "border-white/10 bg-white/[0.025] hover:border-white/20 hover:bg-white/[0.05]"
                }`}
              >
                <div className="text-xs font-semibold text-white">
                  {mode.name}
                </div>
                <div className="mt-0.5 text-[11px] text-zinc-400">
                  {mode.desc}
                </div>
              </button>
            );
          })}
        </div>
      </SettingsCard>

      <SettingsCard>
        <SettingRow
          title={t.appearance.backdropRefreshTitle}
          description={t.appearance.backdropRefreshDesc}
        >
          <div className="flex shrink-0 rounded-lg border border-white/10 bg-black/30 p-0.5">
            {refreshRateOptions.map((opt) => {
              const selected = settings.backdropRefreshRate === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ backdropRefreshRate: opt.id })
                  }
                  className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                    selected
                      ? "bg-sky-500/85 text-white shadow-sm"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </SettingRow>
      </SettingsCard>

      <SettingsCard>
        <SettingRow
          title={t.appearance.pauseSleepTitle}
          description={t.appearance.pauseSleepDesc}
        >
          <span className="rounded-md bg-white/[0.08] px-2 py-0.5 font-mono text-xs tabular-nums text-sky-300">
            {pauseSleepDraft === 0
              ? t.appearance.pauseSleepDisabled
              : t.common.secondsUnit(pauseSleepDraft)}
          </span>
        </SettingRow>
        <div className="mt-2 flex items-center gap-3">
          <span className="text-[11px] tabular-nums text-zinc-500">0s</span>
          <GlassBeadSlider
            min={0}
            max={120}
            step={5}
            size="lg"
            value={pauseSleepDraft}
            accentColor="rgba(56, 189, 248, 0.92)"
            onChange={(val) => setPauseSleepDraft(Math.round(val))}
            onCommit={(val) =>
              onUpdateSettings({ pauseSleepSeconds: Math.round(val) })
            }
            ariaLabel={t.appearance.pauseSleepAria}
            className="flex-1"
          />
          <span className="text-[11px] tabular-nums text-zinc-500">120s</span>
        </div>
      </SettingsCard>
    </>
  );
}
