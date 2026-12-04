"use client";

import { useMemo, useSyncExternalStore } from "react";
import { HardDrive, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/primitives";
import { useI18n } from "@/lib/i18n/client";
import { readGooglePickerPublicConfig } from "@/modules/documents/google-picker-config";
import { googlePickerErrorMessage } from "@/modules/documents/google-picker-errors";
import {
  connectDrive,
  getDriveSessionServerState,
  getDriveSessionState,
  subscribeDriveSession,
  type DriveSessionState,
} from "@/modules/documents/drive-browser";

/** Shared Google Drive session for every explorer on the page. */
export function useDriveSession(): DriveSessionState {
  return useSyncExternalStore(subscribeDriveSession, getDriveSessionState, getDriveSessionServerState);
}

/** Drive browsing needs the public OAuth client id and the picker flag (same Google Cloud app). */
export function useDriveClientId(): string | null {
  return useMemo(() => {
    const config = readGooglePickerPublicConfig({
      NEXT_PUBLIC_GOOGLE_PICKER_ENABLED: process.env.NEXT_PUBLIC_GOOGLE_PICKER_ENABLED,
      NEXT_PUBLIC_GOOGLE_OAUTH_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_OAUTH_CLIENT_ID,
      NEXT_PUBLIC_GOOGLE_PICKER_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY,
    });
    return config.enabledFlag && config.clientId ? config.clientId : null;
  }, []);
}

export function useDriveErrorMessage(code: DriveSessionState["error"]): string | null {
  const { t, locale } = useI18n();
  if (!code) return null;
  if (code === "forbidden" || code === "not_found" || code === "token_expired" || code === "network") {
    return t.drive.errors[code];
  }
  return googlePickerErrorMessage(code, locale);
}

/**
 * Shown in place of Drive content until the user connects (one click per tab; Google
 * closes its window by itself after the first consent).
 */
export function DriveConnectPanel({ compact }: { compact?: boolean }) {
  const { t } = useI18n();
  const clientId = useDriveClientId();
  const session = useDriveSession();
  const error = useDriveErrorMessage(session.error);

  if (!clientId) {
    return <p className="text-sm text-muted">{t.drive.notConfigured}</p>;
  }

  return (
    <div
      className={
        compact
          ? "flex flex-wrap items-center gap-3"
          : "flex flex-col items-center gap-3 rounded-[var(--radius-surface)] border border-dashed border-line bg-surface-muted px-4 py-8 text-center"
      }
      data-testid="drive-connect"
    >
      {!compact ? (
        <span className="grid size-11 place-items-center rounded-full bg-primary-soft text-primary">
          <HardDrive className="size-5" aria-hidden />
        </span>
      ) : null}
      <div className={compact ? "min-w-0 flex-1" : "max-w-md"}>
        <p className="text-sm font-semibold text-ink">{t.drive.connectTitle}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted">{t.drive.connectBody}</p>
        {error ? <p className="mt-2 text-xs text-danger">{error}</p> : null}
      </div>
      <Button
        type="button"
        onClick={() => void connectDrive(clientId)}
        disabled={session.status === "connecting"}
        data-testid="drive-connect-button"
      >
        {session.status === "connecting" ? (
          <RefreshCw className="size-4 animate-spin" aria-hidden />
        ) : (
          <HardDrive className="size-4" aria-hidden />
        )}
        {session.status === "connecting" ? t.drive.connecting : t.drive.connect}
      </Button>
    </div>
  );
}
