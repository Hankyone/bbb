import { customAlphabet } from "nanoid";
import { GENERATED_ID_ALPHABET, GENERATED_ID_SUFFIX_LENGTH } from "@bb/domain";

const generatePrettyIdSuffix = customAlphabet(
  GENERATED_ID_ALPHABET,
  GENERATED_ID_SUFFIX_LENGTH,
);

function createId(prefix: string): string {
  return `${prefix}_${generatePrettyIdSuffix()}`;
}

export function createHostId(): string {
  return createId("host");
}

export function createProjectId(): string {
  return createId("proj");
}

export function createProjectSourceId(): string {
  return createId("src");
}

export function createProjectSourceFolderId(): string {
  return createId("psf");
}

export function createEnvironmentId(): string {
  return createId("env");
}

export function createThreadId(): string {
  return createId("thr");
}

export function createThreadSectionId(): string {
  return createId("sec");
}

export function createThreadProvisioningId(): string {
  return createId("tpv");
}

const EVENT_ID_TIME_LENGTH = 7;

function timeOrderedIdPrefix(epochSeconds: number): string {
  const base = GENERATED_ID_ALPHABET.length;
  let prefix = "";
  for (let rest = epochSeconds; prefix.length < EVENT_ID_TIME_LENGTH;) {
    prefix = `${GENERATED_ID_ALPHABET.charAt(rest % base)}${prefix}`;
    rest = Math.floor(rest / base);
  }
  return prefix;
}

export function createEventId(): string {
  const time = timeOrderedIdPrefix(Math.floor(Date.now() / 1_000));
  return `evt_${time}${generatePrettyIdSuffix()}`;
}

export function createPromptHistoryEntryId(): string {
  return createId("phist");
}

export function createQueuedThreadMessageId(): string {
  return createId("qmsg");
}

export function createQueuedThreadMessageClaimToken(): string {
  return createId("qclaim");
}

export function createPendingInteractionId(): string {
  return createId("pint");
}

export function createHostDaemonSessionId(): string {
  return createId("hses");
}

export function createTerminalSessionId(): string {
  return createId("term");
}

export function createAccessCredentialId(): string {
  return createId("acc");
}
