import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LiquidGlass } from "../LiquidGlass";
import {
  GlassBeadSlider,
  LiquidGlassSegmentedControl,
} from "../LiquidGlassControls";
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
  ToggleSwitch,
} from "./SettingsShared";

const THEME_PREVIEW: Record<ThemeMode, string> = {
  "liquid-glass": "bg-[#141416] border-white/[0.12]",
  spotify: "bg-[#141416] border-white/[0.08]",
  dynamic: "bg-[#1E1824] border-white/[0.08]",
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
  ];

  return (
    <>
      <header>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[#FAFBFF]">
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
                aria-pressed={selected}
                onClick={() => onUpdateSettings({ theme: item.id })}
                className={`group flex flex-col rounded-[12px] border p-3 text-left transition-all ${
                  selected
                    ? "border-[#0A84FF]/80 bg-[#0A84FF]/[0.12] ring-1 ring-[#0A84FF]/35"
                    : "border-white/[0.08] bg-white/[0.025] hover:border-white/[0.15] hover:bg-white/[0.05]"
                }`}
              >
                <div
                  className={`relative mb-2.5 flex h-11 w-full items-center justify-center overflow-hidden rounded-[8px] border ${item.previewClass}`}
                >
                  {item.id === "liquid-glass" ? (
                    <>
                      <div className="pointer-events-none absolute -left-2 top-0 h-8 w-8 rounded-full bg-[#0A84FF]/45 blur-md" />
                      <div className="pointer-events-none absolute bottom-0 right-1 h-8 w-8 rounded-full bg-white/25 blur-md" />
                      <LiquidGlass
                        borderRadius={999}
                        bezelWidth={10}
                        refractScale={40}
                        chromiumBlurPx={1.2}
                        className="h-5 w-16 rounded-full"
                      />
                    </>
                  ) : item.id === "spotify" ? (
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#1DB954]" />
                      <span className="h-2 w-10 rounded-full bg-white/[0.16]" />
                    </div>
                  ) : (
                    <div className="h-2.5 w-12 rounded-full bg-white/[0.18]" />
                  )}
                </div>
                <div className="text-xs font-semibold text-[#FAFBFF]">
                  {item.name}
                </div>
                <div className="mt-0.5 text-[11px] leading-snug text-[#98989D]">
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
            <span className="rounded-full border border-[#0A84FF]/35 bg-[#0A84FF]/15 px-2 py-0.5 text-[10px] font-medium text-[#78BDFF]">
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
                aria-pressed={selected}
                onClick={() =>
                  onUpdateSettings({
                    displayMode: mode.id,
                    funZeroUiWaterdrop: false,
                  })
                }
                className={`rounded-[12px] border px-3.5 py-2.5 text-left transition-all ${
                  selected
                    ? "border-[#0A84FF]/80 bg-[#0A84FF]/[0.12] ring-1 ring-[#0A84FF]/30"
                    : "border-white/[0.08] bg-white/[0.025] hover:border-white/[0.15] hover:bg-white/[0.05]"
                }`}
              >
                <div className="text-xs font-semibold text-[#FAFBFF]">
                  {mode.name}
                </div>
                <div className="mt-0.5 text-[11px] text-[#98989D]">
                  {mode.desc}
                </div>
              </button>
            );
          })}
        </div>
      </SettingsCard>

      <SettingsCard divided>
        <SettingRow
          title={t.appearance.backdropRefreshTitle}
          description={t.appearance.backdropRefreshDesc}
        >
          <LiquidGlassSegmentedControl
            options={refreshRateOptions}
            value={settings.backdropRefreshRate}
            onChange={(next) => onUpdateSettings({ backdropRefreshRate: next })}
            className="shrink-0"
          />
        </SettingRow>

        <SettingRow
          title={t.appearance.allowScreenCaptureTitle}
          description={t.appearance.allowScreenCaptureDesc}
        >
          <ToggleSwitch
            checked={settings.allowScreenCapture}
            onChange={(v) => onUpdateSettings({ allowScreenCapture: v })}
            ariaLabel={t.appearance.allowScreenCaptureTitle}
          />
        </SettingRow>
      </SettingsCard>

      <SettingsCard>
        <SettingRow
          title={t.appearance.pauseSleepTitle}
          description={t.appearance.pauseSleepDesc}
        >
          <span className="rounded-md bg-white/[0.07] px-2 py-0.5 font-mono text-xs tabular-nums text-[#78BDFF]">
            {pauseSleepDraft === 0
              ? t.appearance.pauseSleepDisabled
              : t.common.secondsUnit(pauseSleepDraft)}
          </span>
        </SettingRow>
        <div className="mt-2 flex items-center gap-3">
          <span className="text-[11px] tabular-nums text-[#98989D]">0s</span>
          <GlassBeadSlider
            min={0}
            max={120}
            step={5}
            size="lg"
            value={pauseSleepDraft}
            accentColor="#0A84FF"
            onChange={(val) => setPauseSleepDraft(Math.round(val))}
            onCommit={(val) =>
              onUpdateSettings({ pauseSleepSeconds: Math.round(val) })
            }
            ariaLabel={t.appearance.pauseSleepAria}
            className="flex-1"
          />
          <span className="text-[11px] tabular-nums text-[#98989D]">120s</span>
        </div>
      </SettingsCard>
    </>
  );
}
