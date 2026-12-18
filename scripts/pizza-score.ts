import { readFileSync } from "node:fs";
import { accurate, evaluate } from "./pizza-evaluation";
import { cases } from "./pizza-menus";
const checked = new Set<string>();
const gate = process.argv.includes("--check");
for (const line of readFileSync(0, "utf8").split("\n").filter(Boolean)) {
  try {
    const result = evaluate(JSON.parse(line));
    console.log(JSON.stringify(result));
    if (gate) {
      checked.add(result.method + ":" + result.menu);
      if (result.method === "adaptive" && !accurate(result)) process.exitCode = 1;
    }
  } catch (e) {
    console.error("Invalid benchmark output", String(e));
    process.exitCode = 1;
  }
}

if (gate)
  for (const method of ["direct", "adaptive"])
    for (const menu of Object.keys(cases))
      if (!checked.has(method + ":" + menu)) {
        console.error("Missing benchmark result", method, menu);
        process.exitCode = 1;
      }
