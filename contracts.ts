import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const idSchema = z.string().min(1).max(160);
export const sessionIdSchema = z.string().uuid();
export const profileName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
export const sessionSchema = z
  .object({
    id: sessionIdSchema,
    threadId: idSchema,
    hostId: idSchema,
    backend: z.enum(["desktop", "local"]),
    profile: profileName.optional(),
    state: z.enum(["ready", "stopped", "closed"]),
    createdAt: z.number().int(),
    expiresAt: z.number().int(),
  })
  .strict();
export type Session = z.infer<typeof sessionSchema>;
export const selectionSchema = z.discriminatedUnion("backend", [
  z
    .object({
      backend: z.literal("local"),
      hostId: idSchema,
      profile: profileName.optional(),
    })
    .strict(),
  z
    .object({
      backend: z.literal("desktop"),
      hostId: idSchema,
      instanceId: idSchema,
      tabId: idSchema.optional(),
    })
    .strict(),
]);
export const openSchema = z
  .object({
    threadId: idSchema,
    selection: selectionSchema,
    waitSeconds: z.number().int().min(0).max(60).optional(),
  })
  .strict();
export const ownedSchema = z
  .object({ threadId: idSchema, sessionId: sessionIdSchema })
  .strict();
export const runSchema = ownedSchema.extend({
  script: z.string().min(1).max(128_000),
  timeoutMs: z.number().int().min(1000).max(120_000).default(30_000),
});
export const screenshotSchema = ownedSchema.extend({
  page: z.string().min(1).max(120).default("main"),
});
export const imageSchema = z
  .object({
    path: z.string().min(1),
    mimeType: z.literal("image/jpeg"),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict();
export const outputSchema = z
  .object({
    text: z.string().max(160_000),
    images: z.array(imageSchema).max(4),
    exitCode: z.number().int(),
  })
  .strict();
export type RunOutput = z.infer<typeof outputSchema>;
export const previewFrameSchema = z
  .object({
    sequence: z.number().int().positive(),
    mimeType: z.literal("image/jpeg"),
    data: z.string().min(1).max(700_000),
    width: z.number().positive(),
    height: z.number().positive(),
    url: z.string().max(2_000),
    title: z.string().max(300),
  })
  .strict();
export type PreviewFrame = z.infer<typeof previewFrameSchema>;
export const previewSizeSchema = z.enum(["thumbnail", "full"]);
export type PreviewSize = z.infer<typeof previewSizeSchema>;
export const previewSchema = ownedSchema.extend({
  afterSequence: z.number().int().nonnegative().default(0),
  size: previewSizeSchema.default("thumbnail"),
});
export const previewOutputSchema = z
  .object({ session: sessionSchema, frame: previewFrameSchema.nullable() })
  .strict();
export type PreviewOutput = z.infer<typeof previewOutputSchema>;
const move = z
  .object({
    profile: profileName,
    confirm: profileName,
    action: z.enum(["archive", "restore"]),
  })
  .strict();
const target = z
  .object({ hostId: idSchema, profile: profileName, threadId: idSchema })
  .strict();
const inventory = z
  .object({
    archived: z.array(profileName).max(100).optional(),
    readiness: z.enum(["executable", "missing", "root"]).optional(),
    recent: z
      .array(
        z.object({
          time: z.number(),
          profile: profileName,
          action: z.string(),
          threadId: idSchema.optional(),
        }),
      )
      .max(10)
      .optional(),
    profiles: z
      .array(
        z
          .object({
            name: profileName,
            busy: z.boolean(),
            owner: idSchema.optional(),
            waiting: z.number().optional(),
            needsLogin: z.boolean().optional(),
            reservation: z
              .object({ threadId: idSchema, until: z.number() })
              .optional(),
          })
          .strict(),
      )
      .max(100),
    truncated: z.boolean(),
    display: z.boolean(),
  })
  .strict();
const machine = z.object({ hostId: idSchema, name: z.string() }).strict();
export const rpcContract = defineRpcContract({
  move: { input: move.extend({ hostId: idSchema }), output: z.null() },
  reserve: { input: target, output: z.object({ until: z.number() }) },
  reminder: { input: target.extend({ needed: z.boolean() }), output: z.null() },
  profiles: {
    input: z.object({ hostId: idSchema.optional() }).strict(),
    output: z
      .array(
        z.discriminatedUnion("status", [
          machine.extend({ status: z.literal("online"), ...inventory.shape }),
          machine.extend({ status: z.enum(["offline", "unavailable"]) }),
        ]),
      )
      .max(64),
  },
  login: {
    input: z.object({ hostId: idSchema, profile: profileName }).strict(),
    output: z
      .object({
        hostId: idSchema,
        profile: profileName,
        expiresAt: z.number().int(),
      })
      .strict(),
  },
  open: { input: openSchema, output: sessionSchema },
  list: {
    input: z.object({ threadId: idSchema }).strict(),
    output: z.array(sessionSchema).max(64),
  },
  run: { input: runSchema, output: outputSchema },
  pages: { input: ownedSchema, output: outputSchema },
  screenshot: { input: screenshotSchema, output: outputSchema },
  preview: { input: previewSchema, output: previewOutputSchema },
  stop: { input: ownedSchema, output: sessionSchema },
  close: { input: ownedSchema, output: sessionSchema },
});
export const runtimeStateSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("ready"),
      version: z.string(),
      source: z.enum(["release", "developer-artifact"]),
    })
    .strict(),
  z.object({ status: z.literal("installing"), detail: z.string() }).strict(),
]);
export type RuntimeState = z.infer<typeof runtimeStateSchema>;
export const hostContract = defineRpcContract({
  move: { input: move, output: z.null() },
  profiles: { input: z.object({}).strict(), output: inventory },
  login: {
    input: z.object({ profile: profileName }).strict(),
    output: z.object({ expiresAt: z.number().int() }).strict(),
  },
  prepare: { input: z.object({}).strict(), output: runtimeStateSchema },
  open: {
    input: z
      .object({
        sessionId: sessionIdSchema,
        connectionUrl: z.string().url().optional(),
        profile: profileName.optional(),
        expiresAt: z.number().int(),
        idleTimeoutMs: z.number().int().positive(),
      })
      .strict(),
    output: z.null(),
  },
  run: {
    input: z
      .object({
        sessionId: sessionIdSchema,
        script: z.string().min(1).max(128_000),
        timeoutMs: z.number().int().min(1000).max(120_000),
      })
      .strict(),
    output: outputSchema,
  },
  preview: {
    input: z
      .object({
        sessionId: sessionIdSchema,
        afterSequence: z.number().int().nonnegative(),
        waitMs: z.number().int().min(0).max(10_000),
        size: previewSizeSchema,
      })
      .strict(),
    output: z.object({ frame: previewFrameSchema.nullable() }).strict(),
  },
  close: {
    input: z.object({ sessionId: sessionIdSchema }).strict(),
    output: z.null(),
  },
});
