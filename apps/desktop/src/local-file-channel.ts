import { get, type IncomingMessage } from "node:http";
import type { LocalFileSource, OpenLocalFileArgs } from "@bb/direct-link";
import {
  LOCAL_FILE_KEY_HEADER,
  LOCAL_FILE_PATH_PREFIX,
} from "@bb/host-daemon-contract";

const LOCAL_FILE_ANSWER_TIMEOUT_MS = 3_000;

export interface LocalMachineChannel {
  hostId: string;
  serverOrigin: string;
  token: string;
  url: string;
}

function openThroughMachine(
  channel: LocalMachineChannel,
  args: OpenLocalFileArgs,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = get(
      {
        agent: false,
        headers: {
          authorization: `Bearer ${channel.token}`,
          range: `bytes=${args.offset}-${args.offset + args.length - 1}`,
          [LOCAL_FILE_KEY_HEADER]: args.key,
        },
        host: "127.0.0.1",
        path: `${LOCAL_FILE_PATH_PREFIX}${args.ticket}`,
        port: new URL(channel.url).port,
        signal: args.signal,
      },
      (response) => {
        clearTimeout(timer);
        if (
          response.statusCode === 200 &&
          response.headers["content-length"] === String(args.length)
        ) {
          resolve(response);
          return;
        }
        response.destroy();
        reject(new Error(`the machine answered ${response.statusCode}`));
      },
    );
    const timer = setTimeout(
      () => request.destroy(new Error("the machine did not answer")),
      LOCAL_FILE_ANSWER_TIMEOUT_MS,
    );
    request.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

export function localFileSourceFor(
  channel: LocalMachineChannel | null,
  serverOrigin: string,
): LocalFileSource | null {
  if (channel === null || channel.serverOrigin !== serverOrigin) return null;
  return {
    hostId: channel.hostId,
    open: (args) => openThroughMachine(channel, args),
  };
}
