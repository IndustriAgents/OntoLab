---
title: "Architecture"
description: "Understand the application and documentation deployment boundaries."
---

OntoLab is a React/Vite application with a Node HTTP backend. A production container serves the built SPA and API under a common mount prefix.

## Reviewed sample preview

Set `REVIEWED_SAMPLE=1` on the server to expose the Pizza example on Projects. The browser checks `features.reviewedSample` in the workspace configuration. The server independently checks the flag on creation. Unset it and restart to remove the entry and creation endpoint. Existing copies remain ordinary editable projects.

The server imports the bundled `samples/pizza-v1.json.gz` through the versioned archive importer. It allocates project, graph, revision, document, member and run identifiers in the current owner's store. Saved passages and completed extraction history travel with the graph. The example uses synthetic review decisions. Opening it does not start inference. A new extraction requires the user's choice of provider and model.

The dashboard retains the original project-only `documentCount`. A separate `graphDocumentCount` counts active source memberships across managed graphs, so a file used in two graphs counts once in each.

## Application layers

- **UI:** project workflows, specialist editors, evidence inspection and revision selection.
- **HTTP:** loopback server with Host and Origin checks. Desktop adds a per-launch session.
- **Services:** documents, requirements, induction, extraction, review, revisions, graph chat and validation.
- **Store:** local filesystem and Postgres adapters.
- **Optional sidecars:** Docling parsing and DL reasoning.

The backend holds provider credentials. Browser code uses session-bound requests rather than receiving those credentials. Graph chat uses the built-in SPARQL engine or a configured GraphDB backend.

## Persistence

The Postgres adapter keeps lossless project records, revision content, leases and uploaded bytes in a dedicated schema. Each owner operation uses a transaction-local identity and a non-owner role with row-level security. Immutable commits and leases use atomic database operations.

Background run advancement is optional. With the worker disabled, the browser drives bounded steps; checkpoints persist completed work.

## Documentation

`website/` contains a separate Docusaurus package. Its build produces HTML, browser assets and a local Pagefind index. The app bundles these at `/docs/`, including any configured application base path; desktop releases include the same files behind the existing private session. Documentation requests do not call model providers or query the project database. A separate public build uses a small Cloudflare Worker to serve `/ontolab/`.

Application code and docs are reviewed in the same repository. Their deployments are independent. Other products can publish their own documentation under more specific paths on the shared documentation hostname, using their own repositories and deployments.

See [deployment](./deployment.md) and [contributing](./contributing.md) for operational boundaries.

## Graph extraction and independent services

For existing ontologies the supported engine values are `direct` (default), `rhf` (Three-step LLM) and `autore`. Set `engine` on graph creation or in `PUT /api/projects/:pid/corpus/settings`. A one-time override must match on the plan and update requests. Project runs take `options.engine` and the stateless `POST /api/extract` takes `engine`. See [engine setup](../guides/extract-abox.md#choose-an-extraction-engine).

Use the following authenticated POST routes independently of any project. They return results directly and never write graph facts or run checkpoints.

| Route | Example JSON body | Result |
| --- | --- | --- |
| `/api/services/decision` | `{"state":"The valve is open.","question":"Is the valve open?"}` | System One binary response in `answers.answer.noul` and reported usage |
| `/api/services/embeddings` | `{"texts":["The valve is open."]}` | Configured model ID and normalized vectors |
| `/api/services/lexical` | `{"premise":"The valve is open.","hypothesis":"Valve open"}` | Lexical coverage score from 0 to 1 |

Decision and embedding calls require a local connection. Configure the decision client with `DECISION_BASE_URL`, `DECISION_MODEL` and optionally `DECISION_API_KEY`. The embedding service uses `EMBEDDINGS_BACKEND`. Lexical scoring runs without a model. A score measures text overlap and cannot establish factual accuracy.

## Where to make changes

- Keep browser components and HTTP clients under `src/`. Put cross-runtime records in `shared/contracts/`, pure calculations in `shared/domain/` and ontology algorithms in `shared/ontology/`.
- Add application behavior to its feature in `server/modules/`. Feature routes take a typed context from `server/api/context.ts`. Register them in order in `server/app.ts`. Review the route snapshot whenever the API changes.
- For an LLM provider, update the catalog, chat and structured operations under `server/integrations/llm/`. Check tool support separately in `server/graphchat/`. Changes to graph execution can invalidate saved evaluation fingerprints.
- Keep standalone services in `server/api/serviceRoutes.ts` with the appropriate access checks. Decision scheduling remains in `server/decisions/`. Local models and tokenization live in `server/ml/`.
- Keep user-bound persistence in `server/store/`. The shared service context and fingerprinted graph answer function remain under `server/services/`.
