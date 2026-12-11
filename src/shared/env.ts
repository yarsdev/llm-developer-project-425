import { ConfigError } from "./errors";

/**
 * Returns a trimmed environment variable or throws `ConfigError`.
 */
export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new ConfigError(`${name} is required`);
  }
  return value;
}
