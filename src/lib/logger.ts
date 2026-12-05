import pino from "pino";

/**
 * Structured JSON logger. Redaction is a safety net: code should never pass secrets to the
 * logger in the first place, but if it happens these paths are censored.
 */
export const REDACT_CENSOR = "[REDACTED]";

/** Factory (destination injectable for tests). The app uses the shared `logger` below. */
export function createLogger(destination?: pino.DestinationStream, level = process.env.LOG_LEVEL ?? "info") {
  const options: pino.LoggerOptions = {
    level,
    base: { app: "commerce-intelligence" },
    redact: {
      // Top-level and one-level-nested secret fields. Error codes (`code`) are NOT redacted: they
      // are our own stable identifiers and essential for debugging.
      paths: [
        "accessToken",
        "refreshToken",
        "access_token",
        "refresh_token",
        "encryptedAccessToken",
        "encryptedRefreshToken",
        "authorization",
        "client_secret",
        "hmac",
        "*.accessToken",
        "*.refreshToken",
        "*.access_token",
        "*.refresh_token",
        "*.encryptedAccessToken",
        "*.encryptedRefreshToken",
        "*.hmac",
        "*.authorization",
        "*.client_secret",
        "*.headers.authorization",
        '*.headers["x-shopify-access-token"]',
      ],
      censor: REDACT_CENSOR,
    },
  };
  return destination ? pino(options, destination) : pino(options);
}

export const logger = createLogger();
