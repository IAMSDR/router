// Minimax Api — Built-in provider using MiniMax's Anthropic-native Mavis gateway
// with farmed chat JWT accounts (`https://agent.minimax.io/mavis/api/v1/llm/v1/messages`).
// Protocol verified against minimax2api (mavis.py, minimax.py, server.py, checkin.py).

export default {
  id: "minimaxapi",
  priority: 11,
  alias: "minimaxapi",
  uiAlias: "minimaxapi",
  aliases: ["mma", "mavis"],
  display: {
    name: "Minimax Api",
    icon: "smart_toy",
    color: "#FF4D4F",
    textIcon: "MM",
    website: "https://agent.minimax.io",
  },
  category: "freeTier",
  authModes: ["apikey"],
  features: {
    usage: true,
    usageApikey: true,
  },
  notice: {
    apiKeyUrl: "https://agent.minimax.io",
  },
  transport: {
    baseUrl: "https://agent.minimax.io/mavis/api/v1/llm/v1/messages",
    validateUrl: "https://agent.minimax.io/mavis/api/v1/models?region=en&buildEnv=prod",
    format: "claude",
    thinkingFormat: "claude-adaptive",
    headers: {
      "User-Agent": "MiniMaxAgent",
      "X-Mavis-Agent-Id": "main",
    },
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
      anthropicVersion: true,
      hooks: ["minimaxHeaders"],
    },
  },
  models: [
    { id: "MiniMax-M3", name: "MiniMax M3" },
    { id: "MiniMax-M3.1-Flash", name: "MiniMax M3.1 Flash" },
  ],
};
