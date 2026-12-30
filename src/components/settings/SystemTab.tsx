import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, ExternalLink, RefreshCw, RotateCcw } from "lucide-react";
import { AppSettings } from "../../types/ipc";
import { LANGUAGE_OPTIONS, useI18n } from "../../i18n";
import {
  checkForGitHubUpdate,
  type UpdateCheckResult,
} from "../../utils/updater";
import {
  SettingRow,
  SettingsButton,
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
        expectedSha256: updateResult.sha256,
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
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[#FAFBFF]">
          {t.system.title}
        </h1>
      </header>

      <SettingsCard divided>
        <SettingRow
          title={t.system.languageTitle}
          description={t.system.languageDesc}
        >
          <div className="flex rounded-[9px] border border-white/[0.08] bg-black/35 p-0.5">
            {LANGUAGE_OPTIONS.map((opt) => {
              const selected = settings.language === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateSettings({ language: opt.id })}
                  className={`whitespace-nowrap rounded-[7px] px-2.5 py-1 text-xs font-medium transition-all ${
                    selected
                      ? "bg-white/[0.18] text-[#FAFBFF] shadow-[inset_0_0.5px_0_rgba(255,255,255,0.35),0_1px_4px_rgba(0,0,0,0.35)]"
                      : "text-[#98989D] hover:text-[#FAFBFF]"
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
            <div className="mt-1 text-xs text-[#30D158]">{autostartMsg}</div>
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
                <span className="text-[#FF6961]">{updateError}</span>
              ) : updateResult?.hasUpdate ? (
                <span className="font-medium text-[#78BDFF]">
                  {t.system.updateAvailable(updateResult.latestVersion)}
                </span>
              ) : updateResult ? (
                <span className="text-[#30D158]">{t.system.upToDate}</span>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              {updateResult?.hasUpdate && updateResult.downloadUrl && (
                <SettingsButton
                  variant="primary"
                  size="md"
                  disabled={updateInstalling}
                  onClick={handleDownloadAndInstall}
                >
                  <Download className="h-3.5 w-3.5" />
                  {updateInstalling
                    ? t.system.downloadingUpdate
                    : t.system.downloadAndInstall}
                </SettingsButton>
              )}
              {updateResult?.hasUpdate && (
                <SettingsButton
                  variant="secondary"
                  size="md"
                  onClick={handleOpenReleasePage}
                  className="px-2.5"
                >
                  <ExternalLink className="h-3 w-3" />
                  {t.system.openReleasePage}
                </SettingsButton>
              )}
              <SettingsButton
                variant="secondary"
                size="md"
                disabled={updateChecking || updateInstalling}
                onClick={handleCheckUpdate}
              >
                <RefreshCw
                  className={`h-3 w-3 ${updateChecking ? "animate-spin" : ""}`}
                />
                {updateChecking ? t.system.checkingUpdate : t.system.checkUpdate}
              </SettingsButton>
            </div>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard>
        <SettingsSectionHeader className="mb-3">
          {t.system.aboutSection}
        </SettingsSectionHeader>
        <div className="divide-y divide-white/[0.07] text-xs text-[#D6D6DE]">
          <div className="flex justify-between py-2 first:pt-0">
            <span className="text-[#98989D]">{t.system.version}</span>
            <span className="font-mono text-[#FAFBFF]">v{appVersion}</span>
          </div>
          <div className="flex justify-between py-2">
            <span className="text-[#98989D]">{t.system.audioEngine}</span>
            <span>Windows SMTC + WASAPI Loopback</span>
          </div>
          <div className="flex justify-between py-2 last:pb-0">
            <span className="text-[#98989D]">{t.system.framework}</span>
            <span>Tauri v2 + React + TypeScript</span>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard className="flex items-center justify-between gap-4 border-[#FF453A]/25">
        <div>
          <div className="text-[13px] font-medium text-[#FAFBFF]">
            {t.system.resetTitle}
          </div>
          <div className="mt-0.5 text-[11px] text-[#98989D]">
            {t.system.resetDesc}
          </div>
        </div>
        {confirmReset ? (
          <div className="flex shrink-0 items-center gap-2">
            <SettingsButton
              variant="secondary"
              size="md"
              onClick={() => setConfirmReset(false)}
            >
              {t.common.cancel}
            </SettingsButton>
            <SettingsButton
              variant="danger"
              size="md"
              onClick={async () => {
                await onResetSettings();
                setConfirmReset(false);
              }}
              className="!bg-[#FF453A] !border-[#FF453A]/50 !text-white hover:!bg-[#FF453A]/90 active:!bg-[#D73A31]"
            >
              {t.system.resetConfirm}
            </SettingsButton>
          </div>
        ) : (
          <SettingsButton
            variant="danger"
            size="md"
            onClick={() => setConfirmReset(true)}
            className="px-3.5"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t.system.resetButton}
          </SettingsButton>
        )}
      </SettingsCard>
    </>
  );
}
