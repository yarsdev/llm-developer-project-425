/**
 * Domain errors shared by the Cloud Functions. Callers map these to HTTP
 * status codes, so they must stay distinguishable after bundling.
 */
export class ValidationError extends Error {
  override readonly name = "ValidationError";
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}
