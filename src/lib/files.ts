import { MAX_FILE_CHARS } from "../config";
import type { Attachment } from "../types";

const TEXT_EXT =
  /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|yaml|yml|toml|ini|log|html?|css|js|jsx|ts|tsx|py|java|kt|c|h|cpp|hpp|cs|go|rs|rb|php|swift|sh|bash|sql|r|lua|dart|vue|svelte|tex|srt|env)$/i;

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_EDGE = 1024;
const MAX_DATA_URL = 1_200_000;

export const ACCEPT = ".txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.log,.html,.css,.js,.ts,.tsx,.jsx,.py,.java,.c,.cpp,.cs,.go,.rs,.rb,.php,.swift,.sh,.sql,text/*,application/pdf";
export const ACCEPT_IMAGES = "image/*";

export class AttachmentError extends Error {}

/** Reads a file on this device. Images are resized here before anything is sent. */
export async function readAttachment(file: File): Promise<Attachment> {
  if (file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(file.name)) {
    return readImage(file);
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    return { name: file.name, kind: "unsupported" };
  }
  if (file.type.startsWith("text/") || TEXT_EXT.test(file.name) || file.type === "application/json") {
    const raw = await file.slice(0, 512 * 1024).text();
    const clean = raw.replace(/\r\n/g, "\n").replace(/\u0000/g, "").trim();
    const truncated = clean.length > MAX_FILE_CHARS || file.size > 512 * 1024;
    return { name: file.name, kind: "text", text: clean.slice(0, MAX_FILE_CHARS), truncated };
  }
  return { name: file.name, kind: "unsupported" };
}

async function readImage(file: File): Promise<Attachment> {
  if (file.size > MAX_IMAGE_BYTES) {
    throw new AttachmentError("That photo is too large. Try one under 25 MB.");
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new AttachmentError("That picture couldn't be read. Try a photo in a common format, like JPEG or PNG.");
  }
  try {
    const image = encode(bitmap, MAX_EDGE, [0.85, 0.75, 0.65, 0.55]);
    const thumb = encode(bitmap, 240, [0.7]);
    return { name: file.name || "photo.jpg", kind: "image", image, thumb };
  } finally {
    bitmap.close();
  }
}

function encode(bitmap: ImageBitmap, maxEdge: number, qualities: number[]): string {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new AttachmentError("That picture couldn't be read.");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let data = "";
  for (const quality of qualities) {
    data = canvas.toDataURL("image/jpeg", quality);
    if (data.length <= MAX_DATA_URL) return data;
  }
  if (!data.startsWith("data:image/jpeg")) {
    throw new AttachmentError("That picture couldn't be prepared. Try another one.");
  }
  return data;
}

export function attachmentNote(attachment: Attachment): string | null {
  if (attachment.kind === "image") return "This photo is sent encrypted, and is not stored.";
  if (attachment.kind === "unsupported") return "Shadow can read photos, text and code files. For a PDF, copy the text into a .txt file or paste it here.";
  if (attachment.truncated) return `Only the first ${MAX_FILE_CHARS.toLocaleString()} characters fit in Shadow's memory.`;
  return null;
}

export function imageDataUrl(attachment: Attachment | undefined): string | null {
  if (!attachment || attachment.kind !== "image") return null;
  const value = attachment.image || attachment.thumb;
  if (value && /^data:image\/(jpeg|png|webp);base64,/i.test(value)) return value;
  return null;
}
