import { Metadata } from "@grpc/grpc-js";
import { Driver, TokenAuthService } from "ydb-sdk";
import type { IAuthService } from "ydb-sdk";

const METADATA_TOKEN_URL =
  "http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token";

/**
 * Auth service for Yandex Cloud Functions / VMs: takes the IAM token of the
 * function's service account from the metadata service. The token is cached
 * until shortly before it expires.
 */
class MetadataTokenAuthService implements IAuthService {
  private cached?: { token: string; expiresAt: number };

  async getAuthMetadata(): Promise<Metadata> {
    const metadata = new Metadata();
    metadata.add("x-ydb-auth-ticket", await this.getToken());
    return metadata;
  }

  private async getToken(): Promise<string> {
    const now = Date.now();
    if (this.cached && this.cached.expiresAt > now + 60_000) {
      return this.cached.token;
    }

    const response = await fetch(METADATA_TOKEN_URL, {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new Error(
        `Failed to fetch metadata IAM token: ${response.status} ${response.statusText}`,
      );
    }

    const data = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) {
      throw new Error("Metadata response does not contain access_token");
    }

    const ttlMs = (data.expires_in ?? 3600) * 1000;
    this.cached = { token: data.access_token, expiresAt: now + ttlMs };
    return data.access_token;
  }
}

function getAuthService(): IAuthService {
  // YDB_TOKEN is only needed for local runs outside Yandex Cloud.
  const token = process.env.YDB_TOKEN?.trim();
  if (token) {
    return new TokenAuthService(token);
  }
  return new MetadataTokenAuthService();
}

let driverPromise: Promise<Driver> | undefined;

/**
 * Lazily creates a shared YDB driver. A failed initialization is not cached,
 * so the next caller can retry.
 */
export async function getYdbDriver(): Promise<Driver> {
  if (!driverPromise) {
    driverPromise = (async () => {
      const endpoint = process.env.YDB_ENDPOINT;
      const database = process.env.YDB_DATABASE;
      if (!endpoint || !database) {
        throw new Error("YDB_ENDPOINT and YDB_DATABASE must be set");
      }

      const driver = new Driver({
        endpoint,
        database,
        authService: getAuthService(),
      });

      const ready = await driver.ready(10000);
      if (!ready) {
        throw new Error("YDB driver is not ready within timeout");
      }
      return driver;
    })().catch((err) => {
      // Allow retry on next invocation if initialization failed.
      driverPromise = undefined;
      throw err;
    });
  }

  return driverPromise;
}
