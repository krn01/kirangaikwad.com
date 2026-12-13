// Reads the persona instructions and bakes them into the worker source so the
// build fails loudly (naming voice/instructions.md) instead of minting
// sessions with empty or invented instructions.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// The persona instructions are operator-supplied at voice/instructions.md.
// Tests build against their own file via INSTRUCTIONS_FILE (relative to the
// worker/ directory or absolute).
const instructionsPath = process.env.INSTRUCTIONS_FILE
  ? isAbsolute(process.env.INSTRUCTIONS_FILE)
    ? process.env.INSTRUCTIONS_FILE
    : resolve(root, process.env.INSTRUCTIONS_FILE)
  : join(root, "..", "voice", "instructions.md");
const targetPath = join(root, "src", "instructions.generated.js");

let text;
try {
  text = readFileSync(instructionsPath, "utf8");
} catch (err) {
  console.error(
    `build: ${instructionsPath} is missing or unreadable: ` +
      (err.code === "ENOENT" ? "the file does not exist" : err.message)
  );
  process.exit(1);
}

if (text.trim().length === 0) {
  console.error(`build: ${instructionsPath} is empty; refusing to mint sessions without instructions`);
  process.exit(1);
}

// Trim so a file with surrounding whitespace (e.g. a trailing newline)
// bakes in exactly the persona text, matching what the test suite compares
// the minted session's instructions against.
text = text.trim();

// The spoken greeting is seeded into each GPT-Live session as a developer
// message so the assistant opens the conversation on its own. It is fixed
// product copy (not operator-supplied persona), so it is baked here too.
const greeting =
  "Greet the caller now in English with two short sentences. Introduce yourself as " +
  "the voice representative for Kiran Gaikwad and say you know his work from his " +
  "public resume and site. Then invite the caller to ask a question about his work. " +
  "After that, pause and listen. Do not answer any question yet.";
const liveInstructions =
  "Answer using only the public facts below. Delegate factual questions about Kiran to the configured Responses backend. If you do not know a fact, say so and suggest contacting Kiran at me@kirangaikwad.com. Never speak as Kiran.\n\n" +
  text;

writeFileSync(
  targetPath,
  "export const INSTRUCTIONS = " + JSON.stringify(liveInstructions) + ";\n" +
    "export const GREETING = " + JSON.stringify(greeting) + ";\n"
);
console.log("build: baked " + text.length + " chars of instructions into src/instructions.generated.js");
