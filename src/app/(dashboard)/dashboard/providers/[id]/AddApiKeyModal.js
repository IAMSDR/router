"use client";

import { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button, Badge, Input, Modal, Select } from "@/shared/components";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { parseMiniMax2ApiBulkJson, parseMistralVibeBulkJson, planBulkAdd, nextConnectionName } from "@/shared/utils/bulkAdd";
import AzureDeploymentPoolFields from "@/shared/components/AzureDeploymentPoolFields";
import { parseAzureDeploymentNames } from "open-sse/providers/azureDeployment.js";

const BULK_PLACEHOLDER = `name1|sk-key1\nname2|sk-key2\nsk-key-only-auto-named`;

export default function AddApiKeyModal({ isOpen, provider, providerName, isCompatible, isAnthropic, authType, authHint, website, proxyPools, error, existingNames, onSave, onBulkDone, onClose }) {
  const NONE_PROXY_POOL_VALUE = "__none__";
  const isOllamaLocal = provider === "ollama-local";
  const isCookie = authType === "cookie";
  const isXaiApiKey = provider === "xai" && !isCookie;
  const isMiniMax2Api = provider === "minimaxapi";
  const credentialLabel = isCookie
    ? "Cookie Value"
    : provider === "qoder" || provider === "qoder-cn"
      ? "Personal Access Token (PAT)"
      : isMiniMax2Api
        ? "Chat JWT Token"
        : "API Key";
  const credentialPlaceholder = isCookie
    ? (provider === "grok-web" ? "sso=xxxxx... or just the raw value" : "eyJhbGciOi...")
    : (isXaiApiKey ? "xai-..." : provider === "qoder" || provider === "qoder-cn" ? "pt-..." : provider === "mistralvibe" ? "mstrl_..." : isMiniMax2Api ? "eyJhbGciOi..." : "");

  const isAzure = provider === "azure";
  const isCloudflareAi = provider === "cloudflare-ai";
  const isMistralVibe = provider === "mistralvibe";
  const supportsJsonBulkUpload = isMistralVibe || isMiniMax2Api;
  // Capability, not identity: gating this on `provider === "bedrock"` left bedrock-xai with no
  // way to enter a profile at all, which is the same mistake as hardcoding the API-key exemption.
  const usesAwsCredentialForm =
    AI_PROVIDERS?.[provider]?.credentialForm === "aws";
  // Registry-declared: names the providerSpecificData field that stands in for an API key, so
  // a provider whose credential lives outside the key field can be saved without one.
  const apiKeyOptionalWith = AI_PROVIDERS?.[provider]?.apiKeyOptionalWith || null;
  const providerRegions = AI_PROVIDERS?.[provider]?.regions || null;
  const defaultRegion = AI_PROVIDERS?.[provider]?.defaultRegion || providerRegions?.[0]?.id || "";

  const [formData, setFormData] = useState({
    name: "",
    apiKey: "",
    defaultModel: "",
    priority: 1,
    proxyPoolId: NONE_PROXY_POOL_VALUE,
    ollamaHostUrl: "",
  });
  const [azureData, setAzureData] = useState({
    azureEndpoint: "",
    apiVersion: "2024-10-01-preview",
    deployment: "",
    deploymentMode: "fixed",
    deploymentNames: "",
    organization: "",
  });
  const azurePool = parseAzureDeploymentNames(azureData.deploymentNames);
  const [cloudflareData, setCloudflareData] = useState({ accountId: "" });
  const [mistralVibeSessionCookie, setMistralVibeSessionCookie] = useState("");
  const [bedrockData, setBedrockData] = useState({
    profile: "",
    region: "",
    accessKeyId: "",
    sessionToken: "",
  });
  const [region, setRegion] = useState(defaultRegion);
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const [cliDetecting, setCliDetecting] = useState(false);
  const [cliDetectError, setCliDetectError] = useState(null);

  // Prefill the connection name as "<provider> <n>" using the indexes already
  // taken. existingNames arrives as a new array every render, so depend on a
  // stable key to avoid resetting what the user is typing.
  const existingNamesKey = (existingNames || []).join("\n");
  useEffect(() => {
    if (!isOpen) return;
    const names = existingNamesKey ? existingNamesKey.split("\n") : [];
    // Reset to the suggested name whenever the dialog opens.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFormData((prev) => ({ ...prev, name: nextConnectionName(providerName || provider, names) }));
  }, [isOpen, providerName, provider, existingNamesKey]);

  const handleCommandCodeAutoImport = async () => {
    setCliDetecting(true);
    setCliDetectError(null);
    try {
      const res = await fetch("/api/oauth/commandcode/auto-import");
      const data = await res.json();
      if (data.found && data.apiKey) {
        setFormData((prev) => ({
          ...prev,
          name: prev.name || data.userName || data.keyName || "CommandCode CLI",
          apiKey: data.apiKey,
        }));
      } else {
        setCliDetectError(data.error || "Could not find Command Code credentials");
      }
    } catch {
      setCliDetectError("Failed to auto-import from Command Code CLI");
    } finally {
      setCliDetecting(false);
    }
  };
  const bulkPlaceholder = isCloudflareAi
    ? `name1|sk-key1|acc123456\nname2|sk-key2|def789012\nsk-key-only-auto-named`
    : provider === "qoder" || provider === "qoder-cn"
      ? `name1|pt-xxxxx\nname2|pt-yyyyy\npt-only-auto-named`
      : isMistralVibe
        ? `mstrl_xxxxx:ory_session_...=...\nmstrl_yyyyy:ory_session_...=...\nmstrl_only_without_session`
        : isMiniMax2Api
          ? `eyJhbGciOiJIUzI1NiIs...\neyJhbGciOiJIUzI1NiIs...\neyJhbGciOiJIUzI1NiIs...`
          : BULK_PLACEHOLDER;

  const [mode, setMode] = useState("single"); // "single" | "bulk"
  const [bulkText, setBulkText] = useState("");
  const [bulkJsonFile, setBulkJsonFile] = useState(null); // { fileName, entries, skipped, withSession }
  const [bulkJsonError, setBulkJsonError] = useState("");
  const [bulkValidate, setBulkValidate] = useState(true);
  const [bulkProgress, setBulkProgress] = useState(null); // { done, total }
  const [bulkResult, setBulkResult] = useState(null); // { success, failed }
  const bulkFileInputRef = useRef(null);
  const bulkCancelRef = useRef(false);
  const bulkAbortRef = useRef(null);

  const buildProviderSpecificData = () => {
    if (isOllamaLocal && formData.ollamaHostUrl.trim()) {
      return { baseUrl: formData.ollamaHostUrl.trim() };
    }
    if (isAzure) {
      return {
        azureEndpoint: azureData.azureEndpoint,
        apiVersion: azureData.apiVersion,
        deployment: azureData.deployment,
        deploymentMode: azureData.deploymentMode,
        ...(azureData.deploymentMode === "pool" ? { enabledModels: azurePool } : {}),
        organization: azureData.organization,
      };
    }
    if (isCloudflareAi) {
      return { accountId: cloudflareData.accountId };
    }
    if (isMistralVibe && mistralVibeSessionCookie.trim()) {
      return { sessionCookie: mistralVibeSessionCookie.trim() };
    }
    if (usesAwsCredentialForm) {
      // Only send what the user filled in: an empty `profile` would otherwise select profile
      // mode and shadow static keys, since detectCredentialMode prefers a profile.
      const data = {};
      if (bedrockData.profile.trim()) data.profile = bedrockData.profile.trim();
      if (bedrockData.region.trim()) data.region = bedrockData.region.trim();
      if (bedrockData.accessKeyId.trim()) data.accessKeyId = bedrockData.accessKeyId.trim();
      if (bedrockData.sessionToken.trim()) data.sessionToken = bedrockData.sessionToken.trim();
      return Object.keys(data).length ? data : undefined;
    }
    if (providerRegions && region) {
      return { region };
    }
    return undefined;
  };

  // One place decides whether the credential requirement is met. The button's disabled state and
  // handleSubmit's early return both read it; encoding the rule twice is what let Save look
  // clickable while silently doing nothing for profile-only Bedrock connections.
  const apiKeySatisfied = () => {
    const psd = buildProviderSpecificData();
    if (apiKeyOptionalWith && psd?.[apiKeyOptionalWith]) return true;
    // AWS static keys are a pair: a secret alone saves a connection that can never sign.
    if (usesAwsCredentialForm) return !!formData.apiKey && !!psd?.accessKeyId;
    return !!formData.apiKey;
  };

  const handleValidate = async () => {
    setValidating(true);
    try {
      const res = await fetch("/api/providers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, apiKey: formData.apiKey, providerSpecificData: buildProviderSpecificData() }),
      });
      const data = await res.json();
      setValidationResult(data.valid ? "success" : "failed");
    } catch {
      setValidationResult("failed");
    } finally {
      setValidating(false);
    }
  };

  const handleSubmit = async () => {
    if (!provider) return;
    if (!isOllamaLocal && !apiKeySatisfied()) return;
    if (!isOllamaLocal) {
      // Non-ollama providers require a name
      if (!formData.name) return;
    }
    if (isCompatible && !formData.defaultModel.trim()) return;

    setSaving(true);
    try {
      let isValid = false;
      try {
        setValidating(true);
        setValidationResult(null);
        const res = await fetch("/api/providers/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider, apiKey: formData.apiKey, providerSpecificData: buildProviderSpecificData() }),
        });
        const data = await res.json();
        isValid = !!data.valid;
        setValidationResult(isValid ? "success" : "failed");
      } catch {
        setValidationResult("failed");
      } finally {
        setValidating(false);
      }

      await onSave({
        name: formData.name || (isOllamaLocal ? "Ollama Local" : ""),
        apiKey: formData.apiKey,
        defaultModel: isCompatible ? formData.defaultModel.trim() : undefined,
        priority: formData.priority,
        proxyPoolId: formData.proxyPoolId === NONE_PROXY_POOL_VALUE ? null : formData.proxyPoolId,
        testStatus: isValid ? "active" : "unknown",
        providerSpecificData: buildProviderSpecificData()
      });
    } finally {
      setSaving(false);
    }
  };

  const handleBulkJsonUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBulkJsonError("");
    setBulkResult(null);
    try {
      const text = await file.text();
      const { entries, skipped } = isMiniMax2Api
        ? parseMiniMax2ApiBulkJson(text, existingNames)
        : parseMistralVibeBulkJson(text, existingNames);
      if (entries.length === 0) {
        setBulkJsonFile(null);
        setBulkJsonError(
          isMiniMax2Api
            ? "No valid accounts found in JSON (expected jwt_pool.json fields: token, optional email/uuid/device)."
            : "No valid accounts found in JSON (expected fields: apikey, optional email & session)."
        );
        return;
      }
      const withSession = entries.filter((item) => item.providerSpecificData?.sessionCookie).length;
      setBulkJsonFile({
        fileName: file.name,
        entries,
        skipped,
        withSession,
      });
      // Default validation OFF for large batches so uploading hundreds of accounts is fast
      if (entries.length > 20) setBulkValidate(false);
    } catch (err) {
      setBulkJsonFile(null);
      setBulkJsonError(err?.message || "Failed to parse JSON file");
    }
  };

  const handleBulkSubmit = async () => {
    const plan =
      supportsJsonBulkUpload && bulkJsonFile?.entries?.length
        ? bulkJsonFile.entries
        : planBulkAdd(bulkText.split("\n"), existingNames, { isCloudflareAi, isMistralVibe });
    if (!plan.length) return;

    bulkCancelRef.current = false;
    const abortCtrl = new AbortController();
    bulkAbortRef.current = abortCtrl;
    setSaving(true);
    setBulkResult(null);
    setBulkProgress({ done: 0, total: plan.length });

    let success = 0;
    let failed = 0;
    let skipped = 0;
    let done = 0;
    const shouldValidate = supportsJsonBulkUpload ? bulkValidate : true;

    try {
      if (!shouldValidate && plan.length > 5) {
        // Fast transactional bulk endpoint: inserts chunks of 500 in one SQLite tx each.
        const CHUNK_SIZE = 500;
        for (let offset = 0; offset < plan.length; offset += CHUNK_SIZE) {
          if (bulkCancelRef.current) break;
          const chunk = plan.slice(offset, offset + CHUNK_SIZE);
          try {
            const res = await fetch("/api/providers/bulk", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: abortCtrl.signal,
              body: JSON.stringify({
                provider,
                items: chunk.map((entry) => ({
                  name: entry.name,
                  apiKey: entry.apiKey,
                  testStatus: "unknown",
                  ...(entry.providerSpecificData ? { providerSpecificData: entry.providerSpecificData } : {}),
                })),
              }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
              success += Number(data.created || 0);
              skipped += Number(data.skipped || 0);
            } else {
              failed += chunk.length;
            }
          } catch (err) {
            if (err?.name === "AbortError") break;
            failed += chunk.length;
          }
          done = Math.min(plan.length, offset + chunk.length);
          setBulkProgress({ done, total: plan.length });
        }
      } else {
        const concurrency = supportsJsonBulkUpload ? 5 : 1;
        let cursor = 0;

        const worker = async () => {
          while (!bulkCancelRef.current) {
            const idx = cursor++;
            if (idx >= plan.length) break;
            const entry = plan[idx];
            try {
              let isValid = !shouldValidate;
              if (shouldValidate) {
                try {
                  const vres = await fetch("/api/providers/validate", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    signal: abortCtrl.signal,
                    body: JSON.stringify({ provider, apiKey: entry.apiKey }),
                  });
                  const vdata = await vres.json().catch(() => ({}));
                  isValid = !!vdata.valid;
                } catch {
                  isValid = false;
                }
              }
              if (bulkCancelRef.current) break;
              const res = await fetch("/api/providers", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: abortCtrl.signal,
                body: JSON.stringify({
                  provider,
                  apiKey: entry.apiKey,
                  name: entry.name,
                  priority: 1,
                  testStatus: isValid ? "active" : "unknown",
                  ...(entry.providerSpecificData ? { providerSpecificData: entry.providerSpecificData } : {}),
                }),
              });
              if (res.ok) success++;
              else failed++;
            } catch (err) {
              if (err?.name !== "AbortError") failed++;
            } finally {
              done += 1;
              setBulkProgress({ done, total: plan.length });
            }
          }
        };

        await Promise.all(Array.from({ length: Math.min(concurrency, plan.length) }, () => worker()));
      }
    } finally {
      bulkAbortRef.current = null;
      setSaving(false);
      setBulkProgress(null);
      setBulkResult({ success, failed, skipped, stopped: bulkCancelRef.current });
      if (success > 0 && onBulkDone) onBulkDone();
    }
  };

  if (!provider) return null;

  return (
    <Modal isOpen={isOpen} title={`Add ${providerName || provider} ${credentialLabel}`} onClose={onClose}>
      <div className="flex flex-col gap-4">
        {/* Mode switcher. Hidden for AWS credentials: bulk lines carry only a key, so a
            Bedrock entry would be saved with no access key id or profile and never work. */}
        {!usesAwsCredentialForm && (
          <div className="flex gap-2">
            <Button size="sm" variant={mode === "single" ? "primary" : "ghost"} onClick={() => { setMode("single"); setBulkResult(null); }}>Single</Button>
            <Button size="sm" variant={mode === "bulk" ? "primary" : "ghost"} onClick={() => { setMode("bulk"); setBulkResult(null); }}>Bulk Add</Button>
          </div>
        )}

        {mode === "bulk" && (
          <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs text-text-muted">
                {isCloudflareAi
                  ? <>One key per line. Format: <code>name|apiKey|accountId</code> or just <code>apiKey</code> (auto-named by index).</>
                  : provider === "qoder" || provider === "qoder-cn"
                    ? <>One PAT per line. Format: <code>name|pt-...</code> or just <code>pt-...</code> (auto-named by index).</>
                    : isMistralVibe
                      ? <>One account per line. Format: <code>apiKey:session</code>, <code>email|apiKey:session</code>, or <code>apiKey</code> — or upload <code>account.json</code>.</>
                      : isMiniMax2Api
                        ? <>One <code>JWT</code> per line (auto-named) — or upload <code>jwt_pool.json</code>.</>
                        : <>One key per line. Format: <code>name|apiKey</code> or just <code>apiKey</code> (auto-named by index).</>
                }
              </p>
              {supportsJsonBulkUpload && (
                <>
                  <input
                    ref={bulkFileInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleBulkJsonUpload}
                    className="hidden"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="upload_file"
                    disabled={saving}
                    onClick={() => bulkFileInputRef.current?.click()}
                    className="shrink-0"
                  >
                    Upload JSON
                  </Button>
                </>
              )}
            </div>

            {supportsJsonBulkUpload && bulkJsonError && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                {bulkJsonError}
              </div>
            )}

            {supportsJsonBulkUpload && bulkJsonFile && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-brand-500/30 bg-brand-500/10 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <div className="font-medium text-text-main truncate">{bulkJsonFile.fileName}</div>
                  <div className="text-text-muted">
                    {bulkJsonFile.entries.length} account(s) ready
                    {isMistralVibe ? ` (${bulkJsonFile.withSession} with session cookie` : " ("}
                    {isMistralVibe && bulkJsonFile.skipped > 0
                      ? `, ${bulkJsonFile.skipped} skipped)`
                      : isMistralVibe
                        ? ")"
                        : `${bulkJsonFile.skipped > 0 ? `${bulkJsonFile.skipped} skipped` : "from JSON"})`}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setBulkJsonFile(null)}
                  className="text-xs text-text-muted hover:text-text-main shrink-0 cursor-pointer"
                >
                  Clear
                </button>
              </div>
            )}

            {!(supportsJsonBulkUpload && bulkJsonFile) && (
              <textarea
                className="w-full rounded border border-accent/30 bg-sidebar p-2 text-sm font-mono resize-y min-h-[140px] focus:outline-none focus:ring-1 focus:ring-primary"
                placeholder={bulkPlaceholder}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
              />
            )}

            {supportsJsonBulkUpload && (
              <label className="flex items-center gap-2 text-xs text-text-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkValidate}
                  disabled={saving}
                  onChange={(e) => setBulkValidate(e.target.checked)}
                />
                Validate each credential online before saving (uncheck for fast large JSON imports)
              </label>
            )}

            {bulkProgress && (
              <div className="text-xs text-text-muted font-mono">
                Importing {bulkProgress.done} / {bulkProgress.total}...
              </div>
            )}

            {bulkResult && (
              <div className={`text-sm font-medium ${bulkResult.failed > 0 ? "text-yellow-400" : "text-green-400"}`}>
                ✓ {bulkResult.success} added
                {bulkResult.skipped > 0 ? `, ${bulkResult.skipped} skipped` : ""}
                {bulkResult.failed > 0 ? `, ✗ ${bulkResult.failed} failed` : ""}
                {bulkResult.stopped ? " (stopped)" : ""}
              </div>
            )}

            <div className="flex gap-2">
              {saving && supportsJsonBulkUpload ? (
                <Button
                  onClick={() => {
                    bulkCancelRef.current = true;
                    bulkAbortRef.current?.abort?.();
                  }}
                  variant="secondary"
                  fullWidth
                >
                  Stop ({bulkProgress ? `${bulkProgress.done}/${bulkProgress.total}` : "..."})
                </Button>
              ) : (
                <Button
                  onClick={handleBulkSubmit}
                  fullWidth
                  disabled={saving || (!(supportsJsonBulkUpload && bulkJsonFile?.entries?.length) && !bulkText.trim())}
                >
                  {saving
                    ? "Adding..."
                    : supportsJsonBulkUpload && bulkJsonFile?.entries?.length
                      ? `Import ${bulkJsonFile.entries.length} Accounts`
                      : isMiniMax2Api
                        ? "Add All JWTs"
                        : "Add All Keys"}
                </Button>
              )}
              <Button onClick={onClose} variant="ghost" fullWidth disabled={saving}>Cancel</Button>
            </div>
          </div>
        )}

        {mode === "single" && (<>
        <Input
          label="Name"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder={isOllamaLocal ? "Ollama Local" : "Production Key"}
        />
        {isOllamaLocal && (
          <div className="flex gap-2">
            <Input
              label="Ollama Host URL"
              value={formData.ollamaHostUrl}
              onChange={(e) => setFormData({ ...formData, ollamaHostUrl: e.target.value })}
              placeholder="http://localhost:11434"
              className="flex-1"
            />
            <div className="pt-7">
              <Button onClick={handleValidate} disabled={validating || saving} variant="secondary">
                {validating ? "Checking..." : "Check"}
              </Button>
            </div>
          </div>
        )}
        {provider === "commandcode" && (
          <div className="flex items-center justify-between p-3 rounded bg-accent/10 border border-accent/20">
            <div>
              <div className="text-xs font-medium text-text-main">Command Code CLI detected?</div>
              <div className="text-xs text-text-muted">Import API key directly from ~/.commandcode/auth.json</div>
              {cliDetectError && <div className="text-xs text-red-700 dark:text-red-400 mt-1">{cliDetectError}</div>}
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={handleCommandCodeAutoImport}
              disabled={cliDetecting || saving}
            >
              {cliDetecting ? "Importing..." : "Import from CLI"}
            </Button>
          </div>
        )}
        {!isOllamaLocal && (
          <div className="flex gap-2">
            <Input
              label={credentialLabel}
              type={isCookie ? "text" : "password"}
              value={formData.apiKey}
              onChange={(e) => setFormData({ ...formData, apiKey: e.target.value })}
              placeholder={credentialPlaceholder}
              className="flex-1"
            />
            <div className="pt-7">
              <Button onClick={handleValidate} disabled={!apiKeySatisfied() || validating || saving} variant="secondary">
                {validating ? "Checking..." : "Check"}
              </Button>
            </div>
          </div>
        )}
        {isXaiApiKey && (
          <p className="text-xs text-text-muted">
            Use a direct xAI API key from console.x.ai. This is separate from Grok Build OAuth.
          </p>
        )}
        {isCookie && authHint && (
          <p className="text-xs text-text-muted">
            {authHint}
            {website && (
              <>
                {" "}
                <a href={website} target="_blank" rel="noopener noreferrer" className="text-primary underline">
                  Open {website.replace(/^https?:\/\//, "")}
                </a>
              </>
            )}
          </p>
        )}
        {providerRegions && (
          <Select
            label="Region"
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            options={providerRegions.map((r) => ({ value: r.id, label: r.label }))}
          />
        )}
        {isCompatible && (
          <Input
            label="Default Model"
            value={formData.defaultModel}
            onChange={(e) => setFormData({ ...formData, defaultModel: e.target.value })}
            placeholder={isAnthropic ? "claude-3-5-sonnet-latest" : "gpt-4o-mini"}
          />
        )}
        {isOllamaLocal && (
          <p className="text-xs text-text-muted">
            Leave blank to use <code>http://localhost:11434</code>. For remote Ollama, enter the full host URL (e.g. <code>http://192.168.1.10:11434</code>).
          </p>
        )}
        {validationResult && (
          <Badge variant={validationResult === "success" ? "success" : "error"}>
            {validationResult === "success" ? "Valid" : "Invalid"}
          </Badge>
        )}
        {error && (
          <p className="text-xs text-red-500 break-words">{error}</p>
        )}
        {isCompatible && (
          <p className="text-xs text-text-muted">
            Enter the model ID exactly as your compatible endpoint expects it. This model will be saved as the connection default.
          </p>
        )}
        {isCloudflareAi && (
          <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
            <h3 className="font-semibold mb-3 text-sm">Cloudflare Workers AI</h3>
            <Input
              label="Account ID"
              value={cloudflareData.accountId}
              onChange={(e) => setCloudflareData({ ...cloudflareData, accountId: e.target.value })}
              placeholder="abc123def456..."
            />
            <p className="text-xs text-text-muted mt-2">
              Find your Account ID in the right sidebar of <a href="https://dash.cloudflare.com" target="_blank" rel="noopener noreferrer" className="text-primary underline">dash.cloudflare.com</a>
            </p>
          </div>
        )}
        {isMistralVibe && (
          <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
            <h3 className="font-semibold mb-2 text-sm">Live Quota Sync (Optional)</h3>
            <Input
              label="Mistral Session Cookie (optional)"
              type="password"
              value={mistralVibeSessionCookie}
              onChange={(e) => setMistralVibeSessionCookie(e.target.value)}
              placeholder="ory_session...=..."
            />
            <p className="text-xs text-text-muted mt-2">
              Chat uses only the Vibe API key. Add the Kratos <code>Cookie</code> header if you want live <code>vibe_budget</code> sync from <code>admin.mistral.ai</code>.
            </p>
          </div>
        )}
        {usesAwsCredentialForm && (
          <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
            <h3 className="font-semibold mb-3 text-sm">AWS Bedrock Credentials</h3>
            <div className="flex flex-col gap-3">
              <Input
                label="AWS Profile (SSO — recommended)"
                value={bedrockData.profile}
                onChange={(e) => setBedrockData({ ...bedrockData, profile: e.target.value })}
                placeholder="my-sso-profile"
              />
              <Input
                label="Region"
                value={bedrockData.region}
                onChange={(e) => setBedrockData({ ...bedrockData, region: e.target.value })}
                placeholder="us-east-1"
              />
            </div>
            <p className="text-xs text-text-muted mt-2">
              Set a profile from <code>~/.aws/config</code> and leave the API key empty, then run
              {" "}<code>aws sso login --profile {bedrockData.profile || "my-sso-profile"}</code>.
              Credentials refresh automatically.
            </p>
            <div className="flex flex-col gap-3 mt-4">
              <Input
                label="Access Key ID (only for static keys)"
                value={bedrockData.accessKeyId}
                onChange={(e) => setBedrockData({ ...bedrockData, accessKeyId: e.target.value })}
                placeholder="AKIA..."
              />
              <Input
                label="Session Token (only for temporary ASIA… keys)"
                type="password"
                value={bedrockData.sessionToken}
                onChange={(e) => setBedrockData({ ...bedrockData, sessionToken: e.target.value })}
                placeholder="FwoGZXIvYXdz..."
              />
            </div>
            <p className="text-xs text-text-muted mt-2">
              For static keys instead: put the AWS <strong>secret</strong> access key in the API Key
              field above and the access key id here. A profile, if set, takes precedence.
            </p>
          </div>
        )}
        {isAzure && (
          <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
            <h3 className="font-semibold mb-3 text-sm">Azure OpenAI Configuration</h3>
            <div className="flex flex-col gap-3">
              <Input
                label="Azure Endpoint"
                value={azureData.azureEndpoint}
                onChange={(e) => setAzureData({ ...azureData, azureEndpoint: e.target.value })}
                placeholder="https://your-resource.openai.azure.com"
              />
              <Input
                label="Deployment Name"
                value={azureData.deployment}
                onChange={(e) => setAzureData({ ...azureData, deployment: e.target.value })}
                placeholder="gpt-4"
              />
              <Input
                label="API Version"
                value={azureData.apiVersion}
                onChange={(e) => setAzureData({ ...azureData, apiVersion: e.target.value })}
                placeholder="2024-10-01-preview"
              />
              <AzureDeploymentPoolFields data={azureData} onChange={setAzureData} />
              <Input
                label="Organization"
                value={azureData.organization}
                onChange={(e) => setAzureData({ ...azureData, organization: e.target.value })}
                placeholder="Organization ID"
              />
            </div>
          </div>
        )}

        <Input
          label="Priority"
          type="number"
          value={formData.priority}
          onChange={(e) => setFormData({ ...formData, priority: Number.parseInt(e.target.value) || 1 })}
        />

        <Select
          label="Proxy Pool"
          value={formData.proxyPoolId}
          onChange={(e) => setFormData({ ...formData, proxyPoolId: e.target.value })}
          options={[
            { value: NONE_PROXY_POOL_VALUE, label: "None" },
            ...(proxyPools || []).map((pool) => ({ value: pool.id, label: pool.name })),
          ]}
          placeholder="None"
        />

        {(proxyPools || []).length === 0 && (
          <p className="text-xs text-text-muted">
            No active proxy pools available. Create one in Proxy Pools page first.
          </p>
        )}

        <p className="text-xs text-text-muted">
          Legacy manual proxy fields are still accepted by API for backward compatibility.
        </p>

        <div className="flex gap-2">
          <Button onClick={handleSubmit} fullWidth disabled={saving || (!isOllamaLocal && (!formData.name || !apiKeySatisfied())) || (isCompatible && !formData.defaultModel.trim()) || (isAzure && (!azureData.azureEndpoint || !azureData.deployment || !azureData.organization || (azureData.deploymentMode === "pool" && !azurePool.length))) || (isCloudflareAi && !cloudflareData.accountId)}>
            {saving ? "Saving..." : "Save"}
          </Button>
          <Button onClick={onClose} variant="ghost" fullWidth>
            Cancel
          </Button>
        </div>
        </>)}
      </div>
    </Modal>
  );
}

AddApiKeyModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  provider: PropTypes.string,
  providerName: PropTypes.string,
  isCompatible: PropTypes.bool,
  isAnthropic: PropTypes.bool,
  authType: PropTypes.string,
  authHint: PropTypes.string,
  website: PropTypes.string,
  proxyPools: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
  })),
  error: PropTypes.string,
  existingNames: PropTypes.arrayOf(PropTypes.string),
  onSave: PropTypes.func.isRequired,
  onBulkDone: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};
