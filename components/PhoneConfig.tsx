"use client";

import { memo, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { usePageHidden } from "@/hooks/usePageHidden";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/errors";
import { readJsonBody, readJsonOrThrow } from "@/lib/fetch-json";
import {
  ANDROID_APP_URL,
  WEB_PASSWORD_MIN_LENGTH,
  type PhoneAccessCode,
  type PhoneAccessState,
  type PhoneAccessStatus,
  type QrCode,
} from "@/lib/phone-access/types";
import type { MessageKey, Translate } from "@/lib/i18n/types";
import { aroundMarker, LINK_MARKER, megabytes, networkRows, passwordProblem } from "./phone-config-helpers";
import { ConfigButton, ConfigDetailGrid, ConfigDetailGridRow, ConfigStatusDot, ConfigSwitch } from "./SettingsUi";

type PhoneAction =
  | { action: "enable" | "disable" | "download" | "cancel-download" | "new-key" }
  | { action: "nodes"; nodes: string };

const POLL_MS = 2000;
const IPHONE_APP_URL = "https://apps.apple.com/app/easytier/id6788989728";

const STATE_KEYS: Partial<Record<PhoneAccessState, MessageKey>> = {
  starting: "phone.status.starting",
  offline: "phone.status.offline",
  waiting: "phone.status.waiting",
  "no-password": "phone.status.noPassword",
  "no-easytier": "phone.status.noEasyTier",
};

/** A translated sentence with a link (or code) where its placeholder was. */
function Sentence({ text, children }: { text: string; children: ReactNode }) {
  const [before, after] = aroundMarker(text);
  return <>{before}{children}{after}</>;
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
}

/** Black on white in every theme: some scanners cannot read an inverted code. */
function QrImage({ code, label, small = false }: { code: QrCode; label: string; small?: boolean }) {
  return (
    <svg className={`settings-phone-qr${small ? " is-small" : ""}`} viewBox={`0 0 ${code.size} ${code.size}`} shapeRendering="crispEdges" role="img" aria-label={label}>
      <path fill="#fff" d={`M0 0h${code.size}v${code.size}H0z`} />
      <path fill="#000" d={code.path} />
    </svg>
  );
}

/** Two fields for a new password; the server sets the session cookie with its answer. */
function PasswordFields({ submitLabel, lead, onSaved, onCancel }: {
  submitLabel: string;
  lead?: string;
  onSaved: () => void;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => firstRef.current?.focus(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = passwordProblem(password, repeat);
    if (problem) {
      setError(problem === "too-short"
        ? t("phone.passwordTooShort", { count: WEB_PASSWORD_MIN_LENGTH })
        : t("phone.passwordMismatch"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/web-auth/password", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!response.ok) {
        const { reason, error: message } = await readJsonBody<{ reason?: string; error?: string }>(response).catch(() => ({} as { reason?: string; error?: string }));
        setError(reason === "too-short"
          ? t("phone.passwordTooShort", { count: WEB_PASSWORD_MIN_LENGTH })
          : reason === "environment" ? t("phone.passwordEnvironment") : message || t("phone.passwordSaveFailed"));
        return;
      }
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="settings-phone-form" onSubmit={(event) => void submit(event)}>
      {lead && <p className="settings-general-description">{lead}</p>}
      <input
        ref={firstRef}
        className="config-add-source-input"
        type="password"
        autoComplete="new-password"
        placeholder={t("phone.newPassword", { count: WEB_PASSWORD_MIN_LENGTH })}
        aria-label={t("phone.newPassword", { count: WEB_PASSWORD_MIN_LENGTH })}
        value={password}
        readOnly={saving}
        onChange={(event) => { setPassword(event.target.value); setError(null); }}
      />
      <input
        className="config-add-source-input"
        type="password"
        autoComplete="new-password"
        placeholder={t("phone.repeatPassword")}
        aria-label={t("phone.repeatPassword")}
        value={repeat}
        readOnly={saving}
        onChange={(event) => { setRepeat(event.target.value); setError(null); }}
      />
      <div className="settings-phone-actions">
        <ConfigButton type="submit" variant="primary" size="small" disabled={saving || !password}>{submitLabel}</ConfigButton>
        {onCancel && <ConfigButton size="small" disabled={saving} onClick={onCancel}>{t("i18n.cancel")}</ConfigButton>}
      </div>
      {error && <p role="alert" className="settings-general-error">{error}</p>}
    </form>
  );
}

/**
 * The three ways to set a phone up, with the codes. Memoized: a poll that
 * changes a phone's round trip leaves the codes alone.
 */
const PhoneWays = memo(function PhoneWays({ code, t, locale }: { code: PhoneAccessCode; t: Translate; locale: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    // Not navigator.clipboard: over plain HTTP from another device there is none.
    await copyText(code.configText).then(() => setCopied(true), () => {});
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([code.configText], { type: "application/toml" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: "pi-web-phone.toml" });
    link.click();
    URL.revokeObjectURL(url);
  };

  const configButtons = (
    <div className="settings-phone-actions">
      <ConfigButton size="small" onClick={() => void copy()}>{copied ? t("i18n.copied") : t("phone.copyConfig")}</ConfigButton>
      <ConfigButton size="small" onClick={download}>{t("phone.downloadConfig")}</ConfigButton>
    </div>
  );
  const openAddress = (
    <li><Sentence text={t("phone.openAddress", { address: LINK_MARKER })}><code>{code.address}</code></Sentence></li>
  );

  return (
    <>
      <details className="settings-phone-way" name="phone-way" open>
        <summary>{t("phone.wayApp")}</summary>
        <ol>
          <li>
            <Sentence text={t("phone.appInstall", { name: LINK_MARKER })}><ExternalLink href={ANDROID_APP_URL}>Pi Web</ExternalLink></Sentence>
            <QrImage code={code.install} label={ANDROID_APP_URL} small />
          </li>
          <li>
            {t("phone.appScan")}
            <QrImage code={code.app} label={t("phone.wayApp")} />
          </li>
        </ol>
      </details>
      <details className="settings-phone-way" name="phone-way">
        <summary>{t("phone.wayEasyTier")}</summary>
        <ol>
          <li>
            <Sentence text={t("phone.easyTierInstall", { name: LINK_MARKER })}>
              <ExternalLink href={`https://easytier.cn/${locale.startsWith("zh") ? "" : "en/"}guide/download.html`}>EasyTier</ExternalLink>
            </Sentence>
          </li>
          <li>{t("phone.easyTierPaste")}</li>
          {openAddress}
        </ol>
        <QrImage code={code.config} label={t("phone.wayEasyTier")} />
        {configButtons}
      </details>
      <details className="settings-phone-way" name="phone-way">
        <summary>{t("phone.wayIphone")}</summary>
        <ol>
          <li><Sentence text={t("phone.iphoneInstall", { name: LINK_MARKER })}><ExternalLink href={IPHONE_APP_URL}>EasyTier</ExternalLink></Sentence></li>
          <li>{t("phone.iphoneImport")}</li>
          {openAddress}
        </ol>
        <p className="settings-general-description">{t("phone.iphoneVpn")}</p>
        {configButtons}
      </details>
    </>
  );
});

export function PhoneConfig({ active, onPasswordChange }: {
  /** The section is the one shown: only then does it poll and hold the codes. */
  active: boolean;
  /** A password was set or removed, which General's Log out row follows. */
  onPasswordChange: () => void;
}) {
  const { locale, t } = useI18n();
  const hidden = usePageHidden();
  const [status, setStatus] = useState<PhoneAccessStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Turning on with a password or EasyTier missing first asks for it; nothing is sent until then.
  const [opened, setOpened] = useState(false);
  // The download was asked for to turn on: once it is in, the page sends enable itself.
  const [enableAfterDownload, setEnableAfterDownload] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<PhoneAccessCode | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [nodesDraft, setNodesDraft] = useState<string | null>(null);
  const [editingPassword, setEditingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  // Only the latest request's answer is shown: a poll sent before an action answers with the old state.
  const requestRef = useRef(0);

  const show = useCallback((next: PhoneAccessStatus, request: number) => {
    if (request !== requestRef.current) return;
    // The same answer keeps the same object, so a quiet poll renders nothing.
    setStatus((current) => current && JSON.stringify(current) === JSON.stringify(next) ? current : next);
  }, []);

  const refresh = useCallback(async (): Promise<PhoneAccessStatus | null> => {
    const request = ++requestRef.current;
    try {
      const next = await readJsonOrThrow<PhoneAccessStatus>(await fetch("/api/phone-access", { cache: "no-store" }));
      show(next, request);
      setLoadError(null);
      return next;
    } catch (cause) {
      if (request === requestRef.current) setLoadError(errorMessage(cause));
      return null;
    }
  }, [show]);

  const polling = status !== null && (status.state !== "off" || status.easytier.downloading !== null);
  useEffect(() => {
    if (active && !hidden) void refresh();
  }, [active, hidden, refresh]);
  useEffect(() => {
    if (!active || hidden || !polling) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [active, hidden, polling, refresh]);

  // A password half typed does not wait for the next visit.
  useEffect(() => {
    if (!active) setEditingPassword(false);
  }, [active]);

  // Fetched when the code changes, and dropped when the section is left. The last
  // one stays until its successor is there: every few minutes the sign-in code is a
  // new one, and the steps someone is reading must not fold or jump then.
  const codeId = active && status?.enabled ? status.codeId : null;
  useEffect(() => {
    setCodeError(null);
    if (!codeId) {
      setCode(null);
      return;
    }
    let cancelled = false;
    void fetch("/api/phone-access/code", { cache: "no-store" })
      .then((response) => readJsonOrThrow<PhoneAccessCode>(response))
      .then((next) => { if (!cancelled) setCode(next); })
      .catch((cause) => { if (!cancelled) setCodeError(errorMessage(cause)); });
    return () => { cancelled = true; };
  }, [codeId]);

  const send = useCallback(async (body: PhoneAction): Promise<PhoneAccessStatus | null> => {
    const request = ++requestRef.current;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/phone-access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await readJsonBody<PhoneAccessStatus & { error?: string; reason?: string; port?: number | null }>(response);
      if (!response.ok) {
        const reason = data.reason;
        if (reason === "password-required" || reason === "easytier-required") {
          setOpened(true);
          void refresh();
        } else if (reason === "unavailable") setError(t("phone.unavailable"));
        else if (reason === "elsewhere") setError(data.port ? t("phone.elsewhere", { port: data.port }) : t("phone.elsewhereUnknown"));
        else if (reason === "bad-nodes") setError(t("phone.badNodes"));
        else setError(data.error || t("phone.saveFailed"));
        return null;
      }
      show(data, request);
      return data;
    } catch (cause) {
      setError(errorMessage(cause));
      return null;
    } finally {
      setBusy(false);
    }
  }, [refresh, show, t]);

  const enable = useCallback(async () => {
    if (await send({ action: "enable" })) setOpened(false);
  }, [send]);

  useEffect(() => {
    if (!enableAfterDownload || !status) return;
    if (status.easytier.ready) {
      setEnableAfterDownload(false);
      void enable();
    } else if (!status.easytier.downloading) {
      // Failed or cancelled: the reason shows where the download was.
      setEnableAfterDownload(false);
    }
  }, [enable, enableAfterDownload, status]);

  if (!status) {
    return (
      <div className="settings-general">
        <section className="settings-general-section">
          <div className="settings-chat-options">
            <div className="settings-chat-option settings-chat-switch-option">
              <h3 className="settings-general-heading">{t("phone.switch")}</h3>
              <ConfigSwitch checked={false} disabled loading={!loadError} label={t("phone.switch")} onChange={() => {}} />
            </div>
          </div>
          {loadError && <p role="alert" className="settings-general-error">{t("phone.loadFailed")} {loadError}</p>}
        </section>
      </div>
    );
  }

  const { easytier } = status;
  const checked = status.enabled || opened;
  // Asked for after the switch, or because a switch that is on waits for it.
  const asking = status.available && ((opened && !status.enabled) || status.state === "no-password" || status.state === "no-easytier");

  const toggle = (on: boolean) => {
    setError(null);
    if (on) {
      if (status.password !== "none" && easytier.ready) void enable();
      else setOpened(true);
      return;
    }
    if (status.enabled) {
      if (window.confirm(t("phone.turnOffConfirm"))) void send({ action: "disable" });
      return;
    }
    setOpened(false);
    setEnableAfterDownload(false);
    if (easytier.downloading) void send({ action: "cancel-download" });
  };

  const downloadAndEnable = async () => {
    if (await send({ action: "download" })) setEnableAfterDownload(true);
  };

  const passwordSaved = async () => {
    setEditingPassword(false);
    onPasswordChange();
    const next = await refresh();
    if (asking && next?.easytier.ready) void enable();
  };

  const removePassword = async () => {
    if (!window.confirm(t("phone.removePasswordConfirm"))) return;
    setRemoving(true);
    setPasswordError(null);
    try {
      const response = await fetch("/api/web-auth/password", { method: "DELETE" });
      if (!response.ok) {
        const { reason, error: message } = await readJsonBody<{ reason?: string; error?: string }>(response).catch(() => ({} as { reason?: string; error?: string }));
        setPasswordError(reason === "phone-access" ? t("phone.removeWhileOn")
          : reason === "network" ? t("phone.removeNetwork")
          : reason === "environment" ? t("phone.passwordEnvironment")
          : message || t("phone.passwordSaveFailed"));
        return;
      }
      onPasswordChange();
      void refresh();
    } catch (cause) {
      setPasswordError(errorMessage(cause));
    } finally {
      setRemoving(false);
    }
  };

  const changeNodes = () => {
    const nodes = (nodesDraft ?? "").trim() || status.defaultNodes.join(", ");
    if (!window.confirm(t("phone.nodesConfirm"))) return;
    void send({ action: "nodes", nodes }).then((next) => { if (next) setNodesDraft(null); });
  };

  const newKey = () => {
    if (window.confirm(t("phone.newKeyConfirm"))) void send({ action: "new-key" });
  };

  const statusText = status.state === "connected" ? t("phone.status.connected", { count: status.phones.length })
    : status.state === "failed" ? t("phone.status.failed", { error: status.failure ?? "" })
    : status.state === "elsewhere" ? (status.port ? t("phone.elsewhere", { port: status.port }) : t("phone.elsewhereUnknown"))
    : STATE_KEYS[status.state] ? t(STATE_KEYS[status.state]!) : "";
  const rows = networkRows(status.phones, status.nodes, {
    phone: t("phone.phone"),
    direct: t("phone.direct"),
    relayed: t("phone.relayed"),
    via: (name) => t("phone.via", { name }),
    node: t("phone.node"),
    notConnected: t("phone.notConnected"),
  });
  const savedNodes = status.nodes.map((node) => node.name).join(", ");
  const nodesValue = nodesDraft ?? savedNodes;
  const easyTierSize = easytier.downloadSize === null ? "" : megabytes(easytier.downloadSize);

  let step: ReactNode = null;
  if (asking && status.password === "none") {
    step = <PasswordFields lead={t("phone.passwordFirst")} submitLabel={t("phone.turnOn")} onSaved={() => void passwordSaved()} />;
  } else if (asking && !easytier.ready) {
    step = easytier.downloading ? (
      <div className="settings-phone-form">
        <div
          className="settings-phone-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={easytier.downloadSize ?? undefined}
          aria-valuenow={easytier.downloading.received}
        >
          <span style={{ width: `${easytier.downloadSize ? Math.min(100, (easytier.downloading.received / easytier.downloadSize) * 100) : 0}%` }} />
        </div>
        <div className="settings-chat-option settings-chat-switch-option">
          <span role="status">
            {t("phone.downloading", { received: megabytes(easytier.downloading.received), size: easyTierSize })}
          </span>
          <ConfigButton size="small" disabled={busy} onClick={() => {
            setEnableAfterDownload(false);
            void send({ action: "cancel-download" });
          }}>{t("i18n.cancel")}</ConfigButton>
        </div>
      </div>
    ) : easytier.downloadSize === null ? (
      <div className="settings-phone-form">
        <p className="settings-general-description">{t("phone.noDownload")}</p>
      </div>
    ) : (
      <div className="settings-phone-form">
        <p className="settings-general-description">{t("phone.download", { version: easytier.version, size: easyTierSize })}</p>
        <div className="settings-phone-actions">
          <ConfigButton variant="primary" size="small" disabled={busy} onClick={() => void downloadAndEnable()}>{t("phone.downloadAndTurnOn")}</ConfigButton>
        </div>
      </div>
    );
  }

  return (
    <div className="settings-general">
      <section className="settings-general-section">
        <div className="settings-chat-options">
          <div className="settings-chat-option settings-chat-switch-option">
            <h3 className="settings-general-heading">{t("phone.switch")}</h3>
            <ConfigSwitch
              checked={checked}
              disabled={!status.available && !status.enabled}
              loading={busy}
              label={t("phone.switch")}
              describedBy="settings-phone-description"
              onChange={toggle}
            />
          </div>
        </div>
        <p id="settings-phone-description" className="settings-general-description">
          {status.available ? t("phone.description") : t("phone.unavailable")}
        </p>
        {step}
        {(asking || status.state === "failed") && easytier.error && !easytier.downloading && (
          <>
            <p role="alert" className="settings-general-error">{t("phone.downloadFailed", { error: easytier.error })}</p>
            {easytier.downloadUrl && (
              <p className="settings-general-description settings-phone-note">
                <Sentence text={t("phone.downloadByHand", { link: LINK_MARKER })}>
                  <ExternalLink href={easytier.downloadUrl}>EasyTier {easytier.version}</ExternalLink>
                </Sentence>
              </p>
            )}
          </>
        )}
        {status.enabled && statusText && (
          <p className="settings-phone-status" role="status">
            <ConfigStatusDot
              active={status.state === "connected" || undefined}
              color={status.state === "failed" || status.state === "offline" ? "var(--danger)" : undefined}
            />
            <span>{statusText}</span>
          </p>
        )}
        {status.enabled && rows.length > 0 && (
          <ConfigDetailGrid>
            {rows.map((row, index) => (
              <ConfigDetailGridRow key={index} label={row.name} tone={row.kind === "phone" ? "plain" : "muted"}>{row.way}</ConfigDetailGridRow>
            ))}
          </ConfigDetailGrid>
        )}
        {error && <p role="alert" className="settings-general-error">{error}</p>}
      </section>

      {status.enabled && status.codeId && (
        <section className="settings-general-section">
          <h3 className="settings-general-heading">{t("phone.connect")}</h3>
          {code && <PhoneWays code={code} t={t} locale={locale} />}
          {codeError && <p role="alert" className="settings-general-error">{codeError}</p>}
          <p className="settings-general-description">{t("phone.secret")}</p>
          <details className="settings-phone-network">
            <summary>{t("phone.network")}</summary>
            <div className="settings-phone-form">
              <p className="settings-general-description">{t("phone.nodes")}</p>
              <input
                className="config-add-source-input"
                type="text"
                aria-label={t("phone.nodes")}
                placeholder={status.defaultNodes.join(", ")}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                value={nodesValue}
                readOnly={busy}
                onChange={(event) => setNodesDraft(event.target.value)}
              />
              <div className="settings-phone-actions">
                <ConfigButton size="small" disabled={busy || nodesValue.trim() === savedNodes} onClick={changeNodes}>{t("phone.changeNodes")}</ConfigButton>
                <ConfigButton size="small" disabled={busy} onClick={newKey}>{t("phone.newKey")}</ConfigButton>
              </div>
            </div>
          </details>
        </section>
      )}

      <section className="settings-general-section">
        <h3 className="settings-general-heading">{t("phone.password")}</h3>
        {status.password === "environment" ? (
          <p className="settings-general-description">{t("phone.passwordEnvironment")}</p>
        ) : (
          <>
            <p className="settings-general-description">
              {status.password === "stored" ? t("phone.passwordStored") : t("phone.passwordNone")}
            </p>
            {/* Asked for by the switch above already. */}
            {asking && status.password === "none" ? null : editingPassword ? (
              <PasswordFields
                submitLabel={t("i18n.save")}
                onSaved={() => void passwordSaved()}
                onCancel={() => setEditingPassword(false)}
              />
            ) : (
              <div className="settings-phone-actions">
                <ConfigButton size="small" onClick={() => { setPasswordError(null); setEditingPassword(true); }}>
                  {status.password === "stored" ? t("phone.changePassword") : t("phone.setPassword")}
                </ConfigButton>
                {status.password === "stored" && (
                  <ConfigButton
                    size="small"
                    disabled={removing || status.enabled}
                    aria-describedby={status.enabled ? "settings-phone-remove-note" : undefined}
                    onClick={() => void removePassword()}
                  >
                    {t("phone.removePassword")}
                  </ConfigButton>
                )}
              </div>
            )}
            {status.password === "stored" && status.enabled && !editingPassword && (
              <p id="settings-phone-remove-note" className="settings-general-description settings-phone-note">{t("phone.removeWhileOn")}</p>
            )}
            {passwordError && <p role="alert" className="settings-general-error">{passwordError}</p>}
          </>
        )}
      </section>
    </div>
  );
}
