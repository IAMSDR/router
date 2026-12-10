import { NextResponse } from "next/server";
import {
  createProviderConnectionsBulk,
  getProviderNodeById,
  getProxyPoolById,
} from "@/models";
import { normalizeProviderId, normalizeProviderSpecificData } from "@/lib/providerNormalization";
import { APIKEY_PROVIDERS } from "@/shared/constants/config";
import {
  AI_PROVIDERS,
  FREE_TIER_PROVIDERS,
  WEB_COOKIE_PROVIDERS,
  isAnthropicCompatibleProvider,
  isCustomEmbeddingProvider,
  isOpenAICompatibleProvider,
} from "@/shared/constants/providers";

export const dynamic = "force-dynamic";

const MAX_BULK_ITEMS = 1000;

/**
 * POST /api/providers/bulk
 * Atomically insert up to 1,000 API-key connections in a single SQLite transaction.
 */
export async function POST(request) {
  try {
    const body = await request.json();
    const provider = normalizeProviderId(body?.provider);
    const items = Array.isArray(body?.items) ? body.items : [];
    const allowOverwrite = body?.allowOverwrite === true;

    const isWebCookieProvider = !!WEB_COOKIE_PROVIDERS[provider];
    const supportsApiKeyMode = !!AI_PROVIDERS[provider]?.authModes?.includes("apikey");
    const isValidProvider =
      APIKEY_PROVIDERS[provider] ||
      FREE_TIER_PROVIDERS[provider] ||
      supportsApiKeyMode ||
      isWebCookieProvider ||
      isOpenAICompatibleProvider(provider) ||
      isAnthropicCompatibleProvider(provider) ||
      isCustomEmbeddingProvider(provider);

    if (!provider || !isValidProvider) {
      return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
    }
    if (items.length === 0) {
      return NextResponse.json({ error: "items array is required" }, { status: 400 });
    }
    if (items.length > MAX_BULK_ITEMS) {
      return NextResponse.json(
        { error: `Maximum ${MAX_BULK_ITEMS} items per bulk request` },
        { status: 400 }
      );
    }

    if (
      isOpenAICompatibleProvider(provider) ||
      isAnthropicCompatibleProvider(provider) ||
      isCustomEmbeddingProvider(provider)
    ) {
      const node = await getProviderNodeById(provider);
      if (!node) {
        return NextResponse.json({ error: "Compatible provider node not found" }, { status: 404 });
      }
    }

    let proxyPoolId = null;
    if (body?.proxyPoolId && body.proxyPoolId !== "__none__") {
      const pool = await getProxyPoolById(String(body.proxyPoolId).trim());
      if (!pool) {
        return NextResponse.json({ error: "Proxy pool not found" }, { status: 400 });
      }
      proxyPoolId = pool.id;
    }

    const prepared = items.map((raw) => {
      const psd = normalizeProviderSpecificData(provider, raw || {}, raw?.providerSpecificData) || {};
      if (proxyPoolId) psd.proxyPoolId = proxyPoolId;
      return {
        name: raw?.name,
        apiKey: raw?.apiKey,
        email: raw?.email || psd.email || undefined,
        priority: raw?.priority,
        authType: isWebCookieProvider ? "cookie" : "apikey",
        testStatus: raw?.testStatus || "unknown",
        providerSpecificData: psd,
      };
    });

    const result = await createProviderConnectionsBulk(provider, prepared, { allowOverwrite });

    return NextResponse.json({
      ok: true,
      created: result.createdCount,
      skipped: result.skippedCount,
    }, { status: 201 });
  } catch (error) {
    console.error("[API] Error bulk creating providers:", error);
    return NextResponse.json({ error: "Failed to bulk create providers" }, { status: 500 });
  }
}
