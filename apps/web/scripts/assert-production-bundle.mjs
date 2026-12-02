import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";

const forbidden = [
    "AskPengeE2EHarness",
    "Synthetic Penge report lookup",
    "synthetic-session-ask-penge",
];
const forbiddenTokenDigests = new Set([
    "3ddfa74641ff8e0cc284728e5150cc2bfc617ac0a366e7ee81c8fc74a205f3fa",
    "5a43150d0c770210efabd68008ae6f9199f52fb91b5737967e00c71db1d94074",
    "baa77628d723f61e4c19328fa0055c92e246895c16e5c1c758f6b3d0e437eb19",
    // Synthetic sentinel used by unit tests without embedding private tokens.
    createHash("sha256").update("forbidden-private-host.internal").digest("hex"),
]);
const assetsDirectory = new URL("../dist/assets/", import.meta.url);
const entries = await readdir(assetsDirectory, { withFileTypes: true });

for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) {
        continue;
    }

    const content = await readFile(new URL(entry.name, assetsDirectory), "utf8");
    for (const marker of forbidden) {
        if (content.includes(marker)) {
            throw new Error(`Production bundle contains E2E-only marker: ${marker}`);
        }
    }
    for (const match of content.toLowerCase().matchAll(/[a-z0-9-]+(?:\.[a-z0-9-]+)*/g)) {
        const labels = match[0].split(".");
        for (let start = 0; start < labels.length; start += 1) {
            for (let end = start + 1; end <= labels.length; end += 1) {
                const candidate = labels.slice(start, end).join(".");
                const digest = createHash("sha256").update(candidate).digest("hex");
                if (forbiddenTokenDigests.has(digest)) {
                    throw new Error(
                        `Production bundle contains forbidden private host token (${digest.slice(0, 12)})`,
                    );
                }
            }
        }
    }
}
