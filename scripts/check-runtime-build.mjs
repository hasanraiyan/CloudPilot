import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const diagnostics = {
  getCanonicalFileName: (name) => name,
  getCurrentDirectory: () => root,
  getNewLine: () => "\n",
};

function verify(name) {
  const configPath = fileURLToPath(new URL(`../packages/${name}/tsconfig.json`, import.meta.url));
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(config.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath));
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const errors = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  assert.equal(errors.length, 0, ts.formatDiagnosticsWithColorAndContext(errors, diagnostics));
  let checked = 0;
  const output = program.emit(undefined, (path, expected) => {
    if (!/\.js$|\.d\.ts$/.test(path)) return;
    const label = relative(root, path);
    let actual;
    try {
      actual = readFileSync(path, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") throw new Error(`Missing distribution artifact ${label}`);
      throw error;
    }
    if (actual.replaceAll("\r\n", "\n") !== expected.replaceAll("\r\n", "\n")) {
      throw new Error(`Stale distribution artifact ${label}`);
    }
    checked++;
  });
  assert.ok(!output.emitSkipped && checked > 0, `No ${name} runtime artifacts checked`);
  console.log(`PASS ${name} source-to-distribution parity (${checked} files)`);
}

for (const name of ["alerting", "metrics"]) verify(name);
