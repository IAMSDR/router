import { AI_PROVIDERS } from "@/shared/constants/providers";

export function usesAwsCredentialForm(provider) {
  return AI_PROVIDERS[provider]?.credentialForm === "aws";
}

export function toProviderConnectionResponse(connection) {
  const { apiKey, accessToken, refreshToken, idToken, ...safe } = connection;

  if (!connection.providerSpecificData) {
    return safe;
  }

  // Credentials that live inside providerSpecificData must never reach the client.
  const { sessionToken, opendesignControlKey, sessionCookie, dpopJwk, ...providerSpecificData } = connection.providerSpecificData;
  if (sessionCookie !== undefined) {
    providerSpecificData.hasSessionCookie = typeof sessionCookie === "string" && sessionCookie.trim().length > 0;
  }
  if (!usesAwsCredentialForm(connection.provider) && opendesignControlKey === undefined && sessionCookie === undefined && dpopJwk === undefined) {
    return safe;
  }

  return { ...safe, providerSpecificData };
}
