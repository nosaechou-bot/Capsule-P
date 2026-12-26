import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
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

export default function App() {
  const [hash, setHash] = useState<string>(() => window.location.hash);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [isBackendConnected, setIsBackendConnected] = useState<boolean>(false);
  const [appVersion, setAppVersion] = useState<string>(FALLBACK_APP_VERSION);
  const settingsRef = useRef<AppSettings>(DEFAULT_APP_SETTINGS);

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
        const merged: AppSettings = { ...DEFAULT_APP_SETTINGS, ...loaded };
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
      const merged: AppSettings = {
        ...DEFAULT_APP_SETTINGS,
        ...event.payload,
      };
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
      const next: AppSettings = { ...settingsRef.current, ...patch };
      settingsRef.current = next;
      setSettings(next);

      try {
        const saved = await invoke<AppSettings>("update_settings", {
          settings: next,
        });
        if (saved) {
          const merged: AppSettings = { ...DEFAULT_APP_SETTINGS, ...saved };
          settingsRef.current = merged;
          setSettings(merged);
        }
      } catch {
        // Keep optimistic UI state in non-Tauri preview
      }
    },
    []
  );

  const handleResetSettings = useCallback(async () => {
    try {
      const reset = await invoke<AppSettings>("reset_settings");
      const merged: AppSettings = { ...DEFAULT_APP_SETTINGS, ...reset };
      settingsRef.current = merged;
      setSettings(merged);
    } catch {
      settingsRef.current = DEFAULT_APP_SETTINGS;
      setSettings(DEFAULT_APP_SETTINGS);
    }
  }, []);

  if (isSettings) {
    return (
      <Suspense fallback={null}>
        <SettingsView
          settings={settings}
          isBackendConnected={isBackendConnected}
          appVersion={appVersion}
          onUpdateSettings={handleUpdateSettings}
          onResetSettings={handleResetSettings}
        />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={null}>
      <CapsuleView
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
      />
    </Suspense>
  );
}
