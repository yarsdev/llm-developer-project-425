import { Metadata } from "@grpc/grpc-js";
import { Driver, TokenAuthService, Types, TypedValues } from "ydb-sdk";
import type { IAuthService } from "ydb-sdk";
import { getMetadataIamToken } from "./iam";

/**
 * Auth service for Yandex Cloud Functions / VMs: takes the IAM token of the
 * function's service account from the metadata service.
 */
class MetadataTokenAuthService implements IAuthService {
  async getAuthMetadata(): Promise<Metadata> {
    const metadata = new Metadata();
    metadata.add("x-ydb-auth-ticket", await getMetadataIamToken());
    return metadata;
  }
}

/**
 * Encodes a nullable string for YDB: `NULL` for `null`, optional Utf8
 * otherwise.
 */
export function toOptionalUtf8(value: string | null) {
  return value === null
    ? TypedValues.optionalNull(Types.UTF8)
    : TypedValues.optional(TypedValues.utf8(value));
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
