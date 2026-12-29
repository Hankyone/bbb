import { Buffer } from "node:buffer";
import type { Client, System } from "@get-bb/plugin";
import type {
  AiCompleteQuality,
  AiServiceDeclaration,
  AiServiceStatus,
} from "@get-bb/plugin/experimental";
import type {
  CodexAi,
  CodexAiCompleteInput,
  CodexAiFailureCode,
  CodexAiTextResult,
} from "./ai/host-contract.js";

type CodexTextAttempt = Omit<CodexAiCompleteInput, "prompt">;

const CODEX_TEXT_ATTEMPTS: Record<
  AiCompleteQuality,
  readonly CodexTextAttempt[]
> = {
  fast: [
    { model: "gpt-6-luna", reasoningEffort: "none", timeoutMs: 5_000 },
    { model: "gpt-5.6-luna", reasoningEffort: "none", timeoutMs: 5_000 },
  ],
  thorough: [
    { model: "gpt-6-astra", reasoningEffort: "low", timeoutMs: 14_000 },
    { model: "gpt-5.6-terra", reasoningEffort: "none", timeoutMs: 5_000 },
  ],
};
const CODEX_TRANSCRIPTION_MODEL = "gpt-transcribe";
const TRANSCRIBE_TIMEOUT_MS = 65_000;
const TRANSCRIBE_MAX_BYTES = 20 * 1024 * 1024;
const HOST_CALL_GRACE_MS = 1_000;
const RETRY_WITH_NEXT_MODEL: ReadonlySet<CodexAiFailureCode> = new Set([
  "rate_limited",
  "service_unavailable",
  "invalid_response",
  "timeout",
]);

export function createCodexAiService({
  providerCodexAi: host,
  system,
}: {
  readonly providerCodexAi: Client<typeof CodexAi>;
  readonly system: Client<typeof System>;
}): AiServiceDeclaration {
  async function primaryHostId(): Promise<string | null> {
    return (await system.config()).primaryHostId;
  }

  async function requirePrimaryHostId(): Promise<string> {
    const hostId = await primaryHostId();
    if (hostId === null) {
      throw new Error("No primary machine is connected");
    }
    return hostId;
  }

  function textOrThrow(result: CodexAiTextResult): string {
    if (result.ok) return result.text;
    throw new Error(result.message);
  }

  return {
    id: "codex",
    displayName: "Codex",
    async complete(prompt, { signal, experimental_quality }) {
      const hostId = await requirePrimaryHostId();
      let last: CodexAiTextResult | null = null;
      for (const attempt of CODEX_TEXT_ATTEMPTS[experimental_quality]) {
        last = await host.complete(
          hostId,
          { ...attempt, prompt },
          {
            signal,
            timeoutMs: attempt.timeoutMs + HOST_CALL_GRACE_MS,
          },
        );
        if (last.ok || !RETRY_WITH_NEXT_MODEL.has(last.code)) break;
        if (signal.aborted) break;
      }
      if (last === null) throw new Error("Codex did not answer");
      return textOrThrow(last);
    },
    async transcribe(audio, { signal, hint }) {
      if (audio.size > TRANSCRIBE_MAX_BYTES) {
        throw new Error(
          `Recordings over ${TRANSCRIBE_MAX_BYTES / (1024 * 1024)} MB are too large to transcribe`,
        );
      }
      const hostId = await requirePrimaryHostId();
      return textOrThrow(
        await host.transcribe(
          hostId,
          {
            model: CODEX_TRANSCRIPTION_MODEL,
            audioBase64: Buffer.from(await audio.arrayBuffer()).toString(
              "base64",
            ),
            mimeType: audio.type || "application/octet-stream",
            filename: audio.name || "voice-input",
            hint,
            timeoutMs: TRANSCRIBE_TIMEOUT_MS,
          },
          {
            signal,
            timeoutMs: TRANSCRIBE_TIMEOUT_MS + HOST_CALL_GRACE_MS,
          },
        ),
      );
    },
    async status(): Promise<AiServiceStatus> {
      const hostId = await primaryHostId();
      if (hostId === null) {
        return { ready: false, message: "No primary machine is connected" };
      }
      return host.status(hostId, { timeoutMs: 5_000 });
    },
  };
}
