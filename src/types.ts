export type Role = "user" | "assistant";

export type ChatMessage = {
  id: string;
  role: Role;
  content: string;
  attachment?: Attachment;
  /** Privacy receipt for a reply written by Shadow Cloud. */
  receipt?: { sentBytes: number; receivedBytes: number; sample: string; server: string };
};

export type Attachment = {
  name: string;
  kind: "text" | "image" | "unsupported";
  /** Text read on this device, already cut to fit the model's context. */
  text?: string;
  truncated?: boolean;
  /** Small preview shown in the chat bubble. */
  thumb?: string;
  /** Compressed JPEG data URL sent with an encrypted request; not stored on the server. */
  image?: string;
};

export type ChatMeta = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
  ttlMs: number | null;
};

export type SecretPayload = {
  v: 1;
  title: string;
  messages: ChatMessage[];
};

export type StoredChat = {
  id: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
  ttlMs: number | null;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
};

export type VaultMeta = {
  salt: Uint8Array;
  iterations: number;
  iv: Uint8Array;
  verifier: ArrayBuffer;
};

export type NetAttempt = {
  kind: string;
  method: string;
  url: string;
  bytesSent: number;
  external: boolean;
  blocked: boolean;
  ok: boolean;
  status: number;
  error: string;
  ms: number;
};

export type NetState = {
  bytesSent: number;
  attempts: number;
  blocked: number;
  externalAttempts: number;
  externalBlocked: number;
  externalSucceeded: number;
  sameOrigin: number;
  modelDownloads?: number;
  /** Encrypted requests to the user's own Shadow Cloud server. */
  cloudRequests?: number;
  cloudBytes?: number;
  log: NetAttempt[];
};

export type LeakProbe = {
  kind: string;
  result: "blocked" | "succeeded" | "failed";
  detail: string;
};
