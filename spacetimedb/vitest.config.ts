import { defineConfig, type Plugin } from "vitest/config";
import { spacetimedbModuleTestPlugin } from "spacetimedb/server/test-utils/vitest";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";

// SDK 2.14.0 packages server and test-utils in separate bundles. Both embed
// Range; the harness's instanceof check can mistake a public Range for a
// scalar point lookup. Run both entrypoints from the SAME shipped SDK source
// graph in Vitest only, retaining the locked native portable datastore WASM.
// No production resolver changes, mock scans, duck-typing or weakened tests.
const require = createRequire(import.meta.url);
const testBundle = require.resolve("spacetimedb/server/test-utils");
const sdkRoot = resolve(dirname(testBundle), "../../..");
const version = JSON.parse(readFileSync(resolve(sdkRoot,"package.json"),"utf8")).version;
if (version !== "2.14.0") throw new Error("Review SDK source-alias workaround before upgrading from 2.14.0");
const serverSource = resolve(sdkRoot,"src/server/index.ts");
const harnessSource = resolve(sdkRoot,"src/server/test-utils/index.ts");
const wasmLoader = resolve(sdkRoot,"src/server/test-utils/default_wasm_runtime.ts");
const wasmArtifact = resolve(dirname(testBundle),"portable-datastore-wasm/spacetimedb_portable_datastore_wasm.cjs");
for (const file of [serverSource,harnessSource,wasmLoader,wasmArtifact])
  if (!existsSync(file)) throw new Error("Expected locked SDK source/artifact missing: "+file);

const packagedWasmLoader:Plugin = {
  name:"sea-siege-locked-sdk-wasm-artifact",
  enforce:"pre",
  transform(code,id) {
    if(id.split("?")[0]!.replaceAll("\\","/")!==wasmLoader.replaceAll("\\","/"))return null;
    const original="require('./portable-datastore-wasm/spacetimedb_portable_datastore_wasm.cjs')";
    if(code.split(original).length!==2)throw new Error("Locked SDK WASM loader changed; review test setup");
    return {code:code.replace(original,"require("+JSON.stringify(wasmArtifact)+")"),map:null};
  },
};

export default defineConfig({
  plugins: [spacetimedbModuleTestPlugin() as unknown as Plugin,packagedWasmLoader],
  resolve:{alias:[
    {find:/^spacetimedb\/server$/,replacement:serverSource},
    {find:/^spacetimedb\/server\/test-utils$/,replacement:harnessSource},
  ]},
  // Match upstream SDK tsconfig: declare fields before Object.seal(this).
  esbuild:{target:"esnext",tsconfigRaw:{compilerOptions:{useDefineForClassFields:true}}},
  test: { environment: "node" },
});
