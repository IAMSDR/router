export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initConsoleLogCapture } = await import("@/lib/consoleLogBuffer");
    initConsoleLogCapture();

    // Server-only: lets capabilities.js read the synced catalog without pulling
    // node:fs into the dashboard's browser bundle.
    const { installCatalogSource } = await import("open-sse/providers/catalogOverride.js");
    await installCatalogSource();

    // Load persistent capability overrides from DB into memory
    const { initModelCapabilities } = await import("@/lib/db");
    await initModelCapabilities().catch(() => {});

    // Fork addition: load per-API-key access policies into memory.
    const { initApiKeyPolicies } = await import("@/lib/db");
    await initApiKeyPolicies().catch(() => {});

    // Server-only: the caps a user declared for a custom model live in the
    // database; handed to capabilities.js the same way.
    const { installCustomCapsSource } = await import("open-sse/providers/customCapsOverride.js");
    await installCustomCapsSource();

    const { startModelCatalogSync } = await import("@/lib/modelCatalog/sync.js");
    startModelCatalogSync();
  }
}
