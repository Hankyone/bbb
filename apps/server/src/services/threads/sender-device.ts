import type { PromptInput } from "@bb/domain";

const SENDER_DEVICE_PREFIX = "The user sent this message from their ";

export function senderDeviceFromUserAgent(
  userAgent: string | undefined,
): string | null {
  if (!userAgent?.startsWith("Mozilla/")) return null;
  if (/iPhone|iPod/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/Android/.test(userAgent)) {
    return /Mobile/.test(userAgent) ? "Android phone" : "Android tablet";
  }
  if (/Macintosh|Mac OS X/.test(userAgent)) return "Mac";
  if (/Windows/.test(userAgent)) return "Windows PC";
  if (/CrOS/.test(userAgent)) return "Chromebook";
  if (/Linux|X11/.test(userAgent)) return "Linux computer";
  return null;
}

function isSenderDeviceInput(item: PromptInput): boolean {
  return (
    item.type === "text" &&
    item.visibility === "agent-only" &&
    item.text.startsWith(SENDER_DEVICE_PREFIX)
  );
}

export function withSenderDevice(
  input: PromptInput[],
  args: { userAgent: string | undefined; senderThreadId: string | undefined },
): PromptInput[] {
  if (args.senderThreadId !== undefined) return input;
  const device = senderDeviceFromUserAgent(args.userAgent);
  if (device === null) return input;
  const kept = input.filter((item) => !isSenderDeviceInput(item));
  if (!kept.some((item) => item.visibility !== "agent-only")) return input;
  return [
    ...kept,
    {
      type: "text",
      text: `${SENDER_DEVICE_PREFIX}${device}.`,
      mentions: [],
      visibility: "agent-only",
    },
  ];
}
