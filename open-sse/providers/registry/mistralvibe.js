export default {
  id: "mistralvibe",
  priority: 79,
  alias: "mistralvibe",
  aliases: [
    "mv",
    "mistral-vibe",
  ],
  uiAlias: "mistralvibe",
  display: {
    name: "Mistral Vibe",
    icon: "air",
    color: "#FF7000",
    textIcon: "MV",
    website: "https://chat.mistral.ai/code",
    notice: {
      apiKeyUrl: "https://chat.mistral.ai/code",
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  thinkingConfig: {
    options: ["auto", "none", "low", "medium", "high"],
    defaultMode: "auto",
  },
  transport: {
    baseUrl: "https://api.mistral.ai/v1/chat/completions",
    validateUrl: "https://api.mistral.ai/v1/models",
    format: "openai",
    headers: {
      "User-Agent": "mistral-client-python/Mistral-Vibe/3.2.1",
    },
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
    },
    usage: {
      url: "https://admin.mistral.ai/api/local-trpc/billing.budget?input=%7B%22json%22%3Anull%2C%22meta%22%3A%7B%22values%22%3A%5B%22undefined%22%5D%2C%22v%22%3A1%7D%7D",
    },
  },
  models: [
    { id: "mistral-vibe-cli-latest", name: "Mistral Vibe CLI Latest", contextLength: 262144 },
    { id: "zai-glm-5-3-flash-vibe", name: "GLM-5.3 Flash", contextLength: 262144 },
    { id: "mistral-medium-latest", name: "Mistral Medium Latest", contextLength: 262144 },
    { id: "magistral-medium-latest", name: "Magistral Medium Latest", contextLength: 131072 },
    { id: "mistral-code-latest", name: "Mistral Code Latest", contextLength: 262144 },
    { id: "codestral-latest", name: "Codestral Latest", contextLength: 262144 },
    { id: "mistral-vibe-cli-fast", name: "Mistral Vibe CLI Fast", contextLength: 262144 },
  ],
  serviceKinds: ["llm", "imageToText"],
  passthroughModels: true,
  features: {
    usage: true,
    usageApikey: true,
  },
};
