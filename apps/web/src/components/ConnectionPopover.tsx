import { useEffect, useRef, useState } from "react";
import {
  Check,
  ExternalLink,
  KeyRound,
  RefreshCw,
  Server,
  X,
} from "lucide-react";
import type {
  ApiConfig,
  HealthCheckStatus,
  HealthReadyResponse,
} from "../types";

interface ConnectionPopoverProps {
  config: ApiConfig;
  health: HealthReadyResponse | null;
  healthError: string | null;
  checkingHealth: boolean;
  onSave: (next: ApiConfig) => void;
  onRecheck: () => void;
}

function renderProbeBadge(probe?: HealthCheckStatus) {
  if (!probe) {
    return <span className="probe-status probe-muted">Unknown</span>;
  }
  if (probe.configured === false) {
    return <span className="probe-status probe-muted">Not configured</span>;
  }
  const latency =
    probe.latencyMs !== undefined ? ` (${Math.round(probe.latencyMs)}ms)` : "";
  return probe.ok ? (
    <span className="probe-status probe-ok">Ready{latency}</span>
  ) : (
    <span className="probe-status probe-err" title={probe.detail}>
      Down{latency}
    </span>
  );
}

export function ConnectionPopover({
  config,
  health,
  healthError,
  checkingHealth,
  onSave,
  onRecheck,
}: ConnectionPopoverProps) {
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [serverUrl, setServerUrl] = useState(config.serverUrl);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setApiKey(config.apiKey);
    setServerUrl(config.serverUrl);
  }, [config]);

  useEffect(() => {
    if (!open) return undefined;
    const onOutside = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onOutside);
    return () => window.removeEventListener("mousedown", onOutside);
  }, [open]);

  const isHealthy = Boolean(health && health.status === "ok" && !healthError);
  const isDegraded = Boolean(
    health && health.status === "degraded" && !healthError,
  );
  const baseOrigin = config.serverUrl.trim().replace(/\/+$/, "");
  const docsUrl = `${baseOrigin}/docs`;
  const openApiUrl = `${baseOrigin}/openapi.json`;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    onSave({ apiKey: apiKey.trim(), serverUrl: serverUrl.trim() });
    setOpen(false);
  };

  return (
    <div className="popover-wrap" ref={wrapRef}>
      <button
        type="button"
        className="topbar-chip"
        onClick={() => setOpen((prev) => !prev)}
        title="Configure API key and inspect live readiness probes"
      >
        <span
          className={
            isHealthy
              ? "status-dot status-dot-ok"
              : isDegraded
                ? "status-dot status-dot-warn"
                : healthError
                  ? "status-dot status-dot-err"
                  : "status-dot status-dot-warn"
          }
        />
        <KeyRound size={13} />
        <span>
          {config.apiKey
            ? `${config.apiKey.slice(0, 12)}...`
            : "Local Dev Auth"}
        </span>
      </button>

      {open && (
        <div className="popover-panel popover-wide">
          <div className="popover-head">
            <div className="popover-title-row">
              <Server size={14} />
              <span>API Connection & Readiness</span>
            </div>
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={() => setOpen(false)}
              aria-label="Close connection settings"
            >
              <X size={14} />
            </button>
          </div>

          <div className="health-summary">
            <div className="health-summary-text">
              <span className="health-label">
                Server ({health?.runtime ?? "bun"} · role:{" "}
                {health?.role ?? "all"} · {health?.storageMode ?? "sqlite"})
              </span>
              <span
                className={
                  isHealthy
                    ? "health-ok"
                    : isDegraded
                      ? "health-warn"
                      : "health-err"
                }
              >
                {isHealthy
                  ? "Ready"
                  : isDegraded
                    ? "Degraded"
                    : (healthError ?? "Checking...")}
              </span>
            </div>
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={onRecheck}
              disabled={checkingHealth}
              title="Re-check readiness probes"
            >
              <RefreshCw size={13} className={checkingHealth ? "spin" : ""} />
            </button>
          </div>

          {health?.checks && (
            <div className="probe-list">
              <div className="probe-row">
                <span className="probe-name">Database</span>
                {renderProbeBadge(health.checks.database)}
              </div>
              <div className="probe-row">
                <span className="probe-name">Redis</span>
                {renderProbeBadge(health.checks.redis)}
              </div>
              <div className="probe-row">
                <span className="probe-name">Python Docreader</span>
                {renderProbeBadge(health.checks.docreader)}
              </div>
            </div>
          )}

          <div className="popover-links-row">
            <a
              href={docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="popover-doc-link"
            >
              <ExternalLink size={12} />
              OpenAPI Explorer (/docs)
            </a>
            <a
              href={openApiUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="popover-doc-link muted"
            >
              openapi.json
            </a>
          </div>

          <form onSubmit={handleSubmit} className="popover-form">
            <label className="field-label">
              API Key
              <input
                type="password"
                className="input"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="okf_dev_local_key"
              />
            </label>
            <label className="field-label">
              Server URL Override (blank = same-origin / Vite proxy)
              <input
                type="text"
                className="input"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="http://localhost:3100"
              />
            </label>
            <div className="popover-footer">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setApiKey("okf_dev_local_key");
                  setServerUrl("");
                }}
              >
                Reset defaults
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                <Check size={14} />
                Apply
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
