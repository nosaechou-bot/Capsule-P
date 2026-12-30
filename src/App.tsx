import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { MotionConfig } from "framer-motion";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AppSettings,
  DEFAULT_APP_SETTINGS,
  IPC_EVENTS,
} from "./types/ipc";

const CapsuleView = lazy(() => import("./components/CapsuleView"));
const SettingsView = lazy(() => import("./components/SettingsView"));

const FALLBACK_APP_VERSION =
  typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.1.0";

const PREVIEW_SETTINGS_STORAGE_KEY = "capsule_p_preview_settings_v1";

function sanitizeAppSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const merged: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    ...(raw && typeof raw === "object" ? raw : {}),
  };
  if (
    merged.displayMode !== "compact" &&
    merged.displayMode !== "expanded" &&
    merged.displayMode !== "waterdrop"
  ) {
    merged.displayMode = "compact";
  }
  merged.pauseSleepSeconds = Number.isFinite(merged.pauseSleepSeconds)
    ? Math.max(0, Math.min(120, Math.round(merged.pauseSleepSeconds)))
    : DEFAULT_APP_SETTINGS.pauseSleepSeconds;
  merged.autoDuckLevel = Number.isFinite(merged.autoDuckLevel)
    ? Math.max(0.05, Math.min(0.9, merged.autoDuckLevel))
    : DEFAULT_APP_SETTINGS.autoDuckLevel;
  return merged;
}

function loadPreviewSettings(): AppSettings {
  if (typeof window === "undefined") return DEFAULT_APP_SETTINGS;
  try {
    const raw = window.localStorage.getItem(PREVIEW_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_APP_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return sanitizeAppSettings(parsed);
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

function savePreviewSettings(next: AppSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREVIEW_SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota or storage restriction errors in preview
  }
}

export default function App() {
  const [hash, setHash] = useState<string>(() => window.location.hash);
  const [settings, setSettings] = useState<AppSettings>(() => loadPreviewSettings());
  const [isBackendConnected, setIsBackendConnected] = useState<boolean>(false);
  const [appVersion, setAppVersion] = useState<string>(FALLBACK_APP_VERSION);
  const settingsRef = useRef<AppSettings>(settings);

  const isSettings = hash === "#settings";

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (isSettings) {
      root.classList.add("settings-window");
    } else {
      root.classList.remove("settings-window");
    }
    return () => {
      root.classList.remove("settings-window");
    };
  }, [isSettings]);

  useEffect(() => {
    let active = true;
    let unlistenSettings: (() => void) | null = null;

    invoke<AppSettings>("get_settings")
      .then((loaded) => {
        if (!active || !loaded) return;
        const merged = sanitizeAppSettings(loaded);
        settingsRef.current = merged;
        setSettings(merged);
        setIsBackendConnected(true);
      })
      .catch(() => {
        if (!active) return;
        setIsBackendConnected(false);
      });

    getVersion()
      .then((ver) => {
        if (active && ver) setAppVersion(ver);
      })
      .catch(() => {
        // Keep Vite-injected package.json version when running outside Tauri runtime
      });

    listen<AppSettings>(IPC_EVENTS.SETTINGS_CHANGED, (event) => {
      if (!active || !event.payload) return;
      const merged = sanitizeAppSettings(event.payload);
      settingsRef.current = merged;
      setSettings(merged);
      setIsBackendConnected(true);
    })
      .then((unlisten) => {
        if (!active) {
          unlisten();
        } else {
          unlistenSettings = unlisten;
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unlistenSettings?.();
    };
  }, []);

  const handleUpdateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      const next = sanitizeAppSettings({ ...settingsRef.current, ...patch });
      settingsRef.current = next;
      setSettings(next);
      savePreviewSettings(next);

      try {
        const saved = await invoke<AppSettings>("update_settings", {
          settings: next,
        });
        if (saved) {
          const merged = sanitizeAppSettings(saved);
          settingsRef.current = merged;
          setSettings(merged);
        }
      } catch {
        // Keep persisted preview state in non-Tauri browser preview
      }
    },
    []
  );

  const handleResetSettings = useCallback(async () => {
    try {
      const reset = await invoke<AppSettings>("reset_settings");
      const merged = sanitizeAppSettings(reset);
      settingsRef.current = merged;
      setSettings(merged);
      savePreviewSettings(merged);
    } catch {
      settingsRef.current = DEFAULT_APP_SETTINGS;
      setSettings(DEFAULT_APP_SETTINGS);
      savePreviewSettings(DEFAULT_APP_SETTINGS);
    }
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <Suspense fallback={null}>
        {isSettings ? (
          <SettingsView
            settings={settings}
            isBackendConnected={isBackendConnected}
            appVersion={appVersion}
            onUpdateSettings={handleUpdateSettings}
            onResetSettings={handleResetSettings}
          />
        ) : (
          <CapsuleView
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
          />
        )}
      </Suspense>
    </MotionConfig>
  );
}
