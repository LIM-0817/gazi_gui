import type { ProviderSettings } from '../types';
import type {
  APIKeyProviderId,
  CredentialLoadResult,
  CredentialSaveResult,
  EndpointCredential,
  EndpointStatus,
  StoredCredentialBundle,
} from '../vite-env';

export const SETTINGS_STORAGE_KEY = 'branch_gui_provider_settings_v1';
export const CREDENTIAL_SCHEMA_VERSION = 2;

export const OFFICIAL_ENDPOINTS: Record<APIKeyProviderId, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
};

export function endpointUrl(raw: string): URL {
  const trimmed = String(raw ?? '').trim();
  const candidate = trimmed || OFFICIAL_ENDPOINTS.openai;
  if (/[\r\n\0?#]/.test(candidate)) {
    throw new Error(
      'Use HTTPS or HTTP on localhost or 127.0.0.1, without credentials or query parameters.'
    );
  }
  const url = new URL(candidate);
  const loopback = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
  ) {
    throw new Error(
      'Use HTTPS or HTTP on localhost or 127.0.0.1, without credentials or query parameters.'
    );
  }
  return url;
}

export function normalizeEndpointBaseUrl(
  raw: string,
  fallback = OFFICIAL_ENDPOINTS.openai
): string {
  const url = endpointUrl(String(raw ?? '').trim() || fallback);
  const cleanPath = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${cleanPath}`;
}

export function classifyEndpointBaseUrl(raw: string):
  | { ok: true; baseUrl: string; official: boolean; local: boolean }
  | { ok: false; status: 'invalid' | 'blocked'; reason: string } {
  const trimmed = String(raw ?? '').trim() || OFFICIAL_ENDPOINTS.openai;
  if (/[\r\n\0]/.test(trimmed)) {
    return { ok: false, status: 'invalid', reason: 'Malformed endpoint URL.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, status: 'invalid', reason: 'Enter a valid full URL.' };
  }
  const loopback = ['localhost', '127.0.0.1'].includes(parsed.hostname);
  if (
    parsed.username ||
    parsed.password ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    parsed.search ||
    parsed.hash
  ) {
    return {
      ok: false,
      status: 'blocked',
      reason: 'Endpoint URLs cannot include embedded credentials, query parameters, or fragments.',
    };
  }
  if (parsed.protocol !== 'https:' && !(loopback && parsed.protocol === 'http:')) {
    return {
      ok: false,
      status: 'blocked',
      reason: 'External endpoints must use HTTPS. HTTP is only permitted on localhost or 127.0.0.1.',
    };
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const baseUrl = `${parsed.origin}${cleanPath}`;
  return {
    ok: true,
    baseUrl,
    official: baseUrl === OFFICIAL_ENDPOINTS.openai,
    local: loopback,
  };
}

export interface PendingLegacyCredentialNotice {
  hasCustomOpenAIKey: boolean;
  customOpenAIBaseUrl: string;
  hasUnmigratedOfficialKeys: boolean;
}

interface RuntimeCredentialState {
  approvedCredentials: Map<APIKeyProviderId, EndpointCredential>;
  approvedKeylessEndpoints: Set<string>;
  pendingLegacyRaw: {
    openaiBaseUrl: string;
    openaiApiKey: string;
    anthropicApiKey: string;
    geminiApiKey: string;
    customOpenAIRequiresConfirmation: boolean;
  } | null;
  storageStatus: CredentialSaveResult['status'];
  corruptedStorePreserved: boolean;
  saveSequence: number;
  saveQueue: Promise<unknown>;
}

const runtime: RuntimeCredentialState = {
  approvedCredentials: new Map(),
  approvedKeylessEndpoints: new Set(),
  pendingLegacyRaw: null,
  storageStatus: 'saved',
  corruptedStorePreserved: false,
  saveSequence: 0,
  saveQueue: Promise.resolve(),
};

export function resetCredentialRuntimeForTests(opts?: {
  approvedCredentials?: EndpointCredential[];
  approvedKeylessEndpoints?: string[];
  storageStatus?: CredentialSaveResult['status'];
}) {
  runtime.approvedCredentials.clear();
  runtime.approvedKeylessEndpoints.clear();
  runtime.pendingLegacyRaw = null;
  runtime.storageStatus = opts?.storageStatus ?? 'saved';
  runtime.corruptedStorePreserved = false;
  runtime.saveSequence = 0;
  runtime.saveQueue = Promise.resolve();

  for (const item of opts?.approvedCredentials ?? []) {
    if (item.apiKey && item.approvedAt > 0) {
      runtime.approvedCredentials.set(item.provider, {
        ...item,
        baseUrl: normalizeEndpointBaseUrl(item.baseUrl),
      });
    }
  }
  for (const ep of opts?.approvedKeylessEndpoints ?? []) {
    const check = classifyEndpointBaseUrl(ep);
    if (check.ok && check.local) {
      runtime.approvedKeylessEndpoints.add(check.baseUrl);
    }
  }
}

export function getCredentialStorageStatus(): CredentialSaveResult['status'] {
  return runtime.storageStatus;
}

export function isCorruptedCredentialStorePreserved(): boolean {
  return runtime.corruptedStorePreserved;
}

export function getPendingLegacyCredentialNotice(): PendingLegacyCredentialNotice | null {
  const pending = runtime.pendingLegacyRaw;
  if (!pending) return null;
  return {
    hasCustomOpenAIKey: Boolean(pending.openaiApiKey && pending.customOpenAIRequiresConfirmation),
    customOpenAIBaseUrl: pending.openaiBaseUrl,
    hasUnmigratedOfficialKeys: Boolean(
      (!pending.customOpenAIRequiresConfirmation && pending.openaiApiKey) ||
        pending.anthropicApiKey ||
        pending.geminiApiKey
    ),
  };
}

export function getApprovedKeylessLocalEndpoints(): string[] {
  return Array.from(runtime.approvedKeylessEndpoints);
}

export function registerApprovedKeylessLocalEndpoints(urls: string[] | undefined) {
  runtime.approvedKeylessEndpoints.clear();
  for (const raw of urls ?? []) {
    const check = classifyEndpointBaseUrl(raw);
    if (check.ok && check.local) {
      runtime.approvedKeylessEndpoints.add(check.baseUrl);
    }
  }
}

function readRawLocalStorageObject(): Record<string, unknown> {
  try {
    const raw = globalThis.window?.localStorage?.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function scrubPlaintextKeysFromLocalStorage(
  keepFields: Array<'openaiApiKey' | 'anthropicApiKey' | 'geminiApiKey'> = []
): boolean {
  try {
    const storage = globalThis.window?.localStorage;
    if (!storage) return true;
    const raw = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return true;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return true;

    const keep = new Set(keepFields);
    for (const field of ['openaiApiKey', 'anthropicApiKey', 'geminiApiKey'] as const) {
      if (!keep.has(field)) {
        delete (parsed as Record<string, unknown>)[field];
      }
    }
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(parsed));

    // SEC-01 #8: Read back and verify plaintext key fields were actually removed
    const verifyRaw = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!verifyRaw) return true;
    const verified = JSON.parse(verifyRaw) as Record<string, unknown>;
    for (const field of ['openaiApiKey', 'anthropicApiKey', 'geminiApiKey'] as const) {
      if (!keep.has(field) && Boolean(verified[field])) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function getProviderBaseUrl(
  provider: APIKeyProviderId,
  settings: Partial<ProviderSettings>
): string {
  if (provider === 'anthropic') return OFFICIAL_ENDPOINTS.anthropic;
  if (provider === 'gemini') return OFFICIAL_ENDPOINTS.gemini;
  return normalizeEndpointBaseUrl(settings.openaiBaseUrl ?? OFFICIAL_ENDPOINTS.openai);
}

export function getEndpointStatus(
  provider: APIKeyProviderId,
  settings: Partial<ProviderSettings>
): EndpointStatus {
  if (provider === 'anthropic' || provider === 'gemini') {
    const key = String(
      provider === 'anthropic' ? settings.anthropicApiKey ?? '' : settings.geminiApiKey ?? ''
    ).trim();
    if (!key) return 'unconfigured';
    const approved = runtime.approvedCredentials.get(provider);
    if (
      approved &&
      approved.approvedAt > 0 &&
      approved.baseUrl === OFFICIAL_ENDPOINTS[provider] &&
      approved.apiKey === key
    ) {
      return 'approved';
    }
    return 'pending-approval';
  }

  const classified = classifyEndpointBaseUrl(settings.openaiBaseUrl ?? '');
  if (!classified.ok) return classified.status;

  if (
    runtime.pendingLegacyRaw?.customOpenAIRequiresConfirmation &&
    runtime.pendingLegacyRaw.openaiApiKey
  ) {
    const pendingCheck = classifyEndpointBaseUrl(runtime.pendingLegacyRaw.openaiBaseUrl);
    if (!pendingCheck.ok || pendingCheck.baseUrl === classified.baseUrl) {
      return 'pending-approval';
    }
  }

  const key = String(settings.openaiApiKey ?? '').trim();
  if (key) {
    const approved = runtime.approvedCredentials.get('openai');
    if (
      approved &&
      approved.approvedAt > 0 &&
      approved.baseUrl === classified.baseUrl &&
      approved.apiKey === key
    ) {
      return 'approved';
    }
    return 'pending-approval';
  }

  if (classified.official) {
    return 'unconfigured';
  }
  if (classified.local) {
    return runtime.approvedKeylessEndpoints.has(classified.baseUrl)
      ? 'approved'
      : 'pending-approval';
  }
  return 'pending-approval';
}

export function verifyApprovedApiRequest(
  provider: APIKeyProviderId,
  settings: ProviderSettings,
  targetRequestUrl: string
): { baseUrl: string; apiKey: string } {
  const status = getEndpointStatus(provider, settings);
  if (status !== 'approved') {
    if (status === 'blocked') {
      throw new Error(
        'Blocked endpoint URL. External endpoints must use HTTPS without credentials or query parameters.'
      );
    }
    if (status === 'invalid') {
      throw new Error('Invalid endpoint URL.');
    }
    if (status === 'pending-approval') {
      throw new Error('Endpoint or API key has not been approved yet. Open Settings and click Apply.');
    }
    throw new Error(`${provider.toUpperCase()} API key is not configured. Open Settings to add it.`);
  }

  const approvedBaseUrl = getProviderBaseUrl(provider, settings);
  const baseParsed = new URL(approvedBaseUrl);
  const reqParsed = new URL(targetRequestUrl);
  const loopback = ['localhost', '127.0.0.1'].includes(reqParsed.hostname);

  if (
    reqParsed.username ||
    reqParsed.password ||
    reqParsed.hash ||
    /(?:^|[?&])key=/i.test(reqParsed.search) ||
    (reqParsed.protocol !== 'https:' && !(loopback && reqParsed.protocol === 'http:'))
  ) {
    throw new Error('Blocked request target URL.');
  }

  const expectedPrefix = baseParsed.pathname.replace(/\/+$/, '');
  if (
    reqParsed.origin !== baseParsed.origin ||
    !(
      reqParsed.pathname === expectedPrefix ||
      reqParsed.pathname.startsWith(`${expectedPrefix}/`)
    )
  ) {
    throw new Error('Request target URL does not match the approved endpoint.');
  }

  const apiKey = String(
    provider === 'openai'
      ? settings.openaiApiKey
      : provider === 'anthropic'
      ? settings.anthropicApiKey
      : settings.geminiApiKey
  ).trim();

  if (apiKey) {
    const bound = runtime.approvedCredentials.get(provider);
    if (!bound || bound.baseUrl !== approvedBaseUrl || bound.apiKey !== apiKey || bound.approvedAt <= 0) {
      throw new Error('API key is not bound to this endpoint URL.');
    }
  }

  return { baseUrl: approvedBaseUrl, apiKey };
}

function hydrateActiveKeysFromApproved(currentOpenAIBaseUrl: string): {
  openaiApiKey: string;
  anthropicApiKey: string;
  geminiApiKey: string;
} {
  const check = classifyEndpointBaseUrl(currentOpenAIBaseUrl);
  const openaiBound = runtime.approvedCredentials.get('openai');
  const anthropicBound = runtime.approvedCredentials.get('anthropic');
  const geminiBound = runtime.approvedCredentials.get('gemini');

  return {
    openaiApiKey:
      check.ok &&
      openaiBound &&
      openaiBound.approvedAt > 0 &&
      openaiBound.baseUrl === check.baseUrl
        ? openaiBound.apiKey
        : '',
    anthropicApiKey:
      anthropicBound &&
      anthropicBound.approvedAt > 0 &&
      anthropicBound.baseUrl === OFFICIAL_ENDPOINTS.anthropic
        ? anthropicBound.apiKey
        : '',
    geminiApiKey:
      geminiBound &&
      geminiBound.approvedAt > 0 &&
      geminiBound.baseUrl === OFFICIAL_ENDPOINTS.gemini
        ? geminiBound.apiKey
        : '',
  };
}

function buildBundleFromApprovedMap(
  map: Map<APIKeyProviderId, EndpointCredential>
): StoredCredentialBundle {
  return {
    schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    credentials: Array.from(map.values()).filter((c) => Boolean(c.apiKey.trim())),
  };
}

function normalizeBridgeLoadResult(
  rawLoad: CredentialLoadResult | Record<string, unknown> | null | undefined
): CredentialLoadResult {
  if (!rawLoad) return { status: 'empty', bundle: null };
  if ('status' in rawLoad && typeof rawLoad.status === 'string') {
    return rawLoad as CredentialLoadResult;
  }
  // Backward-compatible shim if a test mocks v1 loadCredentials returning { openaiOrigin, openaiApiKey, ... }
  const legacyObj = rawLoad as Record<string, unknown>;
  const creds: EndpointCredential[] = [];
  const origin = typeof legacyObj.openaiOrigin === 'string' ? legacyObj.openaiOrigin : '';
  const oKey = typeof legacyObj.openaiApiKey === 'string' ? legacyObj.openaiApiKey.trim() : '';
  const aKey = typeof legacyObj.anthropicApiKey === 'string' ? legacyObj.anthropicApiKey.trim() : '';
  const gKey = typeof legacyObj.geminiApiKey === 'string' ? legacyObj.geminiApiKey.trim() : '';
  if (oKey && origin === 'https://api.openai.com') {
    creds.push({
      provider: 'openai',
      baseUrl: OFFICIAL_ENDPOINTS.openai,
      apiKey: oKey,
      approvedAt: 1,
      schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    });
  } else if (oKey && origin) {
    const check = classifyEndpointBaseUrl(origin);
    if (check.ok) {
      creds.push({
        provider: 'openai',
        baseUrl: check.baseUrl,
        apiKey: oKey,
        approvedAt: 0,
        schemaVersion: CREDENTIAL_SCHEMA_VERSION,
      });
    }
  }
  if (aKey) {
    creds.push({
      provider: 'anthropic',
      baseUrl: OFFICIAL_ENDPOINTS.anthropic,
      apiKey: aKey,
      approvedAt: 1,
      schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    });
  }
  if (gKey) {
    creds.push({
      provider: 'gemini',
      baseUrl: OFFICIAL_ENDPOINTS.gemini,
      apiKey: gKey,
      approvedAt: 1,
      schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    });
  }
  return { status: 'ok', bundle: { schemaVersion: 2, credentials: creds } };
}

async function verifySavedBundleOnBridge(expected: StoredCredentialBundle): Promise<boolean> {
  const bridge = globalThis.window?.gaziDesktop;
  if (!bridge?.loadCredentials) return false;
  const loaded = normalizeBridgeLoadResult(await bridge.loadCredentials());
  if (loaded.status !== 'ok' || !loaded.bundle) return false;
  const byProvider = new Map(loaded.bundle.credentials.map((c) => [c.provider, c]));
  if (byProvider.size !== expected.credentials.length) return false;
  for (const item of expected.credentials) {
    const actual = byProvider.get(item.provider);
    if (!actual || actual.baseUrl !== item.baseUrl || actual.apiKey !== item.apiKey) {
      return false;
    }
  }
  return true;
}

export async function loadCredentials(baseUrl: string): Promise<{
  openaiApiKey: string;
  anthropicApiKey: string;
  geminiApiKey: string;
  storageStatus: CredentialSaveResult['status'];
  corruptedStorePreserved: boolean;
  pendingLegacyNotice: PendingLegacyCredentialNotice | null;
}> {
  const bridge = globalThis.window?.gaziDesktop;
  const isDesktop = Boolean(bridge?.loadCredentials);

  const rawLocal = readRawLocalStorageObject();
  const legacyApprovedLocal = Array.isArray(rawLocal.approvedLocalEndpoints)
    ? rawLocal.approvedLocalEndpoints.filter((x): x is string => typeof x === 'string')
    : [];
  registerApprovedKeylessLocalEndpoints(legacyApprovedLocal);

  const legacyOpenAIKey =
    typeof rawLocal.openaiApiKey === 'string' ? rawLocal.openaiApiKey.trim() : '';
  const legacyAnthropicKey =
    typeof rawLocal.anthropicApiKey === 'string' ? rawLocal.anthropicApiKey.trim() : '';
  const legacyGeminiKey =
    typeof rawLocal.geminiApiKey === 'string' ? rawLocal.geminiApiKey.trim() : '';
  const legacyBaseUrlRaw =
    typeof rawLocal.openaiBaseUrl === 'string' && rawLocal.openaiBaseUrl.trim()
      ? rawLocal.openaiBaseUrl.trim()
      : baseUrl || OFFICIAL_ENDPOINTS.openai;

  const hasAnyLegacyKey = Boolean(legacyOpenAIKey || legacyAnthropicKey || legacyGeminiKey);
  const legacyUrlCheck = classifyEndpointBaseUrl(legacyBaseUrlRaw);
  const isLegacyOpenAIOfficial = Boolean(legacyUrlCheck.ok && legacyUrlCheck.official);

  runtime.approvedCredentials.clear();
  runtime.pendingLegacyRaw = null;
  runtime.corruptedStorePreserved = false;

  if (!isDesktop) {
    runtime.storageStatus = 'memory-only';
    // Browser environment: never persist keys in localStorage; hold custom URL keys pending
    if (hasAnyLegacyKey) {
      const now = Date.now();
      if (legacyAnthropicKey) {
        runtime.approvedCredentials.set('anthropic', {
          provider: 'anthropic',
          baseUrl: OFFICIAL_ENDPOINTS.anthropic,
          apiKey: legacyAnthropicKey,
          approvedAt: now,
          schemaVersion: CREDENTIAL_SCHEMA_VERSION,
        });
      }
      if (legacyGeminiKey) {
        runtime.approvedCredentials.set('gemini', {
          provider: 'gemini',
          baseUrl: OFFICIAL_ENDPOINTS.gemini,
          apiKey: legacyGeminiKey,
          approvedAt: now,
          schemaVersion: CREDENTIAL_SCHEMA_VERSION,
        });
      }
      if (legacyOpenAIKey) {
        if (isLegacyOpenAIOfficial) {
          runtime.approvedCredentials.set('openai', {
            provider: 'openai',
            baseUrl: OFFICIAL_ENDPOINTS.openai,
            apiKey: legacyOpenAIKey,
            approvedAt: now,
            schemaVersion: CREDENTIAL_SCHEMA_VERSION,
          });
        } else {
          runtime.pendingLegacyRaw = {
            openaiBaseUrl: legacyBaseUrlRaw,
            openaiApiKey: legacyOpenAIKey,
            anthropicApiKey: '',
            geminiApiKey: '',
            customOpenAIRequiresConfirmation: true,
          };
        }
      }
      scrubPlaintextKeysFromLocalStorage(
        runtime.pendingLegacyRaw?.customOpenAIRequiresConfirmation ? ['openaiApiKey'] : []
      );
    }
    return {
      ...hydrateActiveKeysFromApproved(baseUrl),
      storageStatus: runtime.storageStatus,
      corruptedStorePreserved: false,
      pendingLegacyNotice: getPendingLegacyCredentialNotice(),
    };
  }

  let loadRes: CredentialLoadResult;
  try {
    loadRes = normalizeBridgeLoadResult(await bridge!.loadCredentials());
  } catch {
    loadRes = { status: 'corrupted', bundle: null, error: 'Unable to read stored credentials.' };
  }

  // Case 1: Encrypted store already exists -> ALWAYS prioritize encrypted store (SEC-01 #2, #3 & T-07)
  if (loadRes.status === 'ok' && loadRes.bundle) {
    for (const item of loadRes.bundle.credentials) {
      if (item.approvedAt > 0 && item.apiKey) {
        runtime.approvedCredentials.set(item.provider, item);
      } else if (item.provider === 'openai' && item.apiKey && item.approvedAt === 0) {
        runtime.pendingLegacyRaw = {
          openaiBaseUrl: item.baseUrl,
          openaiApiKey: item.apiKey,
          anthropicApiKey: '',
          geminiApiKey: '',
          customOpenAIRequiresConfirmation: true,
        };
      }
    }
    runtime.storageStatus = 'saved';
    // Scrub any leftover or resurrected plaintext keys in localStorage so deleted keys never come back (T-07)
    if (hasAnyLegacyKey) {
      scrubPlaintextKeysFromLocalStorage([]);
    }
    return {
      ...hydrateActiveKeysFromApproved(baseUrl),
      storageStatus: runtime.storageStatus,
      corruptedStorePreserved: false,
      pendingLegacyNotice: getPendingLegacyCredentialNotice(),
    };
  }

  // Case 2: Decryption failed -> preserve encrypted file untouched, do not overwrite (SEC-03 & T-05)
  if (loadRes.status === 'corrupted') {
    runtime.storageStatus = 'failed';
    runtime.corruptedStorePreserved = true;
    if (hasAnyLegacyKey) {
      runtime.pendingLegacyRaw = {
        openaiBaseUrl: legacyBaseUrlRaw,
        openaiApiKey: legacyOpenAIKey,
        anthropicApiKey: legacyAnthropicKey,
        geminiApiKey: legacyGeminiKey,
        customOpenAIRequiresConfirmation: Boolean(legacyOpenAIKey && !isLegacyOpenAIOfficial),
      };
    }
    return {
      openaiApiKey: '',
      anthropicApiKey: '',
      geminiApiKey: '',
      storageStatus: 'failed',
      corruptedStorePreserved: true,
      pendingLegacyNotice: getPendingLegacyCredentialNotice(),
    };
  }

  // Case 3: Secure storage unavailable -> never write plaintext (SEC-03 & T-04)
  if (loadRes.status === 'unavailable') {
    runtime.storageStatus = 'unavailable';
    if (hasAnyLegacyKey) {
      runtime.pendingLegacyRaw = {
        openaiBaseUrl: legacyBaseUrlRaw,
        openaiApiKey: legacyOpenAIKey,
        anthropicApiKey: legacyAnthropicKey,
        geminiApiKey: legacyGeminiKey,
        customOpenAIRequiresConfirmation: Boolean(legacyOpenAIKey && !isLegacyOpenAIOfficial),
      };
    }
    return {
      openaiApiKey: '',
      anthropicApiKey: '',
      geminiApiKey: '',
      storageStatus: 'unavailable',
      corruptedStorePreserved: false,
      pendingLegacyNotice: getPendingLegacyCredentialNotice(),
    };
  }

  // Case 4: Encrypted store is empty -> migrate official keys automatically, hold custom OpenAI key (SEC-01)
  runtime.storageStatus = 'saved';
  if (!hasAnyLegacyKey) {
    return {
      openaiApiKey: '',
      anthropicApiKey: '',
      geminiApiKey: '',
      storageStatus: 'saved',
      corruptedStorePreserved: false,
      pendingLegacyNotice: null,
    };
  }

  const now = Date.now();
  const autoMigratable = new Map<APIKeyProviderId, EndpointCredential>();
  if (legacyOpenAIKey && isLegacyOpenAIOfficial) {
    autoMigratable.set('openai', {
      provider: 'openai',
      baseUrl: OFFICIAL_ENDPOINTS.openai,
      apiKey: legacyOpenAIKey,
      approvedAt: now,
      schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    });
  }
  if (legacyAnthropicKey) {
    autoMigratable.set('anthropic', {
      provider: 'anthropic',
      baseUrl: OFFICIAL_ENDPOINTS.anthropic,
      apiKey: legacyAnthropicKey,
      approvedAt: now,
      schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    });
  }
  if (legacyGeminiKey) {
    autoMigratable.set('gemini', {
      provider: 'gemini',
      baseUrl: OFFICIAL_ENDPOINTS.gemini,
      apiKey: legacyGeminiKey,
      approvedAt: now,
      schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    });
  }

  const customOpenAIHeld = Boolean(legacyOpenAIKey && !isLegacyOpenAIOfficial);

  if (autoMigratable.size > 0 && bridge?.saveCredentials) {
    const bundleToSave = buildBundleFromApprovedMap(autoMigratable);
    let saveRes: CredentialSaveResult | boolean;
    try {
      saveRes = await bridge!.saveCredentials(bundleToSave, { allowEmptyOverwrite: true });
    } catch {
      saveRes = { status: 'failed' };
    }
    const normalizedStatus =
      typeof saveRes === 'boolean'
        ? saveRes
          ? 'saved'
          : 'unavailable'
        : saveRes.status;

    if (normalizedStatus === 'saved' && (await verifySavedBundleOnBridge(bundleToSave))) {
      for (const [k, v] of autoMigratable.entries()) {
        runtime.approvedCredentials.set(k, v);
      }
      runtime.storageStatus = 'saved';
      const scrubbed = scrubPlaintextKeysFromLocalStorage(
        customOpenAIHeld ? ['openaiApiKey'] : []
      );
      if (!scrubbed) {
        runtime.storageStatus = 'failed';
      }
      if (customOpenAIHeld) {
        runtime.pendingLegacyRaw = {
          openaiBaseUrl: legacyBaseUrlRaw,
          openaiApiKey: legacyOpenAIKey,
          anthropicApiKey: '',
          geminiApiKey: '',
          customOpenAIRequiresConfirmation: true,
        };
      }
    } else {
      // Migration failed mid-way: do NOT delete localStorage keys so next launch or Retry can safely retry (T-06)
      runtime.storageStatus = normalizedStatus === 'unavailable' ? 'unavailable' : 'failed';
      runtime.pendingLegacyRaw = {
        openaiBaseUrl: legacyBaseUrlRaw,
        openaiApiKey: legacyOpenAIKey,
        anthropicApiKey: legacyAnthropicKey,
        geminiApiKey: legacyGeminiKey,
        customOpenAIRequiresConfirmation: customOpenAIHeld,
      };
    }
  } else if (customOpenAIHeld) {
    runtime.pendingLegacyRaw = {
      openaiBaseUrl: legacyBaseUrlRaw,
      openaiApiKey: legacyOpenAIKey,
      anthropicApiKey: '',
      geminiApiKey: '',
      customOpenAIRequiresConfirmation: true,
    };
  }

  return {
    ...hydrateActiveKeysFromApproved(baseUrl),
    storageStatus: runtime.storageStatus,
    corruptedStorePreserved: false,
    pendingLegacyNotice: getPendingLegacyCredentialNotice(),
  };
}

export async function applyCredentialsDraft(
  draft: ProviderSettings,
  opts?: { approveCustomLegacyOpenAI?: boolean; overwriteCorrupted?: boolean }
): Promise<{
  saveResult: CredentialSaveResult;
  appliedKeys: { openaiApiKey: string; anthropicApiKey: string; geminiApiKey: string };
  normalizedOpenAIBaseUrl: string;
  approvedLocalEndpoints: string[];
  stale: boolean;
}> {
  const seq = ++runtime.saveSequence;

  const task = async () => {
    const urlCheck = classifyEndpointBaseUrl(draft.openaiBaseUrl);
    if (!urlCheck.ok) {
      throw new Error(urlCheck.reason);
    }

    const now = Date.now();
    const nextMap = new Map<APIKeyProviderId, EndpointCredential>();

    let openaiKeyToSave = draft.openaiApiKey.trim();
    if (
      !openaiKeyToSave &&
      opts?.approveCustomLegacyOpenAI &&
      runtime.pendingLegacyRaw?.openaiApiKey
    ) {
      const pendingCheck = classifyEndpointBaseUrl(runtime.pendingLegacyRaw.openaiBaseUrl);
      if (pendingCheck.ok && pendingCheck.baseUrl === urlCheck.baseUrl) {
        openaiKeyToSave = runtime.pendingLegacyRaw.openaiApiKey;
      }
    }

    if (openaiKeyToSave) {
      nextMap.set('openai', {
        provider: 'openai',
        baseUrl: urlCheck.baseUrl,
        apiKey: openaiKeyToSave,
        approvedAt: now,
        schemaVersion: CREDENTIAL_SCHEMA_VERSION,
      });
    }
    if (draft.anthropicApiKey.trim()) {
      nextMap.set('anthropic', {
        provider: 'anthropic',
        baseUrl: OFFICIAL_ENDPOINTS.anthropic,
        apiKey: draft.anthropicApiKey.trim(),
        approvedAt: now,
        schemaVersion: CREDENTIAL_SCHEMA_VERSION,
      });
    }
    if (draft.geminiApiKey.trim()) {
      nextMap.set('gemini', {
        provider: 'gemini',
        baseUrl: OFFICIAL_ENDPOINTS.gemini,
        apiKey: draft.geminiApiKey.trim(),
        approvedAt: now,
        schemaVersion: CREDENTIAL_SCHEMA_VERSION,
      });
    }

    const holdingUnconfirmedCustomForUrl = Boolean(
      !opts?.approveCustomLegacyOpenAI &&
        !openaiKeyToSave &&
        runtime.pendingLegacyRaw?.customOpenAIRequiresConfirmation &&
        runtime.pendingLegacyRaw.openaiApiKey
    );

    const nextKeylessLocal = new Set(runtime.approvedKeylessEndpoints);
    if (
      urlCheck.local &&
      !openaiKeyToSave &&
      draft.activeProvider === 'openai' &&
      !holdingUnconfirmedCustomForUrl
    ) {
      nextKeylessLocal.add(urlCheck.baseUrl);
    }

    const bridge = globalThis.window?.gaziDesktop;
    const isDesktop = Boolean(bridge?.saveCredentials && bridge?.loadCredentials);
    const bundle = buildBundleFromApprovedMap(nextMap);

    let saveResult: CredentialSaveResult;

    if (!isDesktop) {
      saveResult = { status: 'memory-only' };
    } else {
      try {
        const rawRes = await bridge!.saveCredentials(bundle, {
          allowEmptyOverwrite: true,
          overwriteCorrupted: Boolean(opts?.overwriteCorrupted),
        });
        const normRes: CredentialSaveResult =
          typeof rawRes === 'boolean'
            ? { status: rawRes ? 'saved' : 'unavailable' }
            : rawRes;

        if (normRes.status === 'saved') {
          // SEC-04: Verify both saved keys AND actual deletion of removed keys via read-back
          const verified = await verifySavedBundleOnBridge(bundle);
          saveResult = verified
            ? { status: 'saved' }
            : { status: 'failed', error: 'Credential read-back verification failed.' };
        } else {
          saveResult = normRes;
        }
      } catch {
        saveResult = { status: 'failed', error: 'Failed to save credentials.' };
      }
    }

    // Discard outdated completions if a newer save was queued after this one (SEC-04 & T-20)
    if (seq !== runtime.saveSequence) {
      return {
        saveResult,
        appliedKeys: hydrateActiveKeysFromApproved(urlCheck.baseUrl),
        normalizedOpenAIBaseUrl: urlCheck.baseUrl,
        approvedLocalEndpoints: Array.from(runtime.approvedKeylessEndpoints),
        stale: true,
      };
    }

    if (saveResult.status === 'saved' || saveResult.status === 'memory-only') {
      runtime.approvedCredentials = nextMap;
      runtime.approvedKeylessEndpoints = nextKeylessLocal;
      runtime.corruptedStorePreserved = false;
      runtime.storageStatus = saveResult.status;

      const resolvedCustomPending =
        Boolean(opts?.approveCustomLegacyOpenAI) || Boolean(openaiKeyToSave);
      if (
        runtime.pendingLegacyRaw?.customOpenAIRequiresConfirmation &&
        runtime.pendingLegacyRaw.openaiApiKey &&
        !resolvedCustomPending
      ) {
        runtime.pendingLegacyRaw = {
          ...runtime.pendingLegacyRaw,
          anthropicApiKey: '',
          geminiApiKey: '',
        };
        if (saveResult.status === 'saved' || !isDesktop) {
          scrubPlaintextKeysFromLocalStorage(['openaiApiKey']);
        }
      } else {
        runtime.pendingLegacyRaw = null;
        if (saveResult.status === 'saved' || !isDesktop) {
          scrubPlaintextKeysFromLocalStorage([]);
        }
      }
    } else if (saveResult.status === 'unavailable') {
      // Allow memory-only use for the active session when system keychain is unavailable,
      // while clearly displaying memory-only / unavailable status and writing zero plaintext.
      runtime.approvedCredentials = nextMap;
      runtime.approvedKeylessEndpoints = nextKeylessLocal;
      runtime.storageStatus = nextMap.size > 0 ? 'memory-only' : 'unavailable';
    } else {
      runtime.storageStatus = 'failed';
    }

    return {
      saveResult: { status: runtime.storageStatus },
      appliedKeys: hydrateActiveKeysFromApproved(urlCheck.baseUrl),
      normalizedOpenAIBaseUrl: urlCheck.baseUrl,
      approvedLocalEndpoints: Array.from(runtime.approvedKeylessEndpoints),
      stale: false,
    };
  };

  const queued = runtime.saveQueue.then(task, task);
  runtime.saveQueue = queued.catch(() => {});
  return queued;
}

export function discardPendingLegacyCredentials(): void {
  runtime.pendingLegacyRaw = null;
  scrubPlaintextKeysFromLocalStorage([]);
}
