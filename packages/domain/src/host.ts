import { z } from "zod";
import { hostOsSchema, machineKindSchema } from "./machine-kind.js";
import { permissionModeSchema } from "./shared-types.js";

const hostStatusValues = ["connected", "disconnected"] as const;
export const hostStatusSchema = z.enum(hostStatusValues);

export const machineLifecycleSchema = z.object({
  phase: z.enum([
    "creating",
    "active",
    "suspending",
    "suspended",
    "resuming",
    "removing",
    "destroyed",
  ]),
  suspendedAt: z.number().nullable(),
  message: z.string().nullable(),
  pendingLog: z.string(),
  teardown: z
    .object({
      status: z.enum(["running", "failed", "removed"]),
      attempt: z.number().int().nonnegative(),
      needsRecovery: z.boolean(),
      blockedByEnvironmentId: z.string().nullable(),
    })
    .nullable(),
});
export type MachineLifecycle = z.infer<typeof machineLifecycleSchema>;

export const serverRouteKindSchema = z.enum([
  "local-network",
  "private-overlay",
  "relay",
  "custom",
]);
export type ServerRouteKind = z.infer<typeof serverRouteKindSchema>;

export const hostServerRouteSchema = z.object({
  providerId: z.string().min(1),
  kind: serverRouteKindSchema,
  displayName: z.string().min(1),
});
export type HostServerRoute = z.infer<typeof hostServerRouteSchema>;

export const hostTypeSchema = z.enum(["persistent", "ephemeral"]);
export type HostType = z.infer<typeof hostTypeSchema>;

export const hostPlatformSchema = z.enum([
  "darwin",
  "linux",
  "wsl",
  "win32",
  "unknown",
]);
export type HostPlatform = z.infer<typeof hostPlatformSchema>;

export const HOST_PLATFORM_LABELS: Record<HostPlatform, string | null> = {
  darwin: "macOS",
  linux: "Linux",
  wsl: "WSL",
  win32: "Windows",
  unknown: null,
};

export const hostIconSchema = z.enum([
  "apple",
  "windows",
  "linux",
  "laptop",
  "desktop",
  "shield",
  "cloud",
  "terminal",
]);
export type HostIcon = z.infer<typeof hostIconSchema>;

export const HOST_PROBLEM_MESSAGE_MAX_LENGTH = 2000;

export function hostProblemMessage(error: unknown): string {
  const message = (
    error instanceof Error ? error.message : String(error)
  ).trim();
  return (message === "" ? "Unknown error" : message).slice(
    0,
    HOST_PROBLEM_MESSAGE_MAX_LENGTH,
  );
}

export const hostFeatureSchema = z.enum(["direct-link"]);
export type HostFeature = z.infer<typeof hostFeatureSchema>;

export const hostUnavailableFeatureSchema = z.object({
  feature: hostFeatureSchema,
  reason: z.string().min(1).max(HOST_PROBLEM_MESSAGE_MAX_LENGTH),
});
export type HostUnavailableFeature = z.infer<
  typeof hostUnavailableFeatureSchema
>;

export const hostSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: hostTypeSchema,
  status: hostStatusSchema,
  platform: hostPlatformSchema.nullable(),
  icon: hostIconSchema.nullable(),
  machineProviderId: z.string().nullable(),
  ownerThreadId: z.string().nullable(),
  kind: machineKindSchema.nullable(),
  detectedKind: machineKindSchema.nullable(),
  kindOverride: machineKindSchema.nullable(),
  os: hostOsSchema.nullable(),
  model: z.string().nullable(),
  notifyWhenOffline: z.boolean().nullable(),
  warnWhenOffline: z.boolean(),
  lifecycle: machineLifecycleSchema,
  maxPermissionMode: permissionModeSchema,
  lastSeenAt: z.number().nullable(),
  route: hostServerRouteSchema.nullable(),
  lastRejectedProtocolVersion: z.number().int().positive().nullable(),
  lastUpdateFailure: z.string().nullable(),
  unavailableFeatures: z.array(hostUnavailableFeatureSchema),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Host = z.infer<typeof hostSchema>;
