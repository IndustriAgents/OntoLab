import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it("keeps the browser, shared code and server independent and rejects server runtime cycles", () => {
  const edges = new Map<string, string[]>();
  const errors: string[] = [];
  for (const root of ["shared", "server", "src"]) {
    for (const entry of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(entry) || /\.(test|d)\.ts$/.test(entry)) continue;
      const file = join(root, entry);
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
      const deps: string[] = [];
      edges.set(file, deps);
      function check(specifier: string, typeOnly: boolean) {
        if (!specifier.startsWith(".")) {
          if (root === "shared" && (specifier.startsWith("node:") || specifier === "react")) errors.push(file + " imports " + specifier);
          return;
        }
        const target = join(dirname(file), specifier);
        const area = relative(".", target).split(sep)[0];
        if (area !== root && area !== "shared") errors.push(file + " imports " + target);
        if (!typeOnly && root === "server" && area === "server") deps.push(target);
      }
      function visit(node: ts.Node) {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
          const bindings = clause?.namedBindings;
          const types = ts.isExportDeclaration(node)
            ? node.isTypeOnly
            : clause?.isTypeOnly ||
              (!clause?.name && bindings && ts.isNamedImports(bindings) && bindings.elements.every((e) => e.isTypeOnly));
          check(node.moduleSpecifier.text, !!types);
        }
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(node.arguments[0]))
          check(node.arguments[0].text, true);
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
  const done = new Set<string>();
  function visitDependency(file: string, chain: string[]) {
    if (done.has(file)) return;
    if (chain.includes(file)) {
      errors.push([...chain, file].join(" -> "));
      return;
    }
    for (const dep of edges.get(file) ?? []) visitDependency(dep, [...chain, file]);
    done.add(file);
  }
  for (const file of edges.keys()) visitDependency(file, []);
  expect(errors).toEqual([]);
});
