import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const CodexSessions = defineService(
  "provider-codex/sessions",
  {
    ownership: method({
      input: z.object({ providerThreadId: z.uuid() }).strict(),
      output: z.object({ externallyOwned: z.boolean() }).strict(),
      alias: "sessionOwnership",
    }),
  },
  { on: "host" },
);
