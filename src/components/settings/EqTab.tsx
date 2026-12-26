import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Plus,
  Trash2,
} from "lucide-react";
import { GlassBeadSlider, LiquidGlassButton } from "../LiquidGlassSurface";
import { AppSettings, EqPreset } from "../../types/ipc";
import { useI18n } from "../../i18n";
import { EQ_BAND_LABELS, ToggleSwitch } from "./SettingsShared";

const EQ_APO_DOWNLOAD_URL = "https://sourceforge.net/projects/equalizerapo/";

interface EqPresetDropdownProps {
  value: string;
  presets: EqPreset[];
  presetLabels: Record<string, string>;
  onChange: (presetId: string) => void;
  ariaLabel: string;
  compact?: boolean;
}

function EqPresetDropdown({
  value,
  presets,
  presetLabels,
  onChange,
  ariaLabel,
  compact = false,
}: EqPresetDropdownProps) {
  const [open, setOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activePreset = presets.find((p) => p.id === value) ?? null;
  const activeLabel = activePreset
    ? presetLabels[activePreset.id] ?? activePreset.name
    : value;

  return (
    <div
      ref={dropdownRef}
      className={`relative ${open ? "z-30" : "z-0"} ${compact ? "w-28" : "w-32 shrink-0"}`}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`flex w-full items-center justify-between gap-1.5 border border-white/[0.1] bg-zinc-900/75 text-left text-xs transition hover:border-white/20 focus:border-sky-400/70 focus:outline-none ${
          compact
            ? "rounded-lg px-2.5 py-1 text-zinc-200"
            : "rounded-xl px-3 py-1.5 text-zinc-100"
        }`}
      >
        <span className="truncate">{activeLabel}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-200 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="custom-scrollbar absolute bottom-full right-0 z-30 mb-1.5 max-h-48 min-w-[144px] overflow-y-auto rounded-xl border border-white/15 bg-[#121622]/95 p-1 shadow-[0_14px_32px_rgba(0,0,0,0.55)] backdrop-blur-xl"
        >
          {presets.map((p) => {
            const selected = p.id === value;
            const label = presetLabels[p.id] ?? p.name;
            return (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange(p.id);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                  selected
                    ? "bg-sky-500/20 font-medium text-white"
                    : "text-zinc-300 hover:bg-white/[0.08] hover:text-white"
                }`}
              >
                <span className="truncate">{label}</span>
                {selected && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface EqTabProps {
  settings: AppSettings;
  isBackendConnected: boolean;
  eqApoInstalled: boolean;
  eqPresets: EqPreset[];
  editingBands: number[];
  editingPreamp: number;
  eqStatusMsg: string | null;
  knownApps: string[];
  onReloadEq: () => void;
  onSelectEqPreset: (preset: EqPreset) => Promise<void>;
  onEqBandChange: (index: number, db: number) => void;
  onEditingPreampChange: (db: number) => void;
  onApplyCustomEq: () => Promise<void>;
  onToggleEqEnabled: (enabled: boolean) => Promise<void>;
  onAddPerAppEq: (app: string, presetId: string) => Promise<void>;
  onUpdatePerAppEq: (app: string, presetId: string) => Promise<void>;
  onRemovePerAppEq: (app: string) => Promise<void>;
  onStatusMessage: (msg: string | null) => void;
}

export function EqTab({
  settings,
  isBackendConnected,
  eqApoInstalled,
  eqPresets,
  editingBands,
  editingPreamp,
  eqStatusMsg,
  knownApps,
  onReloadEq,
  onSelectEqPreset,
  onEqBandChange,
  onEditingPreampChange,
  onApplyCustomEq,
  onToggleEqEnabled,
  onAddPerAppEq,
  onUpdatePerAppEq,
  onRemovePerAppEq,
  onStatusMessage,
}: EqTabProps) {
  const t = useI18n(settings.language);
  const [newRuleApp, setNewRuleApp] = useState<string>("");
  const [newRulePresetId, setNewRulePresetId] = useState<string>("flat");

  const handleOpenDownloadPage = async () => {
    if (!isBackendConnected) {
      onStatusMessage(t.eq.apoOpenBrowserFallback(EQ_APO_DOWNLOAD_URL));
      return;
    }
    try {
      await invoke("open_external_url", { url: EQ_APO_DOWNLOAD_URL });
    } catch (err) {
      onStatusMessage(t.eq.apoOpenBrowserError(String(err), EQ_APO_DOWNLOAD_URL));
    }
  };

  const handleAddRule = async () => {
    const app = newRuleApp.trim();
    if (!app) return;
    await onAddPerAppEq(app, newRulePresetId);
    setNewRuleApp("");
  };

  return (
    <>
      <header>
        <h1 className="text-lg font-semibold tracking-tight text-white">
          {t.eq.title}
        </h1>
      </header>

      {/* Equalizer APO Status */}
      {eqApoInstalled ? (
        <section className="mica-card flex items-center justify-between rounded-2xl border-emerald-500/25 bg-emerald-500/[0.05] px-4 py-3.5">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-emerald-400" />
            <div>
              <div className="text-sm font-medium text-emerald-100">
                {t.eq.apoDetectedTitle}
              </div>
              <div className="mt-0.5 text-xs text-zinc-400">
                {t.eq.apoDetectedDesc}
              </div>
            </div>
          </div>
          <ToggleSwitch
            checked={settings.eqApoEnabled}
            onChange={onToggleEqEnabled}
            ariaLabel={t.eq.apoEnableAria}
          />
        </section>
      ) : (
        <section className="mica-card flex items-start gap-3 rounded-2xl border-amber-400/25 bg-amber-500/[0.06] p-4">
          <AlertCircle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-amber-400" />
          <div className="flex-1 text-xs">
            <div className="font-medium text-amber-100">
              {t.eq.apoMissingTitle}
            </div>
            <p className="mt-1 leading-relaxed text-zinc-300">
              {t.eq.apoMissingDesc}
            </p>
            <div className="mt-2.5 flex items-center gap-3">
              <button
                type="button"
                onClick={handleOpenDownloadPage}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400/20 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-400/30"
              >
                {t.eq.apoDownload}
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onReloadEq}
                className="text-xs text-zinc-400 underline-offset-2 hover:text-zinc-200 hover:underline"
              >
                {t.eq.apoRedetect}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Presets */}
      <div className="space-y-2">
        <h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          {t.eq.presetsSection}
        </h2>
        <section className="mica-card rounded-2xl p-3">
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {eqPresets.slice(0, 6).map((preset) => {
              const selected = settings.eqActivePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelectEqPreset(preset)}
                  className={`rounded-xl border py-2 text-center text-xs font-medium transition-all ${
                    selected
                      ? "border-sky-400/75 bg-sky-400/18 text-white"
                      : "border-white/[0.08] bg-white/[0.02] text-zinc-300 hover:border-white/20 hover:bg-white/[0.05]"
                  }`}
                >
                  {t.eq.presetLabels[preset.id] ?? preset.name}
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* 10-Band EQ Curve */}
      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            {t.eq.bandsSection}
          </h2>
          <LiquidGlassButton
            variant="pill"
            emphasis="primary"
            noDropShadow
            bezelWidth={12}
            refractScale={42}
            onClick={onApplyCustomEq}
            className="px-3.5 py-1.5 text-xs font-medium"
          >
            {t.eq.applyCurve}
          </LiquidGlassButton>
        </div>

        <section className="mica-card divide-y divide-white/[0.06] rounded-2xl">
          {/* Preamp */}
          <div className="px-4 py-3.5">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-200">
                {t.eq.preampLabel}
              </span>
              <span className="font-mono tabular-nums text-sky-300">
                {editingPreamp > 0 ? `+${editingPreamp}` : editingPreamp} dB
              </span>
            </div>
            <GlassBeadSlider
              min={-12}
              max={12}
              step={0.5}
              size="lg"
              value={editingPreamp}
              accentColor="rgba(56, 189, 248, 0.92)"
              onChange={onEditingPreampChange}
              ariaLabel={t.eq.preampLabel}
              className="w-full"
            />
          </div>

          {/* 10 vertical sliders */}
          <div className="grid grid-cols-10 gap-1 px-2.5 py-4">
            {EQ_BAND_LABELS.map((label, idx) => {
              const val = editingBands[idx] ?? 0;
              return (
                <div key={label} className="flex flex-col items-center gap-2.5">
                  <span className="font-mono text-[10px] tabular-nums text-sky-300">
                    {val > 0 ? `+${val}` : val}
                  </span>
                  <div className="relative flex h-28 w-7 items-center justify-center">
                    <div className="pointer-events-none absolute left-1/2 top-1/2 h-[1px] w-4 -translate-x-1/2 bg-white/20" />
                    <GlassBeadSlider
                      min={-12}
                      max={12}
                      step={0.5}
                      orientation="vertical"
                      tickCount={7}
                      value={val}
                      accentColor="rgba(56, 189, 248, 0.92)"
                      onChange={(nextVal) => onEqBandChange(idx, nextVal)}
                      ariaLabel={`EQ ${label}`}
                    />
                  </div>
                  <span className="text-[10px] text-zinc-400">{label}</span>
                </div>
              );
            })}
          </div>

          {eqStatusMsg && (
            <div className="break-all px-4 py-2.5 text-xs text-sky-300">
              {eqStatusMsg}
            </div>
          )}
        </section>
      </div>

      {/* Per-App EQ Rules */}
      <div className="space-y-2">
        <div className="px-1">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            {t.eq.perAppSection}
          </h2>
          {t.eq.perAppDesc && (
            <p className="mt-0.5 text-xs text-zinc-500">{t.eq.perAppDesc}</p>
          )}
        </div>

        <section className="mica-card divide-y divide-white/[0.06] rounded-2xl">
          <div className="flex gap-2 p-3">
            <input
              type="text"
              list="known-audio-apps"
              value={newRuleApp}
              onChange={(e) => setNewRuleApp(e.target.value)}
              placeholder={t.eq.perAppPlaceholder}
              className="flex-1 rounded-xl border border-white/[0.1] bg-zinc-900/75 px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-sky-400/70"
            />
            <datalist id="known-audio-apps">
              {knownApps.map((app) => (
                <option key={app} value={app} />
              ))}
            </datalist>
            <EqPresetDropdown
              value={newRulePresetId}
              presets={eqPresets}
              presetLabels={t.eq.presetLabels}
              onChange={setNewRulePresetId}
              ariaLabel={t.eq.perAppPresetAria}
            />
            <LiquidGlassButton
              variant="pill"
              emphasis="primary"
              noDropShadow
              bezelWidth={10}
              refractScale={38}
              onClick={handleAddRule}
              className="flex items-center gap-1 px-3.5 py-1.5 text-xs font-medium"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.common.add}
            </LiquidGlassButton>
          </div>

          {Object.keys(settings.eqPerAppPresets).length === 0 ? (
            <div className="px-4 py-5 text-center text-xs text-zinc-500">
              {t.eq.perAppEmpty}
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {Object.entries(settings.eqPerAppPresets).map(
                ([app, presetId]) => (
                  <div
                    key={app}
                    className="flex items-center justify-between gap-3 px-4 py-2.5"
                  >
                    <span className="truncate text-xs font-medium text-zinc-200">
                      {app}
                    </span>
                    <div className="flex items-center gap-2">
                      <EqPresetDropdown
                        value={presetId}
                        presets={eqPresets}
                        presetLabels={t.eq.presetLabels}
                        onChange={(nextId) => onUpdatePerAppEq(app, nextId)}
                        ariaLabel={t.eq.perAppAppPresetAria(app)}
                        compact
                      />
                      <LiquidGlassButton
                        variant="circle"
                        noDropShadow
                        bezelWidth={8}
                        refractScale={34}
                        onClick={() => onRemovePerAppEq(app)}
                        className="flex h-7 w-7 items-center justify-center rounded-full !text-zinc-300 hover:!text-rose-300"
                        title={t.eq.perAppRemoveTitle}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </LiquidGlassButton>
                    </div>
                  </div>
                )
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
