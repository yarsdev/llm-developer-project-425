import { ConfigError } from "./errors";

/**
 * Returns a trimmed environment variable or throws `ConfigError`.
 * `source` allows tests and pure helpers to pass an explicit env object.
 */
export function requireEnv(
  name: string,
  source: NodeJS.ProcessEnv = process.env,
): string {
  const value = source[name]?.trim();
  if (!value) {
    throw new ConfigError(`${name} is required`);
  }
  return value;
}
