#!/usr/bin/env node
/**
 * Download the browser weights Shadow serves from its own origin.
 * Re-running is safe: files whose sha256 already matches are left in place.
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");

const files = [
  {
    url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/config.json",
    dest: "public/models/base/config.json",
    sha256: "777e01f0fbb3346eb229cb6fb278ed6533c1e4dcb9ebf4bed0f6e94ef17fa1b5",
  },
  {
    url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/generation_config.json",
    dest: "public/models/base/generation_config.json",
    sha256: "f7e7ce458658b2d40d9eb213b91b77a8bf698845ab89360976722d7ac46928a3",
  },
  {
    url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/tokenizer_config.json",
    dest: "public/models/base/tokenizer_config.json",
    sha256: "6a14243f0ae04884e597b3f032c05e15de9f417318fdcac24ab4e2680e691430",
  },
  {
    url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/special_tokens_map.json",
    dest: "public/models/base/special_tokens_map.json",
    sha256: "76862e765266b85aa9459767e33cbaf13970f327a0e88d1c65846c2ddd3a1ecd",
  },
  {
    url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/tokenizer.json",
    dest: "public/models/base/tokenizer.json",
    sha256: "a8506e7111b80c6d8635951a02eab0f4e1a8e4e5772da83846579e97b16f61bf",
  },
  {
    url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/onnx/model_q4f16.onnx",
    dest: "public/models/base/onnx/model_q4f16.onnx",
    sha256: "b11c1dd99efd57e6c6e5bc4443a019931a5fbd5dd500d48644d8225f5ce0b2cb",
  },
  {
    url: "https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/config.json",
    dest: "public/models/fallback/config.json",
    sha256: "8eb740e8bbe4cff95ea7b4588d17a2432deb16e8075bc5828ff7ba9be94d982a",
  },
  {
    url: "https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/generation_config.json",
    dest: "public/models/fallback/generation_config.json",
    sha256: "87b916edaaab66b3899b9d0dd0752727dff6666686da0504d89ae0a6e055a013",
  },
  {
    url: "https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/tokenizer_config.json",
    dest: "public/models/fallback/tokenizer_config.json",
    sha256: "4ec77d44f62efeb38d7e044a1db318f6a939438425312dfa333b8382dbad98df",
  },
  {
    url: "https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/special_tokens_map.json",
    dest: "public/models/fallback/special_tokens_map.json",
    sha256: "2b7379f3ae813529281a5c602bc5a11c1d4e0a99107aaa597fe936c1e813ca52",
  },
  {
    url: "https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/tokenizer.json",
    dest: "public/models/fallback/tokenizer.json",
    sha256: "9ca9acddb6525a194ec8ac7a87f24fbba7232a9a15ffa1af0c1224fcd888e47c",
  },
  {
    url: "https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/onnx/model_int8.onnx",
    dest: "public/models/fallback/onnx/model_int8.onnx",
    sha256: "a7c33f9ef85d06734cc9d1f943f7e2ba57c77e769df727f4d3e217d9f672b0cc",
  },
];

async function sha256(file) {
  const hash = createHash("sha256");
  hash.update(await readFile(file));
  return hash.digest("hex");
}

async function download(url, dest) {
  const temporary = `${dest}.partial`;
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed ${response.status} ${url}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary));
  await rename(temporary, dest);
}

let failed = false;
for (const file of files) {
  const dest = path.join(root, file.dest);
  await mkdir(path.dirname(dest), { recursive: true });
  let have = false;
  try {
    await stat(dest);
    have = (await sha256(dest)) === file.sha256;
  } catch {
    have = false;
  }
  if (have) {
    console.log(`ok ${file.dest}`);
    continue;
  }
  if (checkOnly) {
    console.error(`missing or mismatched ${file.dest}`);
    failed = true;
    continue;
  }
  console.log(`fetch ${file.dest}`);
  await download(file.url, dest);
  const digest = await sha256(dest);
  if (digest !== file.sha256) {
    throw new Error(`Checksum mismatch for ${file.dest}: ${digest}`);
  }
  console.log(`ok ${file.dest}`);
}

if (failed) process.exit(1);
console.log("Model files match the pinned checksums.");
