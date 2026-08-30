# CLAUDE.md

Project instructions for AI coding assistants working in `bee-wasm-js`.

## What this is

An SDK for writing WebAssembly modules that run in bee's experimental compute
sandbox (`POST /@/{address}`). Two halves:

- **`assembly/`** — the guest library, shipped as AssemblyScript *source*. Guest
  modules import it as `"bee-wasm-js/assembly"` and compile to WASM with `asc`.
- **`src/`** — the host side, TypeScript compiled to `dist/`: the build wrapper,
  a module verifier, a local execution harness, an HTTP client, and the
  `bee-wasm` CLI.

`README.md` is the user-facing documentation and the main deliverable. Keep it
truthful: every command and byte count in it was verified by running it. If you
change behaviour, re-run the affected snippet before editing the prose.

## Ground rules

- **Never commit or push to git.** The repo has no commits yet; leave that to
  the user.
- **Runtime dependencies are `assemblyscript` and `@ethersphere/bee-js`, and
  nothing else.** Argument parsing is `node:util` `parseArgs`, module inspection
  is the built-in `WebAssembly` namespace, tests are `node --test`. Do not add a
  dependency without being asked explicitly.
- **This SDK does not define the ABI — bee does.** The result codes, budgets and
  import rules are mirrored from the bee repo. When they disagree, bee wins.
- Keep changes minimal and focused; match the surrounding style.

## Commands

```bash
npm install       # required after a fresh clone/move; node_modules is not tracked
npm run build     # tsc -> dist/
npm run typecheck # tsc --noEmit
npm run examples  # build the four examples with the SDK's own build pipeline
npm test          # builds examples, then node --test on test/*.test.ts
npm run clean
```

Node >= 22.18 is required: the tooling runs `.ts` files directly via native type
stripping, so `tsconfig.json` sets `erasableSyntaxOnly` and
`rewriteRelativeImportExtensions`. Relative imports must be written with the
`.ts` extension. The CLI runs from source the same way — `node src/cli.ts
<command>` needs no build; `node dist/cli.js` is the compiled path `bin` points
at.

`package.json` lists **`"bee-wasm-js": "file:."` as a devDependency**. It is not a
real dependency: it makes `npm install` create the `node_modules/bee-wasm-js`
symlink that `asc` resolves `"bee-wasm-js/assembly"` through when building the
examples. Without it every example build fails with `File
'~lib/bee-wasm-js/assembly.ts' not found`. Do not remove it.

## Layout

| path | what it holds |
|---|---|
| `assembly/abi.ts` | the seven `@external("swarm", …)` declarations, `Code` enum |
| `assembly/wasi.ts` | the minimal `wasi_snapshot_preview1` declarations the library uses |
| `assembly/io.ts` | `readInput`, `writeOutput`, and the CGI request accessors |
| `assembly/swarm.ts` | typed wrappers implementing the caller-provides-buffer protocol |
| `assembly/response.ts` | `setStatus`, `setHeader`, `setContentType`, `redirect` |
| `assembly/runtime.ts` | `abort`/`trace`/`seed` replacements, bound via `--use` |
| `src/types.ts` | constants mirrored from bee (codes, limits, statuses, the header lists) |
| `src/cgi.ts` | mirrors `executeEnv` from bee's `pkg/api/execute_env.go` |
| `src/verify.ts` | mirrors `checkImports` from bee's `pkg/compute/wazero.go` |
| `src/build.ts` | `asc` invocation, flag defaults, the `--use` fallback |
| `src/harness/` | WASI shim, `MemoryHost`, `runLocal`, `ResponseState` |
| `src/client.ts` | `BeeClient`: bee-js for `/bytes`, hand-rolled for `/@/…` |
| `src/cli.ts` | `bee-wasm build \| inspect \| run \| upload \| exec` |
| `examples/*/assembly/index.ts` | echo, transform, upload, nested, webpage |
| `.github/workflows/` | `test.yml` on every push and PR, `publish.yml` on a published release |

## Releasing

`publish.yml` fires on a **published GitHub release** and needs the `NPM_TOKEN`
secret (an npm automation token). It re-runs `typecheck` and `test`, writes the
version from the release tag into `package.json` (the tag, not the checked-in
`version`, is what gets published), and publishes with `--provenance`, which is
why the job grants `id-token: write` and why `package.json` carries a
`repository` field — npm rejects the attestation if it does not match the
building repo. A prerelease goes out under the `next` dist-tag.

After a successful publish the job re-applies that version on top of
`origin/master` and pushes it as `chore: release v<version>`, so the checked-in
`version` catches up on its own. This needs `contents: write` and a `master`
that accepts a push from `github-actions[bot]`.

`prepack` runs `npm run build`, so `dist/` is always compiled from the tag being
published rather than whatever happened to be on disk. To cut a release: tag
`v<version>` and publish the release on GitHub — bumping `version` by hand first
is optional.

## Toolchain gotchas

These were established empirically; changing them tends to break the build in
non-obvious ways.

- **Guest import path is `"bee-wasm-js/assembly"`, not `"bee-wasm-js"`.** `asc`
  resolves a bare specifier to `node_modules/<pkg>/<sub>.ts` and then
  `<sub>/index.ts`. There is no implicit `assembly/` folder the way there is in
  some AS projects.
- **`--use` needs the internal path form**, e.g.
  `--use abort=~lib/bee-wasm-js/assembly/runtime/abort`. The bare package form
  raises `AS111: Element not found`.
- **A module that never imports the library has nothing to bind those names
  to**, so all three `--use` flags fail. `build()` handles this with a two-pass
  fallback that retries with `--use abort= --use seed= --use trace=`, dropping
  the imports. Both paths are covered by tests; keep them that way.
- **`--runtime stub`** (bump allocator, no GC): modules are one-shot.
- **AssemblyScript has no exceptions.** A `throw` compiles to a trap. The guest
  API returns result objects instead; `unwrap()` traps deliberately, which is a
  clean `trap` verdict and rolls back any pending upload.
- The emitted import list must be exactly `wasi_snapshot_preview1.*` plus
  `swarm.*`, with memory defined and exported rather than imported. Anything
  else is `invalid-module` at the node. `src/verify.ts` catches this at build
  time; `@assemblyscript/wasi-shim` is deliberately not used (stale, and it
  widens the import surface).
- Unused `swarm` imports are tree-shaken, so each example imports only the host
  functions it actually calls.

## Harness caveats

`MemoryHost` reproduces bee's chunk *structure* (8-byte span, 4096-byte leaves,
128-reference intermediates) but addresses chunks with SHA-256, not BMT. Local
references are therefore not real Swarm references and will not resolve against
a node. Pass `new MemoryHost({ address })` to plug in a real hasher.

The harness mirrors the shared call/byte budgets, the depth limit, the
one-batch-per-execution rule and commit-on-success. It does not model network
latency or retrieval failures.

## Sources of truth in bee

When the ABI moves, read these (paths relative to the `bee` checkout, normally a
sibling of this directory):

| bee | what it defines |
|---|---|
| `pkg/compute/README.md` | the guest ABI, in prose |
| `pkg/compute/host.go` | host functions, result codes, budget arithmetic |
| `pkg/compute/limits.go` | default budgets (64 calls, 32 MiB, depth 4) |
| `pkg/compute/wazero.go` | import rules and run classification |
| `pkg/api/execute.go` | the endpoint, its headers, the response envelope |
| `pkg/api/host.go` | what a host call does to the node |
| `pkg/api/execute_env.go` | the CGI environment and the request-header allowlist |
| `pkg/api/router.go` | the two routes and how `PATH_INFO` is derived |

`src/types.ts` mirrors the constants, `src/verify.ts` the import rules,
`src/cgi.ts` the environment derivation, `src/harness/run.ts` the budget
accounting and the response-header caps.

**The swarm module has two halves.** The five data functions exist only when the
node has node access; `swarm_response_status` and `swarm_response_header` always
do, because shaping a response causes it no work. `verify.ts` and the harness both
fork on this, and `SWARM_EXPORTS` is the union of the two lists rather than a
single constant. A module that only sets a Content-Type must verify clean with
`hostAvailable: false` — there is a test for exactly that.

**`verify.ts` is stricter than bee in one place.** Bee does not require an
exported memory; `checkImports` rejects an *imported* one and nothing else. The
harness needs the export to read guest buffers, and a module without a memory
gets `INVALID` from every call that moves bytes, so the rule stays — but the
message says it is ours, not the ABI's. Do not "fix" it by claiming bee checks it.

## Testing

- `test/*.test.ts` use `node:test` and `node:assert/strict`, external to `src/`.
- `test/fixtures/*.ts` are deliberately malformed guests (bad import, no entry,
  trapping put, two batches, …). `test/helpers.ts` compiles them, including a
  `compileRaw` path that uses bare `asc` to produce modules the SDK's own build
  would reject.
- Add a fixture plus a test whenever you add a rejection rule to `verify.ts`.
- Nothing in the test suite talks to a network. Keep it that way.

## Response and request metadata

The response half returns codes rather than trapping, like everything else, and
the harness mirrors bee's **order of checks** as well as its outcomes: lengths
before any memory is read, then syntax, then the denylist, then the caps. A
module must get the same code locally and on a node, so `test/response.test.ts`
asserts the same numbers `pkg/compute/response_test.go` does. If you change one
side, change both.

Two invariants that are easy to break:

- the environment is an **ordered** list, not an object — a guest observes the
  order through `environ_get`, and bee fixes it deliberately.
- response metadata is attached only on `status === "ok"`, mirroring the
  commit-on-clean-run rule uploads already follow.

## Not yet verified

The SDK has never been run against a live bee node. The end-to-end path
(`bee-wasm upload` + `bee-wasm exec` against a node started with
`--wasm-execute-enable`) is untested, and `src/client.ts` is covered only by
tests that stub `globalThis.fetch`, which is what bee-js calls. Treat a
harness/node divergence as a harness bug.
