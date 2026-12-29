import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  createRefreshFlag,
  isFreshFlag,
  REFRESH_CHANNEL,
  REFRESH_KV_KEY,
  type RefreshFlag,
} from "./lib/refresh";

export const refreshRpcContract = defineRpcContract({
  peek: {
    input: z.object({}).strict(),
    output: z.object({
      token: z.string().nullable(),
    }),
  },
});

export default function plugin(bb: BbPluginApi) {
  const requestReload = async () => {
    const flag = createRefreshFlag();
    await bb.storage.kv.set(REFRESH_KV_KEY, flag);
    bb.realtime.publish(REFRESH_CHANNEL, flag);
    return flag;
  };

  const peekToken = async (): Promise<string | null> => {
    const flag = (await bb.storage.kv.get<RefreshFlag>(REFRESH_KV_KEY)) ?? null;
    return isFreshFlag(flag) ? flag.token : null;
  };

  bb.rpc.register(refreshRpcContract, {
    async peek() {
      return { token: await peekToken() };
    },
  });

  bb.cli.register({
    name: "refresh",
    summary: "Reload the open bb window after plugin or UI changes",
    commands: [
      {
        name: "now",
        summary: "Ask every open bb window to reload",
        usage: "bb refresh",
      },
    ],
    async run(argv) {
      if (argv[0] === "--help" || argv[0] === "-h") {
        return {
          exitCode: 0,
          stdout:
            "Reload the open bb window.\n\nUsage:\n  bb refresh\n",
        };
      }
      if (argv.length > 0) {
        return {
          exitCode: 2,
          stderr: "Usage: bb refresh\n",
        };
      }
      const flag = await requestReload();
      return {
        exitCode: 0,
        stdout: `Refresh requested (${flag.token}). Open bb windows should reload within a second.\n`,
      };
    },
  });

  bb.log.info("app refresh ready — run `bb refresh` to reload the window");
}
