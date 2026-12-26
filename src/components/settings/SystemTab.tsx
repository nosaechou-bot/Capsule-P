import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, ExternalLink, RefreshCw, RotateCcw } from "lucide-react";
import { LiquidGlassButton } from "../LiquidGlassSurface";
import { AppSettings } from "../../types/ipc";
import { LANGUAGE_OPTIONS, useI18n } from "../../i18n";
import {
  checkForGitHubUpdate,
  type UpdateCheckResult,
} from "../../utils/updater";
import {
  SettingRow,
  SettingsCard,
  SettingsSectionHeader,
  ToggleSwitch,
} from "./SettingsShared";

interface SystemTabProps {
  settings: AppSettings;
  appVersion: string;
  autostartMsg: string | null;
  onToggleAutoStart: (enabled: boolean) => Promise<void>;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onResetSettings: () => Promise<void>;
}

export function SystemTab({
  settings,
  appVersion,
  autostartMsg,
  onToggleAutoStart,
  onUpdateSettings,
  onResetSettings,
}: SystemTabProps) {
  const t = useI18n(settings.language);
  const [confirmReset, setConfirmReset] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const autoCheckedRef = useRef(false);

  const handleCheckUpdate = useCallback(async () => {
    setUpdateChecking(true);
    setUpdateError(null);
    try {
      const res = await checkForGitHubUpdate(appVersion);
      setUpdateResult(res);
    } catch {
      setUpdateError(t.system.updateCheckFailed);
    } finally {
      setUpdateChecking(false);
    }
  }, [appVersion, t.system.updateCheckFailed]);

  useEffect(() => {
    if (!settings.autoCheckUpdates || autoCheckedRef.current) return;
    autoCheckedRef.current = true;
    handleCheckUpdate();
  }, [settings.autoCheckUpdates, handleCheckUpdate]);

  const handleDownloadAndInstall = async () => {
    if (!updateResult?.downloadUrl || !updateResult.assetName) return;
    setUpdateInstalling(true);
    setUpdateError(null);
    try {
      await invoke("download_and_install_update", {
        url: updateResult.downloadUrl,
        fileName: updateResult.assetName,
      });
    } catch {
      setUpdateError(t.system.updateCheckFailed);
      setUpdateInstalling(false);
    }
  };

  const handleOpenReleasePage = () => {
    if (!updateResult?.releaseUrl) return;
    invoke("open_release_page", { url: updateResult.releaseUrl }).catch(() => {
      window.open(updateResult.releaseUrl, "_blank", "noopener,noreferrer");
    });
  };

  return (
    <>
      <header>
        <h1 className="text-lg font-semibold tracking-tight text-white">
          {t.system.title}
        </h1>
      </header>

      <SettingsCard divided>
        <SettingRow
          title={t.system.languageTitle}
          description={t.system.languageDesc}
        >
          <div className="flex rounded-lg border border-white/10 bg-black/30 p-0.5">
            {LANGUAGE_OPTIONS.map((opt) => {
              const selected = settings.language === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateSettings({ language: opt.id })}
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

        <div className="pt-2.5">
          <SettingRow
            title={t.system.autoStartTitle}
            description={t.system.autoStartDesc}
          >
            <ToggleSwitch
              checked={settings.autoStart}
              onChange={onToggleAutoStart}
              ariaLabel={t.system.autoStartTitle}
            />
          </SettingRow>
          {autostartMsg && (
            <div className="mt-1 text-xs text-emerald-400">{autostartMsg}</div>
          )}
        </div>

        <div className="pt-2.5">
          <SettingRow
            title={t.system.autoUpdateTitle}
            description={t.system.autoUpdateDesc}
          >
            <ToggleSwitch
              checked={settings.autoCheckUpdates}
              onChange={(v) => onUpdateSettings({ autoCheckUpdates: v })}
              ariaLabel={t.system.autoUpdateTitle}
            />
          </SettingRow>

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 pb-0.5">
            <div className="text-xs">
              {updateError ? (
                <span className="text-rose-400">{updateError}</span>
              ) : updateResult?.hasUpdate ? (
                <span className="font-medium text-sky-400">
                  {t.system.updateAvailable(updateResult.latestVersion)}
                </span>
              ) : updateResult ? (
                <span className="text-emerald-400">{t.system.upToDate}</span>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              {updateResult?.hasUpdate && updateResult.downloadUrl && (
                <LiquidGlassButton
                  variant="pill"
                  emphasis="primary"
                  noDropShadow
                  bezelWidth={10}
                  refractScale={38}
                  disabled={updateInstalling}
                  onClick={handleDownloadAndInstall}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                >
                  <Download className="h-3.5 w-3.5" />
                  {updateInstalling
                    ? t.system.downloadingUpdate
                    : t.system.downloadAndInstall}
                </LiquidGlassButton>
              )}
              {updateResult?.hasUpdate && (
                <LiquidGlassButton
                  variant="pill"
                  noDropShadow
                  bezelWidth={9}
                  refractScale={36}
                  onClick={handleOpenReleasePage}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs text-zinc-200"
                >
                  <ExternalLink className="h-3 w-3" />
                  {t.system.openReleasePage}
                </LiquidGlassButton>
              )}
              <LiquidGlassButton
                variant="pill"
                noDropShadow
                bezelWidth={9}
                refractScale={36}
                disabled={updateChecking || updateInstalling}
                onClick={handleCheckUpdate}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-zinc-200"
              >
                <RefreshCw
                  className={`h-3 w-3 ${updateChecking ? "animate-spin" : ""}`}
                />
                {updateChecking ? t.system.checkingUpdate : t.system.checkUpdate}
              </LiquidGlassButton>
            </div>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard>
        <SettingsSectionHeader className="mb-3">
          {t.system.aboutSection}
        </SettingsSectionHeader>
        <div className="divide-y divide-white/[0.06] text-xs text-zinc-300">
          <div className="flex justify-between py-2 first:pt-0">
            <span className="text-zinc-400">{t.system.version}</span>
            <span className="font-mono text-zinc-100">v{appVersion}</span>
          </div>
          <div className="flex justify-between py-2">
            <span className="text-zinc-400">{t.system.audioEngine}</span>
            <span>Windows SMTC + WASAPI Loopback</span>
          </div>
          <div className="flex justify-between py-2 last:pb-0">
            <span className="text-zinc-400">{t.system.framework}</span>
            <span>Tauri v2 + React + TypeScript</span>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard className="flex items-center justify-between gap-4 border-rose-500/20">
        <div>
          <div className="text-[13px] font-medium text-zinc-100">
            {t.system.resetTitle}
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-400">
            {t.system.resetDesc}
          </div>
        </div>
        {confirmReset ? (
          <div className="flex shrink-0 items-center gap-2">
            <LiquidGlassButton
              variant="pill"
              noDropShadow
              bezelWidth={9}
              refractScale={36}
              onClick={() => setConfirmReset(false)}
              className="px-3 py-1.5 text-xs font-medium"
            >
              {t.common.cancel}
            </LiquidGlassButton>
            <LiquidGlassButton
              variant="pill"
              emphasis="primary"
              noDropShadow
              bezelWidth={10}
              refractScale={40}
              onClick={async () => {
                await onResetSettings();
                setConfirmReset(false);
              }}
              className="px-3.5 py-1.5 text-xs font-medium"
              style={{ background: "rgba(244, 63, 94, 0.72)" }}
            >
              {t.system.resetConfirm}
            </LiquidGlassButton>
          </div>
        ) : (
          <LiquidGlassButton
            variant="pill"
            noDropShadow
            bezelWidth={10}
            refractScale={38}
            onClick={() => setConfirmReset(true)}
            className="flex shrink-0 items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium !text-rose-300"
            style={{ background: "rgba(244, 63, 94, 0.18)" }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t.system.resetButton}
          </LiquidGlassButton>
        )}
      </SettingsCard>
    </>
  );
}
