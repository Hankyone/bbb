import { z } from "zod";

export const directLinkOfferRequestSchema = z
  .object({
    sdp: z
      .string()
      .min(1)
      .max(64 * 1024),
    label: z.string().min(1).max(120),
    appOrigin: z
      .string()
      .max(2048)
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            (url.protocol === "https:" || url.protocol === "http:") &&
            url.origin === value
          );
        } catch {
          return false;
        }
      }, "appOrigin must be an http(s) origin")
      .nullable()
      .default(null),
  })
  .strict();
export type DirectLinkOfferRequest = z.infer<
  typeof directLinkOfferRequestSchema
>;

export const directLinkOfferResponseSchema = z
  .object({
    peerId: z.string().min(1),
    sdp: z.string().min(1),
    leaseMs: z.number().int().positive(),
  })
  .strict();
export type DirectLinkOfferResponse = z.infer<
  typeof directLinkOfferResponseSchema
>;

export const directLinkPathSchema = z.enum(["local-network", "internet"]);
export type DirectLinkPath = z.infer<typeof directLinkPathSchema>;

export const directLinkPeerSummarySchema = z
  .object({
    peerId: z.string(),
    label: z.string(),
    auth: z.enum(["session", "machine"]),
    machineId: z.string().nullable(),
    state: z.enum(["connecting", "open"]),
    path: directLinkPathSchema.nullable(),
    remoteAddress: z.string().nullable(),
    createdAt: z.number(),
    openedAt: z.number().nullable(),
    leaseExpiresAt: z.number(),
    bytesReceived: z.number().int(),
    bytesSent: z.number().int(),
    openHttpStreams: z.number().int(),
    openWsStreams: z.number().int(),
  })
  .strict();
export type DirectLinkPeerSummary = z.infer<typeof directLinkPeerSummarySchema>;

export const directLinkListResponseSchema = z
  .object({ links: z.array(directLinkPeerSummarySchema) })
  .strict();
export type DirectLinkListResponse = z.infer<
  typeof directLinkListResponseSchema
>;
