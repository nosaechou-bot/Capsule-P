import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { GlassBeadSlider } from "../LiquidGlassControls";
import { AppSettings, EqPreset } from "../../types/ipc";
import { useI18n } from "../../i18n";
import { EQ_BAND_LABELS, SettingsButton, ToggleSwitch } from "./SettingsShared";

const EQ_APO_DOWNLOAD_URL = "https://sourceforge.net/projects/equalizerapo/";

const BUILTIN_EQ_IDS = new Set([
  "flat",
  "bass-boost",
  "vocal",
  "late-night",
  "pop",
  "rock",
]);

const FLAT_BANDS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

const APPLE_CARD_CLASS =
  "rounded-[14px] border-[0.5px] border-white/[0.085] bg-[#1C1C1E]";
const APPLE_SECTION_LABEL_CLASS =
  "px-1 text-[11px] font-semibold uppercase tracking-wider text-[#98989D]";

function normalizeAppSlug(app: string): string {
  const slug = app
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "app";
}

function getPerAppPresetId(app: string): string {
  return `app-${normalizeAppSlug(app)}`;
}

function generateCustomEqPresetId(
  name: string,
  existingIds: Set<string>,
): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base =
    slug && !BUILTIN_EQ_IDS.has(slug) && !slug.startsWith("app-")
      ? `custom-${slug}`
      : "custom";
  if (!existingIds.has(base) && !BUILTIN_EQ_IDS.has(base)) return base;
  let suffix = 2;
  while (existingIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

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
      className={`relative ${open ? "z-30" : "z-0"} ${compact ? "w-32" : "w-36 shrink-0"}`}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`flex w-full items-center justify-between gap-1.5 border border-white/[0.1] bg-[#2C2C2E] text-left text-xs transition hover:border-white/[0.18] focus:border-[#0A84FF]/80 focus:outline-none ${
          compact
            ? "rounded-[8px] px-2.5 py-1 text-[#FAFBFF]"
            : "rounded-[10px] px-3 py-1.5 text-[#FAFBFF]"
        }`}
      >
        <span className="truncate">{activeLabel}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#98989D] transition-transform duration-200 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="custom-scrollbar absolute bottom-full right-0 z-30 mb-1.5 max-h-48 min-w-[152px] overflow-y-auto rounded-[12px] border border-white/[0.12] bg-[#242426]/95 p-1 shadow-[0_14px_32px_rgba(0,0,0,0.6)] backdrop-blur-2xl"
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
                className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-left text-xs transition ${
                  selected
                    ? "bg-[#0A84FF]/22 font-medium text-[#FAFBFF]"
                    : "text-[#D6D6DE] hover:bg-white/[0.08] hover:text-[#FAFBFF]"
                }`}
              >
                <span className="truncate">{label}</span>
                {selected && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-[#78BDFF]" />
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
  onSaveEqPreset: (preset: EqPreset) => Promise<void>;
  onDeleteEqPreset: (presetId: string) => Promise<void>;
  onToggleEqEnabled: (enabled: boolean) => Promise<void>;
  onAddPerAppEq: (app: string, presetId: string) => Promise<void>;
  onUpdatePerAppEq: (app: string, presetId: string) => Promise<void>;
  onSavePerAppCustomEq: (app: string, preset: EqPreset) => Promise<void>;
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
  onSaveEqPreset,
  onDeleteEqPreset,
  onToggleEqEnabled,
  onAddPerAppEq,
  onUpdatePerAppEq,
  onSavePerAppCustomEq,
  onRemovePerAppEq,
  onStatusMessage,
}: EqTabProps) {
  const t = useI18n(settings.language);
  const [newRuleApp, setNewRuleApp] = useState<string>("");
  const [newRulePresetId, setNewRulePresetId] = useState<string>("flat");

  // Save current 10-band curve as a named custom EQ preset
  const [savePresetOpen, setSavePresetOpen] = useState(false);
  const [savePresetName, setSavePresetName] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);

  // Inline per-app 10-band + preamp editor state
  const [editingPerApp, setEditingPerApp] = useState<string | null>(null);
  const [perAppBands, setPerAppBands] = useState<number[]>(FLAT_BANDS);
  const [perAppPreamp, setPerAppPreamp] = useState<number>(0);
  const [savingPerAppCurve, setSavingPerAppCurve] = useState(false);

  const builtinPresets = useMemo(
    () => eqPresets.filter((p) => BUILTIN_EQ_IDS.has(p.id)),
    [eqPresets],
  );

  const customPresets = useMemo(
    () =>
      eqPresets.filter(
        (p) => !BUILTIN_EQ_IDS.has(p.id) && !p.id.startsWith("app-"),
      ),
    [eqPresets],
  );

  const selectablePresets = useMemo(
    () => [...builtinPresets, ...customPresets],
    [builtinPresets, customPresets],
  );

  const quickAddApps = useMemo(() => {
    const existingLower = new Set(
      Object.keys(settings.eqPerAppPresets).map((k) => k.trim().toLowerCase()),
    );
    return knownApps.filter(
      (app) => app.trim() && !existingLower.has(app.trim().toLowerCase()),
    );
  }, [knownApps, settings.eqPerAppPresets]);

  // Keep newRulePresetId valid if a custom preset is deleted
  useEffect(() => {
    if (!selectablePresets.some((p) => p.id === newRulePresetId)) {
      setNewRulePresetId("flat");
    }
  }, [selectablePresets, newRulePresetId]);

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

  const handleSaveNamedPreset = async () => {
    const trimmed = savePresetName.trim();
    if (!trimmed) {
      onStatusMessage(t.eq.status.presetNameRequired);
      return;
    }
    setSavingPreset(true);
    try {
      const existingIds = new Set(eqPresets.map((p) => p.id));
      const preset: EqPreset = {
        id: generateCustomEqPresetId(trimmed, existingIds),
        name: trimmed,
        bands:
          editingBands.length === 10 ? [...editingBands] : [...FLAT_BANDS],
        preampDb: editingPreamp,
      };
      await onSaveEqPreset(preset);
      setSavePresetName("");
      setSavePresetOpen(false);
    } finally {
      setSavingPreset(false);
    }
  };

  const handleAddRule = async () => {
    const app = newRuleApp.trim();
    if (!app) return;
    await onAddPerAppEq(app, newRulePresetId);
    setNewRuleApp("");
  };

  const handleTogglePerAppEditor = (app: string, currentPresetId: string) => {
    if (editingPerApp === app) {
      setEditingPerApp(null);
      return;
    }
    const basePreset =
      eqPresets.find((p) => p.id === currentPresetId) ??
      eqPresets.find((p) => p.id === "flat");
    setPerAppBands(
      basePreset && basePreset.bands.length === 10
        ? [...basePreset.bands]
        : [...FLAT_BANDS],
    );
    setPerAppPreamp(basePreset?.preampDb ?? 0);
    setEditingPerApp(app);
  };

  const handlePerAppBandChange = (index: number, db: number) => {
    setPerAppBands((prev) => {
      const next = [...prev];
      next[index] = db;
      return next;
    });
  };

  const handleSavePerAppCurve = async (app: string) => {
    setSavingPerAppCurve(true);
    try {
      const preset: EqPreset = {
        id: getPerAppPresetId(app),
        name: t.eq.perAppCustomPresetName(app),
        bands: perAppBands.length === 10 ? [...perAppBands] : [...FLAT_BANDS],
        preampDb: perAppPreamp,
      };
      await onSavePerAppCustomEq(app, preset);
      setEditingPerApp(null);
    } finally {
      setSavingPerAppCurve(false);
    }
  };

  const handleRemoveRule = async (app: string) => {
    if (editingPerApp === app) {
      setEditingPerApp(null);
    }
    await onRemovePerAppEq(app);
  };

  return (
    <>
      <header>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[#FAFBFF]">
          {t.eq.title}
        </h1>
      </header>

      {/* Equalizer APO Status */}
      {eqApoInstalled ? (
        <section className="flex items-center justify-between rounded-[14px] border-[0.5px] border-[#30D158]/25 bg-[#30D158]/[0.06] px-4 py-3.5">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-[#30D158]" />
            <div>
              <div className="text-sm font-medium text-[#FAFBFF]">
                {t.eq.apoDetectedTitle}
              </div>
              <div className="mt-0.5 text-xs text-[#98989D]">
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
        <section className="flex items-start gap-3 rounded-[14px] border-[0.5px] border-[#FF9F0A]/25 bg-[#FF9F0A]/[0.06] p-4">
          <AlertCircle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[#FF9F0A]" />
          <div className="flex-1 text-xs">
            <div className="font-medium text-[#FAFBFF]">
              {t.eq.apoMissingTitle}
            </div>
            <p className="mt-1 leading-relaxed text-[#98989D]">
              {t.eq.apoMissingDesc}
            </p>
            <div className="mt-2.5 flex items-center gap-3">
              <button
                type="button"
                onClick={handleOpenDownloadPage}
                className="inline-flex items-center gap-1.5 rounded-[8px] bg-[#FF9F0A]/20 px-3 py-1.5 text-xs font-medium text-[#FFD60A] transition hover:bg-[#FF9F0A]/30"
              >
                {t.eq.apoDownload}
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onReloadEq}
                className="text-xs text-[#98989D] underline-offset-2 hover:text-[#FAFBFF] hover:underline"
              >
                {t.eq.apoRedetect}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Presets */}
      <div className="space-y-2">
        <h2 className={APPLE_SECTION_LABEL_CLASS}>{t.eq.presetsSection}</h2>
        <section className={`${APPLE_CARD_CLASS} p-3`}>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {builtinPresets.map((preset) => {
              const selected = settings.eqActivePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelectEqPreset(preset)}
                  className={`rounded-[10px] border py-2 text-center text-xs font-medium transition-all ${
                    selected
                      ? "border-[#0A84FF]/80 bg-[#0A84FF]/[0.15] text-[#FAFBFF] ring-1 ring-[#0A84FF]/30"
                      : "border-white/[0.08] bg-white/[0.025] text-[#D6D6DE] hover:border-white/[0.15] hover:bg-white/[0.05]"
                  }`}
                >
                  {t.eq.presetLabels[preset.id] ?? preset.name}
                </button>
              );
            })}
          </div>

          {customPresets.length > 0 && (
            <div className="mt-3 border-t border-white/[0.07] pt-3">
              <div className="mb-2 px-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#98989D]">
                {t.eq.customPresetsLabel}
              </div>
              <div className="flex flex-wrap gap-2">
                {customPresets.map((preset) => {
                  const selected = settings.eqActivePresetId === preset.id;
                  return (
                    <div
                      key={preset.id}
                      className={`inline-flex items-center overflow-hidden rounded-[10px] border transition-all ${
                        selected
                          ? "border-[#0A84FF]/80 bg-[#0A84FF]/[0.15] text-[#FAFBFF] ring-1 ring-[#0A84FF]/30"
                          : "border-white/[0.08] bg-white/[0.03] text-[#D6D6DE] hover:border-white/[0.16] hover:bg-white/[0.05]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectEqPreset(preset)}
                        className="px-3 py-1.5 text-xs font-medium"
                      >
                        {preset.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteEqPreset(preset.id)}
                        title={t.eq.deletePresetTitle}
                        aria-label={`${t.eq.deletePresetTitle} ${preset.name}`}
                        className="flex h-full items-center border-l border-white/[0.08] px-2 py-1.5 text-[#98989D] transition hover:bg-[#FF453A]/15 hover:text-[#FF6961]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 10-Band EQ Curve */}
      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#98989D]">
            {t.eq.bandsSection}
          </h2>
          <div className="flex items-center gap-2">
            <SettingsButton
              variant="secondary"
              size="md"
              onClick={() => setSavePresetOpen((o) => !o)}
              className="px-3"
            >
              <BookmarkPlus className="h-3.5 w-3.5" />
              {t.eq.saveAsPreset}
            </SettingsButton>
            <SettingsButton
              variant="primary"
              size="md"
              onClick={onApplyCustomEq}
              className="px-3.5"
            >
              {t.eq.applyCurve}
            </SettingsButton>
          </div>
        </div>

        <section
          className={`${APPLE_CARD_CLASS} divide-y divide-white/[0.07]`}
        >
          {savePresetOpen && (
            <div className="flex items-center gap-2 bg-white/[0.02] px-4 py-3">
              <input
                type="text"
                value={savePresetName}
                onChange={(e) => setSavePresetName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSaveNamedPreset();
                  } else if (e.key === "Escape") {
                    setSavePresetOpen(false);
                  }
                }}
                placeholder={t.eq.savePresetPlaceholder}
                autoFocus
                className="flex-1 rounded-[10px] border border-white/[0.1] bg-[#2C2C2E] px-3 py-1.5 text-xs text-[#FAFBFF] placeholder-[#98989D]/70 outline-none focus:border-[#0A84FF]/80"
              />
              <SettingsButton
                variant="primary"
                size="md"
                disabled={savingPreset}
                onClick={handleSaveNamedPreset}
              >
                <Check className="h-3.5 w-3.5" />
                {t.eq.savePresetConfirm}
              </SettingsButton>
              <SettingsButton
                variant="ghost"
                size="md"
                onClick={() => {
                  setSavePresetOpen(false);
                  setSavePresetName("");
                }}
              >
                {t.common.cancel}
              </SettingsButton>
            </div>
          )}

          {/* Preamp */}
          <div className="px-4 py-3.5">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium text-[#FAFBFF]">
                {t.eq.preampLabel}
              </span>
              <span className="font-mono tabular-nums text-[#78BDFF]">
                {editingPreamp > 0 ? `+${editingPreamp}` : editingPreamp} dB
              </span>
            </div>
            <GlassBeadSlider
              min={-12}
              max={12}
              step={0.5}
              size="lg"
              value={editingPreamp}
              accentColor="#0A84FF"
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
                  <span className="font-mono text-[10px] tabular-nums text-[#78BDFF]">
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
                      accentColor="#0A84FF"
                      onChange={(nextVal) => onEqBandChange(idx, nextVal)}
                      ariaLabel={`EQ ${label}`}
                    />
                  </div>
                  <span className="text-[10px] text-[#98989D]">{label}</span>
                </div>
              );
            })}
          </div>

          {eqStatusMsg && (
            <div className="break-all px-4 py-2.5 text-xs text-[#78BDFF]">
              {eqStatusMsg}
            </div>
          )}
        </section>
      </div>

      {/* Per-App EQ Rules */}
      <div className="space-y-2">
        <div className="px-1">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#98989D]">
            {t.eq.perAppSection}
          </h2>
          {t.eq.perAppDesc && (
            <p className="mt-0.5 text-xs text-[#98989D]/80">{t.eq.perAppDesc}</p>
          )}
        </div>

        <section
          className={`${APPLE_CARD_CLASS} divide-y divide-white/[0.07]`}
        >
          <div className="space-y-2.5 p-3">
            <div className="flex gap-2">
              <input
                type="text"
                list="known-audio-apps"
                value={newRuleApp}
                onChange={(e) => setNewRuleApp(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleAddRule();
                  }
                }}
                placeholder={t.eq.perAppPlaceholder}
                className="flex-1 rounded-[10px] border border-white/[0.1] bg-[#2C2C2E] px-3 py-1.5 text-xs text-[#FAFBFF] placeholder-[#98989D]/70 outline-none focus:border-[#0A84FF]/80"
              />
              <datalist id="known-audio-apps">
                {knownApps.map((app) => (
                  <option key={app} value={app} />
                ))}
              </datalist>
              <EqPresetDropdown
                value={newRulePresetId}
                presets={selectablePresets}
                presetLabels={t.eq.presetLabels}
                onChange={setNewRulePresetId}
                ariaLabel={t.eq.perAppPresetAria}
              />
              <SettingsButton
                variant="secondary"
                size="md"
                onClick={handleAddRule}
                className="px-3.5"
              >
                <Plus className="h-3.5 w-3.5" />
                {t.common.add}
              </SettingsButton>
            </div>

            {quickAddApps.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 px-0.5">
                <span className="text-[11px] text-[#98989D]">
                  {t.eq.perAppQuickAddLabel}:
                </span>
                {quickAddApps.map((app) => (
                  <button
                    key={app}
                    type="button"
                    onClick={() => onAddPerAppEq(app, newRulePresetId)}
                    className="inline-flex items-center gap-1 rounded-full border border-white/[0.09] bg-[#2C2C2E]/80 px-2.5 py-0.5 text-[11px] font-medium text-[#D6D6DE] transition hover:border-[#0A84FF]/50 hover:bg-[#0A84FF]/15 hover:text-[#FAFBFF]"
                  >
                    <Plus className="h-3 w-3 text-[#78BDFF]" />
                    <span className="max-w-[140px] truncate">{app}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {Object.keys(settings.eqPerAppPresets).length === 0 ? (
            <div className="px-4 py-5 text-center text-xs text-[#98989D]">
              {t.eq.perAppEmpty}
            </div>
          ) : (
            <div className="divide-y divide-white/[0.07]">
              {Object.entries(settings.eqPerAppPresets).map(
                ([app, presetId]) => {
                  const dedicatedId = getPerAppPresetId(app);
                  const isCustomCurve = presetId === dedicatedId;
                  const isEditing = editingPerApp === app;
                  const rowPresets = eqPresets.filter(
                    (p) =>
                      !p.id.startsWith("app-") ||
                      p.id === dedicatedId ||
                      p.id === presetId,
                  );

                  return (
                    <div key={app}>
                      <div className="flex items-center justify-between gap-2.5 px-4 py-2.5">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-xs font-medium text-[#FAFBFF]">
                            {app}
                          </span>
                          {isCustomCurve && (
                            <span className="shrink-0 rounded-full bg-[#0A84FF]/15 px-2 py-0.5 text-[10px] font-medium text-[#78BDFF]">
                              {t.eq.perAppCustomBadge}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <EqPresetDropdown
                            value={presetId}
                            presets={rowPresets}
                            presetLabels={t.eq.presetLabels}
                            onChange={(nextId) => onUpdatePerAppEq(app, nextId)}
                            ariaLabel={t.eq.perAppAppPresetAria(app)}
                            compact
                          />
                          <SettingsButton
                            variant={isEditing ? "primary" : "ghost"}
                            size="sm"
                            onClick={() =>
                              handleTogglePerAppEditor(app, presetId)
                            }
                          >
                            <SlidersHorizontal className="h-3 w-3" />
                            {isEditing
                              ? t.eq.perAppEditingCurve
                              : t.eq.perAppEditCurve}
                          </SettingsButton>
                          <SettingsButton
                            variant="danger"
                            size="icon"
                            onClick={() => handleRemoveRule(app)}
                            title={t.eq.perAppRemoveTitle}
                            ariaLabel={t.eq.perAppRemoveTitle}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </SettingsButton>
                        </div>
                      </div>

                      {isEditing && (
                        <div className="space-y-3 border-t border-white/[0.07] bg-black/25 px-4 py-3.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-[#FAFBFF]">
                              {t.eq.perAppEditorTitle(app)}
                            </span>
                            <SettingsButton
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setPerAppBands([...FLAT_BANDS]);
                                setPerAppPreamp(0);
                              }}
                            >
                              <RotateCcw className="h-3 w-3" />
                              {t.eq.perAppResetFlat}
                            </SettingsButton>
                          </div>

                          {/* Per-App Preamp */}
                          <div>
                            <div className="mb-1.5 flex items-center justify-between text-xs">
                              <span className="text-[#D6D6DE]">
                                {t.eq.preampLabel}
                              </span>
                              <span className="font-mono tabular-nums text-[#78BDFF]">
                                {perAppPreamp > 0
                                  ? `+${perAppPreamp}`
                                  : perAppPreamp}{" "}
                                dB
                              </span>
                            </div>
                            <GlassBeadSlider
                              min={-12}
                              max={12}
                              step={0.5}
                              size="lg"
                              value={perAppPreamp}
                              accentColor="#0A84FF"
                              onChange={setPerAppPreamp}
                              ariaLabel={`${app} ${t.eq.preampLabel}`}
                              className="w-full"
                            />
                          </div>

                          {/* Per-App 10-Band Vertical Sliders */}
                          <div className="grid grid-cols-10 gap-1 pt-1">
                            {EQ_BAND_LABELS.map((label, idx) => {
                              const val = perAppBands[idx] ?? 0;
                              return (
                                <div
                                  key={label}
                                  className="flex flex-col items-center gap-2"
                                >
                                  <span className="font-mono text-[10px] tabular-nums text-[#78BDFF]">
                                    {val > 0 ? `+${val}` : val}
                                  </span>
                                  <div className="relative flex h-24 w-7 items-center justify-center">
                                    <div className="pointer-events-none absolute left-1/2 top-1/2 h-[1px] w-4 -translate-x-1/2 bg-white/20" />
                                    <GlassBeadSlider
                                      min={-12}
                                      max={12}
                                      step={0.5}
                                      orientation="vertical"
                                      tickCount={7}
                                      value={val}
                                      accentColor="#0A84FF"
                                      onChange={(nextVal) =>
                                        handlePerAppBandChange(idx, nextVal)
                                      }
                                      ariaLabel={`${app} EQ ${label}`}
                                    />
                                  </div>
                                  <span className="text-[10px] text-[#98989D]">
                                    {label}
                                  </span>
                                </div>
                              );
                            })}
                          </div>

                          <div className="flex items-center justify-end gap-2 pt-1">
                            <SettingsButton
                              variant="ghost"
                              size="sm"
                              onClick={() => setEditingPerApp(null)}
                            >
                              {t.common.cancel}
                            </SettingsButton>
                            <SettingsButton
                              variant="primary"
                              size="sm"
                              disabled={savingPerAppCurve}
                              onClick={() => handleSavePerAppCurve(app)}
                            >
                              <Check className="h-3.5 w-3.5" />
                              {t.eq.perAppSaveCurve}
                            </SettingsButton>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                },
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
