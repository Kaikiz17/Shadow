import { MAX_FILE_CHARS } from "../config";
import type { Attachment } from "../types";

const TEXT_EXT =
  /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|yaml|yml|toml|ini|log|html?|css|js|jsx|ts|tsx|py|java|kt|c|h|cpp|hpp|cs|go|rs|rb|php|swift|sh|bash|sql|r|lua|dart|vue|svelte|tex|srt|env)$/i;

export const ACCEPT = ".txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.log,.html,.css,.js,.ts,.tsx,.jsx,.py,.java,.c,.cpp,.cs,.go,.rs,.rb,.php,.swift,.sh,.sql,text/*,image/*,application/pdf";

/** Reads a file on this device. Nothing is uploaded anywhere. */
export async function readAttachment(file: File): Promise<Attachment> {
  if (file.type.startsWith("image/")) {
    return { name: file.name, kind: "image", thumb: await thumbnail(file).catch(() => undefined) };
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

async function thumbnail(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 240 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.7);
}

export function attachmentNote(attachment: Attachment): string | null {
  if (attachment.kind === "image") return "Pictures stay on this device. Shadow doesn't interpret images yet — describe it in a message and I can still help.";
  if (attachment.kind === "unsupported") return "Shadow can read text and code files. For a PDF, copy the text into a .txt file or paste it here.";
  if (attachment.truncated) return `Only the first ${MAX_FILE_CHARS.toLocaleString()} characters fit in Shadow's memory.`;
  return null;
}
