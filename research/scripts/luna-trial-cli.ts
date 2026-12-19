import { extractionInstructions } from "../../server/cli/extractionContext.ts";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cliEnvironment, runCliProcess } from "../../server/cli/process.ts";
export const model = "gpt-5.6-luna";
export async function direct(input: string, { effort, timeoutMs = 300000 }: { effort?: "low"; timeoutMs?: number } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "domain-direct-"));
  try {
    const instructions = join(cwd, "instructions.md");
    writeFileSync(instructions, extractionInstructions);
    let text = "",
      usage: unknown;
    const flags = [
      ...(effort ? ['model_reasoning_effort="low"'] : []),
      'approval_policy="never"',
      "features.shell_tool=false",
      "model_instructions_file=" + JSON.stringify(instructions),
      "features.view_image=false",
      "features.image_generation=false",
      "features.skill_search=false",
      "project_doc_max_bytes=0",
      "agents.enabled=false",
      "features.multi_agent=false",
      "features.multi_agent_v2.enabled=false",
      "features.hooks=false",
      'web_search="disabled"',
    ];
    const result = await runCliProcess({
      binary: "codex",
      cwd,
      env: cliEnvironment(),
      input,
      args: [
        "exec",
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        ...flags.flatMap((f) => ["-c", f]),
        "--model",
        model,
        "-",
      ],
      signal: AbortSignal.timeout(timeoutMs),
      onEvent: (e) => {
        if (e.type === "error" || e.type === "turn.failed") console.error(e);
        const item = e.item as { type: string; text: string } | undefined;
        if (e.type === "item.completed" && item?.type === "agent_message") text = item.text;
        if (e.type === "turn.completed") usage = e.usage;
      },
    });
    if (result.code !== 0 || !usage) throw Error("Direct CLI did not complete");
    return { usage, text };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
