import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ConnectCredentialEncryption } from "./connect-credential-cache.js";

const DIRECT_LINK_ADDRESS_FILE_NAME = "direct-link-address.bin";

const directLinkAddressSchema = z.object({
  pathPrefix: z.string().regex(/^\/[A-Za-z0-9_-]{32}$/u),
  port: z.number().int().min(1).max(65_535),
});
const directLinkAddressesSchema = z.record(z.string(), directLinkAddressSchema);

type DirectLinkAddress = z.infer<typeof directLinkAddressSchema>;

export interface DirectLinkAddressStore {
  read(serverOrigin: string): Promise<DirectLinkAddress | null>;
  write(serverOrigin: string, address: DirectLinkAddress): Promise<void>;
}

export function createDirectLinkAddressStore(args: {
  encryption: ConnectCredentialEncryption;
  userDataPath: string;
}): DirectLinkAddressStore {
  const filePath = join(args.userDataPath, DIRECT_LINK_ADDRESS_FILE_NAME);

  async function readAll(): Promise<Record<string, DirectLinkAddress>> {
    try {
      const plainText = args.encryption.decryptString(await readFile(filePath));
      return directLinkAddressesSchema.parse(JSON.parse(plainText));
    } catch {
      return {};
    }
  }

  return {
    async read(serverOrigin) {
      if (!args.encryption.isEncryptionAvailable()) return null;
      return (await readAll())[serverOrigin] ?? null;
    },
    async write(serverOrigin, address) {
      if (!args.encryption.isEncryptionAvailable()) return;
      const addresses = { ...(await readAll()), [serverOrigin]: address };
      await writeFile(
        filePath,
        args.encryption.encryptString(JSON.stringify(addresses)),
        { mode: 0o600 },
      );
    },
  };
}
