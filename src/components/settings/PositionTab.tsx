import { Keyboard } from "lucide-react";
import {
  AppSettings,
  ClickThroughKey,
  DockPosition,
  VisibilityMode,
} from "../../types/ipc";
import { useI18n } from "../../i18n";
import {
  SettingRow,
  SettingsCard,
  SettingsSectionHeader,
  ToggleSwitch,
} from "./SettingsShared";

interface PositionTabProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
}

export function PositionTab({
  settings,
  onUpdateSettings,
}: PositionTabProps) {
  const t = useI18n(settings.language);

  const dockPositions: { id: DockPosition; label: string }[] = [
    { id: "top-left", label: t.position.dockPositions.topLeft },
    { id: "top-center", label: t.position.dockPositions.topCenter },
    { id: "top-right", label: t.position.dockPositions.topRight },
    { id: "bottom-left", label: t.position.dockPositions.bottomLeft },
    { id: "bottom-right", label: t.position.dockPositions.bottomRight },
  ];

  const clickThroughKeys: { id: ClickThroughKey; label: string }[] = [
    { id: "Alt", label: "Alt" },
    { id: "Ctrl", label: "Ctrl" },
    { id: "Shift", label: "Shift" },
    { id: "None", label: t.position.clickThroughNone },
  ];

  const clickThroughLabel =
    settings.clickThroughKey === "None"
      ? t.position.clickThroughUnset
      : settings.clickThroughKey;

  return (
    <>
      <header>
        <h1 className="text-lg font-semibold tracking-tight text-white">
          {t.position.title}
        </h1>
      </header>

      <SettingsCard>
        <SettingsSectionHeader className="mb-3">
          {t.position.dockSection}
        </SettingsSectionHeader>
        <div className="grid grid-cols-3 gap-2.5">
          {dockPositions.slice(0, 3).map((pos) => {
            const selected = settings.dockPosition === pos.id;
            return (
              <button
                key={pos.id}
                type="button"
                onClick={() => onUpdateSettings({ dockPosition: pos.id })}
                className={`flex items-center justify-center rounded-xl border py-2.5 text-xs font-medium transition-all ${
                  selected
                    ? "border-sky-400/70 bg-sky-400/15 text-white"
                    : "border-white/10 bg-white/[0.025] text-zinc-300 hover:border-white/20 hover:bg-white/[0.06]"
                }`}
              >
                {pos.label}
              </button>
            );
          })}
          {dockPositions.slice(3, 4).map((pos) => {
            const selected = settings.dockPosition === pos.id;
            return (
              <button
                key={pos.id}
                type="button"
                onClick={() => onUpdateSettings({ dockPosition: pos.id })}
                className={`flex items-center justify-center rounded-xl border py-2.5 text-xs font-medium transition-all ${
                  selected
                    ? "border-sky-400/70 bg-sky-400/15 text-white"
                    : "border-white/10 bg-white/[0.025] text-zinc-300 hover:border-white/20 hover:bg-white/[0.06]"
                }`}
              >
                {pos.label}
              </button>
            );
          })}
          <div aria-hidden="true" />
          {dockPositions.slice(4, 5).map((pos) => {
            const selected = settings.dockPosition === pos.id;
            return (
              <button
                key={pos.id}
                type="button"
                onClick={() => onUpdateSettings({ dockPosition: pos.id })}
                className={`flex items-center justify-center rounded-xl border py-2.5 text-xs font-medium transition-all ${
                  selected
                    ? "border-sky-400/70 bg-sky-400/15 text-white"
                    : "border-white/10 bg-white/[0.025] text-zinc-300 hover:border-white/20 hover:bg-white/[0.06]"
                }`}
              >
                {pos.label}
              </button>
            );
          })}
        </div>
      </SettingsCard>

      <SettingsCard>
        <SettingsSectionHeader className="mb-3">
          {t.position.visibilitySection}
        </SettingsSectionHeader>
        <div className="space-y-2">
          {(
            [
              {
                id: "edge-autohide",
                title: t.position.visibilityModes.edgeAutohide.title,
                desc: t.position.visibilityModes.edgeAutohide.desc,
              },
              {
                id: "always-visible",
                title: t.position.visibilityModes.alwaysVisible.title,
                desc: t.position.visibilityModes.alwaysVisible.desc,
              },
            ] as { id: VisibilityMode; title: string; desc: string }[]
          ).map((opt) => {
            const selected = settings.visibilityMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onUpdateSettings({ visibilityMode: opt.id })}
                className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-all ${
                  selected
                    ? "border-sky-400/70 bg-sky-400/12"
                    : "border-white/10 bg-white/[0.02] hover:border-white/20"
                }`}
              >
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    selected
                      ? "border-sky-400 bg-sky-400"
                      : "border-zinc-500"
                  }`}
                >
                  {selected && (
                    <span className="h-1.5 w-1.5 rounded-full bg-zinc-950" />
                  )}
                </span>
                <div>
                  <div className="text-xs font-medium text-white">
                    {opt.title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    {opt.desc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="mt-3 divide-y divide-white/[0.06] border-t border-white/[0.06] pt-2">
          <SettingRow
            title={t.position.popOnTrackTitle}
            description={t.position.popOnTrackDesc}
          >
            <ToggleSwitch
              checked={settings.popOnTrackChange}
              onChange={(v) => onUpdateSettings({ popOnTrackChange: v })}
              ariaLabel={t.position.popOnTrackTitle}
            />
          </SettingRow>
          <SettingRow
            title={t.position.expandOnHoverTitle}
            description={t.position.expandOnHoverDesc}
          >
            <ToggleSwitch
              checked={settings.expandOnHover}
              onChange={(v) => onUpdateSettings({ expandOnHover: v })}
              ariaLabel={t.position.expandOnHoverTitle}
            />
          </SettingRow>
        </div>
      </SettingsCard>

      <SettingsCard>
        <div className="divide-y divide-white/[0.06]">
          <SettingRow
            title={t.position.clickThroughTitle}
            description={t.position.clickThroughDesc}
          >
            <div className="flex rounded-lg border border-white/10 bg-black/30 p-0.5">
              {clickThroughKeys.map((k) => {
                const selected = settings.clickThroughKey === k.id;
                return (
                  <button
                    key={k.id}
                    type="button"
                    onClick={() => onUpdateSettings({ clickThroughKey: k.id })}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                      selected
                        ? "bg-sky-500/85 text-white shadow-sm"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {k.label}
                  </button>
                );
              })}
            </div>
          </SettingRow>
          <SettingRow
            title={t.position.gameAutoClickThroughTitle}
            description={t.position.gameAutoClickThroughDesc}
          >
            <ToggleSwitch
              checked={settings.gameAutoClickThrough}
              onChange={(v) => onUpdateSettings({ gameAutoClickThrough: v })}
              ariaLabel={t.position.gameAutoClickThroughTitle}
            />
          </SettingRow>
        </div>

        <div className="mt-3 rounded-xl border border-white/[0.08] bg-black/25 p-3">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Keyboard className="h-3.5 w-3.5 text-sky-400" />
            {t.position.shortcutsTitle}
          </div>
          <ul className="space-y-1.5 text-[11px] text-zinc-400">
            <li className="flex items-center justify-between gap-2">
              <span>{t.position.shortcuts.clickThrough}</span>
              <kbd className="rounded border border-white/15 bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-zinc-200">
                {clickThroughLabel}
              </kbd>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span>{t.position.shortcuts.volume}</span>
              <span className="text-zinc-300">
                {t.position.shortcuts.volumeHint}
              </span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span>{t.position.shortcuts.settings}</span>
              <span className="text-zinc-300">
                {t.position.shortcuts.settingsHint}
              </span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span>{t.position.shortcuts.source}</span>
              <span className="text-zinc-300">
                {t.position.shortcuts.sourceHint}
              </span>
            </li>
          </ul>
        </div>
      </SettingsCard>
    </>
  );
}
