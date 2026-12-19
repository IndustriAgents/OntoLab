# OntoLab application restructuring plan

**Implementation update** The application has been reorganized on `codex/ontolab-restructure`. The proposals and checklists below are the original planning record against `f22a772`. Links point to the current files. See the [developer guide](../../website/docs/developers/architecture.md) for current ownership.

The full Vitest suite ran at each phase. A moved test initially resolved its sample relative to the old folder depth. That path was corrected before the provider migration. The ordered route snapshot remained unchanged. The new dependency test checks relative imports between layers and static server cycles. The concurrent upload helper now checks the requested document after shared worker ticks. The original timing issue has not been deterministically reproduced.

The Linux desktop bundle retained the same graph evaluation fingerprint. An isolated local-store exercise created two committed revisions and an evaluation with the old code, started the evaluation with the new code and advanced it with the old code. Web, documentation, ontology, browser journeys, desktop and MCP checks ran on the integrated changes. External databases, real provider requests, signed installers and full downgrade coverage for all data types remain release checks.

**Decision** Keep one application, one Node backend and the existing desktop packaging. Organize application behavior by feature, give external services small explicit interfaces, and share browser-safe code across React and Node. Preserve the current entry points. The first implementation milestone ends after one route group has been extracted and verified.

## 1. What success means

A developer adding a provider can find its registration, request formatting and tests without editing extraction policy. A developer changing a project workflow can find its HTTP handler and business rules without touching desktop startup. A user can reopen an existing project, resume a run, retry an eligible comparison and export the same graph after upgrading. The previous application can read work saved by the new build.

Keep the application usable with **no OntoLab-AI checkout, no external data folder and no new service**. An eventual sibling AI repository can expose an optional versioned API. Training, the proposed question bank, a gateway, new engines, storage relocation and deployment changes are out of scope. Existing user profiles, database URLs, keys, settings and model caches stay where they are. Never move a user's working data into a Git checkout as part of this migration.

| Design considered                                                       | Benefit                                        | Cost and decision                                                                             |
| ----------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Rename and regroup folders in one change                                | Fast visual cleanup                            | Preserves dependency cycles, touches many consumers, makes regressions hard to bisect. Avoid. |
| Separate packages or independently deployed services now                | Independent release schedules                  | Introduces build, network, startup and offline failure modes without a present need. Defer.   |
| Feature modules and small integration boundaries inside the current app | Incremental adoption, same process and storage | Requires rules for import direction and ownership. Adopt and check them in CI.                |

## 2. What the code actually does

| Evidence at the inspected revision                                                                                                                                                                                                                          | Design consequence                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [app.ts](../../server/app.ts) contains 104 router registration calls and nine legacy table entries. Four existing registrars contain another 48 calls. These are source counts, not a complete list of exposed URLs.                                        | Reuse the registrar pattern. Compare the effective ordered routes, conditional handlers and legacy dispatch before moving anything.                                                        |
| [router.ts](../../server/router.ts) selects the first match, supports HEAD via GET and distinguishes unknown paths from wrong methods.                                                                                                                      | Preserve registration order, constraints, route flags, file responses, streams, cancellation and status codes.                                                                             |
| A static scan of relative TypeScript imports and re-exports found 100 non-test server files using `src/types` and 57 using `src/lib`. Some use both.                                                                                                        | Moving interfaces alone leaves runtime dependencies. Examples include ontology parsing, generation limits, evidence and archive constants. Inspect dynamic imports and scripts separately. |
| [projects.ts](../../server/modules/projects/projects.ts) imports document upload and revision creation. Both [documents.ts](../../server/modules/documents/documents.ts) and [revisions.ts](../../server/modules/revisions/revisions.ts) import project lookup and timestamp updates. | Break this runtime cycle with a small project access file before grouping these features.                                                                                                  |
| [providers.ts](../../server/integrations/llm/index.ts), [structured.ts](../../server/integrations/llm/structured.ts) and [graphchat/loop.ts](../../server/graphchat/loop.ts) dispatch by provider. They already share some transport code.                                                | Separate provider identity and transport from the three calling conventions. Preserve SDK-specific behavior and graph tool orchestration.                                                  |
| [evaluations.ts](../../server/modules/evaluation/evaluations.ts) fingerprints function source, including graph tool loops. A mismatch can return HTTP 409 on start or retry.                                                                                          | A file move, transpilation or bundle change can have user-visible effects. Verify saved comparisons across versions in the same distribution. Defer edits that alter the fingerprint.      |
| [autore.ts](../../server/modules/extraction/autore.ts) selects `direct`, `rhf` and `autore`. The [architecture guide](../../website/docs/developers/architecture.md) lists only two. [Engine tests](../../tests/extractionEngines.test.ts) exercise all three.        | Treat three as the baseline. Correct the documentation separately. Preserve the old direct-engine default and rejection of archived options.                                               |
| [serviceRoutes.ts](../../server/api/serviceRoutes.ts) exposes independent decision, embedding and lexical calls. [Decision extraction tests](../../tests/decisionExtraction.test.ts) also import archived research code.                                        | Preserve the standalone clients and route policies. Keep archived experiments out of production. Do not reconnect decision extraction implicitly.                                          |

### Baseline from this review

Node 22.22.0, lockfile installs in the application and website, temporary local test stores. No application source changes.

- TypeScript, ESLint, production web build including 39 documentation pages, and the ontology check passed.
- First Vitest run with four workers returned 1,161 passing, one failing and 13 skipped. The failure in `tests/buildPreparation.test.ts` was “Parse this document before experimenting with chunks.” The file passed alone and the next full run passed 1,162 with 13 skipped. A clean rerun does not resolve the intermittent failure.
- The test uploads two documents concurrently. [The test helper](../../tests/helpers.ts) awaits one worker tick before reading each document. [The worker](../../server/documentWorker.ts) shares an active tick across callers. Test whether a second upload can miss the pending-job snapshot. This is a hypothesis. Verify the interleaving before changing any code.
- Passed against the built app: 12 evidence journeys and the evidence smoke check, Pizza lifecycle and scale scripts, and five Excel journeys. The desktop build, Electron smoke and local MCP native smoke also passed on Linux with a virtual display and disposable profiles.
- Live provider inference, production user data, external graph databases, Postgres integration and signed installers were outside this baseline. Record the skipped test names and platform coverage when establishing the release baseline.

## 3. Target layout

Only create a folder when its first real file moves. Unlisted application and repository folders retain their paths.

```text
OntoLab/
├── src/                           React app, features, hooks, UI, browser API clients
├── shared/
│   ├── contracts/                 browser-safe records, request and result types
│   ├── ontology/                  shared parsing, validation and serialization
│   └── domain/                    pure calculations used by both runtimes
├── server/
│   ├── index.ts                   hosted startup
│   ├── app.ts                     createApp, transport policies, dispatch, static assets
│   ├── api/                       RouteCtx, ordered registration, legacy and service routes
│   ├── modules/
│   │   ├── projects/              project access, lifecycle, sample creation
│   │   ├── documents/             upload, parsing, chunking, saved variants
│   │   ├── revisions/             commits, history, diffs
│   │   ├── extraction/            engine selection, prompts, mapping, validation
│   │   ├── induction/             ontology generation and repair
│   │   ├── runs/                  orchestration, checkpoints, review transitions
│   │   ├── corpus/                planning, membership and updates
│   │   ├── evidence/              inspection, provenance and retrieval
│   │   └── ...                    evaluation, alignment, archives, other proven groups
│   ├── integrations/
│   │   └── llm/                   catalog, transport, adapters, structured calls
│   ├── decisions/                 System One connection, batching and queue
│   ├── ml/                        embeddings, NLI, tokenization and budgets
│   ├── graphchat/                 graph tools, execution, SPARQL and chat loop
│   ├── store/                     local and Postgres adapters, store types
│   ├── connections/               external graph connections, policy and secrets
│   ├── cli/                       local process invocation and access policy
│   ├── actions/                   application commands and workspace events
│   ├── desktop/                    embedded server setup
│   ├── mcp/                       local bridge and profile coordination
│   ├── worker.ts                  optional run advancement
│   └── documentWorker.ts          document processing
├── desktop/                       Electron main process
├── sidecar/                       Docling and reasoner runtimes
├── tests/                         cross-feature and HTTP suites
└── research/                      experiments, archived evaluations, design notes
```

A feature can start with one service file. Its `routes.ts` lives beside it when the endpoints are feature-specific. Cross-feature HTTP wiring lives in `server/api`. Keep the existing router, config, authentication, execution settings and HTTP primitives stable initially. Keep `server/services` during migration. Do not move unrelated files merely to empty it.

### Import and ownership rules

1. Browser code uses shared code and HTTP. Shared code imports other shared code and audited cross-runtime libraries. No React hooks, browser globals at module load, server modules, process settings, key material or filesystem dependencies in shared code.
2. HTTP handlers adapt requests and responses. Feature services accept the existing user-bound `ServiceCtx` and explicit inputs. Keep request limits, authorization and cancellation in the same execution order. Worker and MCP callers invoke the same business rules.
3. Feature code can use a documented entry point from another feature. A workflow coordinates multiple features when the reverse import would create a cycle. Keep the existing store interfaces and injected clock. Avoid a new dependency injection framework.
4. Integration code owns remote protocols, capabilities and transport. Prompts, extraction strategy, review rules and graph tool execution belong to the calling feature. Keep the existing `HttpError` translation until separately tested.
5. Check new import edges in CI. Initially record existing exceptions by source and target. Fail on new browser-to-server imports, server-to-UI imports, shared-to-application imports and runtime cycles. Check type imports separately, resolve extensionless paths and re-exports, and inspect dynamic imports, worker sources and package entry points. Reduce the exception list with each move.

## 4. Implementation sequence

Each numbered step can span several small pull requests. Every pull request must run independently. Stop a sequence at the first unexplained difference. Keep moves, changes to behavior and dependency upgrades in separate reviews.

### 0 — Establish a trustworthy baseline

- [ ] Pin the baseline commit and Node version. Record tool versions, test names, skips, build warnings and offline fixture settings. Repeat the checks against the current branch tip before beginning.
- [ ] Reproduce the concurrent upload failure with a controlled pause after a worker snapshot. Check document state and job ownership before preview. If the helper returns early, make it wait for the requested ID with bounded ticks and an explicit terminal failure. Test the production worker independently. If production is faulty, fix it in its own change. Avoid arbitrary sleeps or automatic retries that hide failures.
- [ ] Add a test-only route inventory by observing `Router.add` during app creation. Record ordered method, path, `llm`, `unlimited` and `abortOnClose`. Cover the legacy table, static and conditional routes separately with HTTP probes. Preserve the current order even where two groups share a prefix.
- [ ] Produce synthetic upgrade fixtures with the old build in an isolated profile. Include a document with variants, project revisions, a pending run, an eligible evaluation retry, a saved custom endpoint with fake credentials, a legacy corpus and a versioned archive. Keep real profiles and secrets out of fixtures.
- [ ] Capture deterministic request and result fixtures for the three engines, independent services, normal chat, structured output, graph tools and CLI. Use fake HTTP servers and local mock providers. Record actual call counts. Establish comparison rules before the first move.

**Exit** The concurrency case has a demonstrated explanation and repeatable test. Reference checks are green on two consecutive clean runs with the same expected skips. Reviewers can reproduce the baseline without remote inference.

### 1 — Prove the pattern on one small HTTP group

- [ ] First change after the baseline tests: extract only execution settings and saved model endpoint registrations into a registrar in `server/api/modelEndpoints.ts`. Import `RouteCtx` as a type initially. Call the registrar in the original slot after connection routes. Leave endpoint persistence and discovery untouched.
- [ ] Test create, list, update, discovery, deletion, validation failures, disabled mode, redaction and reopening saved settings. Compare the entire route inventory. Verify desktop and hosted startup still use the same endpoint state.
- [ ] Move `RouteCtx` into `api/context.ts` in a separate step, retaining a type re-export from `app.ts` while consumers migrate. Keep `createApp`, `defaultDist`, base path logic and legacy dispatch in place.

**Exit** No API, state or startup change. If this pilot exposes a hidden dependency, narrow the next change before repeating the pattern.

### 2 — Remove the project cycle

- [ ] Extract just `requireProject` and `touchProject` into `server/modules/projects/access.ts`. Keep user scoping, missing-project translation, timestamp updates and injected clock identical.
- [ ] Switch documents and revisions to import access directly. Re-export the same functions from the old projects file until the remaining callers move. Ensure the access file never imports the project workflow.
- [ ] Verify missing and foreign projects, sample creation, concurrent uploads, revision commits and conflicts, rollback and export. Re-run the dependency scan.

**Exit** The projects, documents and revisions cycle is gone without changing their public signatures or transaction boundaries.

### 3 — Introduce shared code in small slices

- [ ] Add `shared` to TypeScript inputs and shared tests to Vitest discovery and coverage. Verify ESLint settings, Vite, tsx, research scripts, website examples and Electron bundling. Confirm a deliberately selected shared test actually runs.
- [ ] Start with one leaf contract with no application imports. Then migrate a small pure calculation such as generation limits with its type dependencies. Use relative imports supported by existing tooling. Keep old paths as explicit re-exports during conversion.
- [ ] Move related records as coherent groups. Preserve runtime exports such as `ARCHIVE_VERSION`, `activeEvaluationStates` and `graphPageSize`. Separate UI-only navigation and formatting from reusable calculations. Never duplicate constants.
- [ ] Move the ontology library by dependency group after round-trip fixtures exist. Check Turtle and RDF output, SHACL validation, merge behavior, language tags, Unicode spans, blank nodes and worker loading. Leave UI-specific helpers in `src`.

**Exit** Each migrated group works from browser and Node, brings no server dependency into the web bundle and reduces the existing server-to-frontend import list.

### 4 — Consolidate LLM integration without changing outputs

Keep `listProviders`, `resolveModel`, `callProvider`, `callStructured` and the graph loop interface stable. Give callers separate operations for plain chat, structured generation and tool conversations. A provider can support a subset. Preserve the existing catalog IDs, display order, model defaults and unsupported-operation errors.

| Change order | Destination or action                                                                                                                   | Compatibility check                                                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4a           | Move provider error classes and shared JSON transport into `integrations/llm`. Re-export identical bindings from old paths.             | Error class identity, exact retry counts, cancellation, timeout source, response parsing, sanitized client errors.                                             |
| 4b           | Move catalog and model resolution. Keep CLI catalog and custom endpoint storage behind their existing accessors.                        | Hosted and local visibility, custom IDs, key handling, model discovery, context limits, chat-only restrictions.                                                |
| 4c           | Extract plain chat adapters by wire format, one family at a time. Start with mock, then OpenAI-compatible endpoints, Gemini and Claude. | Compare URL, headers using fake keys, request body, model, token fields and output. Preserve DeepSeek, Ollama and custom differences.                          |
| 4d           | Extract structured adapters with the same tests. Keep schema conversion, SDK use, usage accounting and truncation checks explicit.      | Compare fully assembled payload before inference, token budgets, reasoning flags, tool choice, invalid JSON, truncated output and cached usage.                |
| 4e           | Keep graph tool execution and round budgets in `graphchat`. Only share wire logic when prior saved comparisons still work.              | Same events, order, tool IDs, errors and round count. Start and retry an old comparison in hosted and bundled builds. If fingerprint changes, defer this move. |

Do not add another retry layer. Preserve the existing CLI subprocess policy, settings initialization and mock behavior. Keep one instance of mutable endpoint state, rate limits and asynchronous budget context. Tests that spy on a module must intercept the path actually called. Assert the spy was exercised in a positive control before relying on a “never called” assertion.

**Exit** All supported provider and operation pairs have unchanged fixture results. The application still starts offline. No real credentials enter the browser, fixtures or reports.

### 5 — Keep independent services independent

- [ ] Leave `server/decisions/client.ts` in place while there is one System One protocol. Separate its scheduler or protocol parser only when a specific change warrants it. Test availability probes, cache invalidation when settings change, connection identity, cancellation, concurrency and batch behavior.
- [ ] Keep `server/ml` together. Embeddings include local, provider and hash implementations. NLI includes local, provider and lexical behavior. Splitting them all into remote clients would obscure local fallback semantics. Verify model IDs, normalization, fallback behavior, token splitting and number-sensitive lexical results.
- [ ] Preserve authenticated service endpoints. Decision and embedding calls have an additional local-access check and LLM scheduling. Lexical scoring has different rules. Test invalid requests, unavailable backends, host restrictions and no project writes. Assert ordinary extraction never invokes these standalone routes implicitly.
- [ ] Keep Docling and the external reasoner in their present runtimes. Extract only the HTTP transport if mixed with feature policy. Preserve unavailable-service behavior, supported formats and configured URLs.

**Exit** No additional mandatory service, inference call, model download or background process on existing journeys.

### 6 — Move the remaining services and HTTP groups by feature

Use this order as a dependency guide. For each row, move the smallest coherent subset, update consumers, then extract the route blocks in their original positions. Use several registrars if a feature's routes are interleaved. Leave the existing corpus, evaluation and connection registrars in place until their feature moves.

| Order | Current files under `server/`                                                                            | Ownership and checks                                                                                                                                                                   |
| ----- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `services/projects.ts`, `reviewedSample.ts` and templates                                                | Projects, including dashboard counts, sample flags, template creation and isolation between users.                                                                                     |
| 2     | `services/documents.ts`, parsing, spreadsheet, XML and chunk helpers                                     | Documents, including duplicate handling, byte-for-byte downloads, processing retries, variants, offsets and provenance.                                                                |
| 3     | `services/revisions.ts`, ontology, archive and archiveV2                                                 | Separate revisions and archive groups. Check immutable history, revision conflicts, import limits, older archives and export round trips.                                              |
| 4     | Evidence inspector, retrieval, alignment and evaluation services                                         | Move one group at a time. Verify historical source links, retained snapshots, navigation and comparison eligibility. Leave fingerprinted graph functions untouched.                    |
| 5     | `extract.ts`, extraction prompts and schemas, `services/autore.ts`, `services/rhf.ts`, induction helpers | Extract engine selection from AutoRE only after characterization. Separate shared schema utilities from feature schemas. Preserve all three engine paths and induction repair.         |
| 6     | `services/runs.ts`, `services/corpora.ts`, review and proposal services                                  | Move orchestration last. Preserve lease acquisition, checkpoints, review transitions, per-engine caches, plan/update identity, pause, cancellation and restart.                        |
| 7     | Remaining legacy handlers, actions and stream routes                                                     | Preserve compatibility wrappers, authentication sequence, rate limits, SSE cleanup, disconnect behavior and action idempotency. Keep the desktop overrides and MCP entry point intact. |

**Exit** Each feature has an identifiable owner. New code can be placed without creating a generic utility folder. No production import reaches archived implementations. Keep a documented exception where moving a file carries more risk than benefit.

### 7 — Finish and verify a release candidate

- [ ] Search imports, re-exports, dynamic loads, mocks, script paths and documentation for every old path. Retire temporary exports individually once no caller needs them. Keep intentional public entry points.
- [ ] Update the developer architecture guide, feature map and contribution rules. Document how to add a provider, standalone service and feature. Keep the current frontend feature layout. Reorganize browser API helpers only if it resolves a concrete ownership issue.
- [ ] Build from a clean checkout and run the complete verification matrix. Rehearse upgrade and downgrade on disposable data. Keep the prior distributable available. Record results for each deployment target.

## 5. Verification and release policy

### Required comparisons

| Surface               | Evidence to collect before and after                                                                                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| HTTP                  | Ordered manifest plus representative success and failure requests. Check authentication, Host, Origin, base path, methods, path parameters, body limits, quota errors, status, content type, downloads, streams, cancellation and legacy handlers.                       |
| Extraction and corpus | For `direct`, `rhf` and `autore`, exercise stateless extraction, project runs and managed corpus updates. Compare plan keys, cache hits, calls, token accounting, evidence and output. Include missing engine, invalid engine, archived settings and unavailable AutoRE. |
| Persistence           | Old fixtures open on candidate, candidate saves reopen on old build. Check settings, revision IDs and content, graph membership, archive import, source bytes, pending jobs and evaluation retry. Verify both local and disposable Postgres stores.                      |
| Workers               | Advance with the extraction worker enabled and disabled. Reopen after interruption. Check document processing still runs independently, no duplicate work, expired lease recovery and safe shutdown.                                                                     |
| Web and desktop       | React routes and deep links, mounted SPA and local docs, offline startup, Electron profile isolation and relaunch, private session, CLI visibility, native dependencies, MCP action permissions and profile lock.                                                        |
| Performance           | Compare the same Pizza scale fixture for work count, inference calls, duration and heap on comparable hardware. Investigate sustained regressions against repeated baseline measurements. Preserve exact deterministic counts.                                           |

Normalize only known nondeterministic fields such as fresh IDs and timestamps when comparing separate runs. Preserve ID relationships and exact existing IDs on reopened fixtures. Compare graph semantics when serialization order is unspecified. Compare raw bytes for original file downloads. Never normalize away evidence offsets, errors, usage, engine fingerprints or stored keys used by caches.

### Commands

Use the repository's existing [CI workflow](../../.github/workflows/ci.yml) as the starting point. Install the lockfiles and browser runtime once per clean environment. Run the affected tests first, then the full checks for each change. Keep the CI dependency audit enabled.

```sh
npm ci
npm --prefix website ci
npx playwright install chromium

npm run check
npm run build
npx tsx scripts/ontology-check.ts

# Browser and local workflows, using disposable stores
npm run test:evidence:e2e
npx tsx scripts/pizza-e2e.ts
npx tsx scripts/pizza-scale.ts
npm run test:excel:e2e

# Desktop and MCP on a host with a display or virtual display
npm run desktop:test
npm run desktop:test:mcp
```

For offline runs leave `CORPUS_TEST_DATABASE_URL` unset. Keep browser scripts sequential because some rebuild `dist`. Run desktop scripts sequentially because both recreate `.desktop`. For changes to startup, imports, shared code or runtime dependencies, run the desktop checks before merging. Before release, test the packaged artifact on supported platforms, including native dependencies and embedded docs.

Use `npm run test:postgres` only with a disposable migrated database configured through `DATABASE_URL`. Run `npm run test:graph-connections` against isolated graph fixtures when connection behavior is touched. Record missing environments as unverified. Keep live provider tests separate from deterministic checks and use approved test credentials and budgets only.

### Stop and rollback

1. Block the change on a new failure, missing test, unexplained output difference, broken old fixture, extra inference call or lost authorization check. Keep old data readable throughout. Never update snapshots simply to pass a structural change.
2. Revert the smallest affected change and any dependent changes in reverse order. Restore the last verified build. No database migration or profile conversion is planned. If a change requires one, remove it from this sequence and design a separate compatibility release.
3. If persistence is suspect, pause writes and worker advancement, preserve a copy of the affected state, and test recovery against the copy. Avoid overwriting newer user work. Verify reopening, permissions, lease recovery, revision history and export before resuming.
4. For a fingerprint mismatch, keep the old graph implementation in place. Never bypass saved evaluation checks or rewrite stored fingerprints. Address evaluation versioning separately if needed.

### Review checklist for every pull request

- [ ] One concern, affected paths listed, old and new import paths documented.
- [ ] Baseline and candidate commands, results, skips and fixture comparisons attached.
- [ ] No changes to public API, saved formats, defaults, feature flags, dependencies or startup requirements.
- [ ] No new import cycle, accidental browser dependency, duplicate state or ineffective mock.
- [ ] Rollback commit or previous artifact identified. Relevant old data fixture opens both ways.

**First deliverable** A tests-only change covering the upload interleaving, route inventory and reference fixtures. The first production change is the model endpoint registrar. Do not start a repository-wide move until that pilot has demonstrated a reversible, behavior-preserving process.
