<img src="apps/web/public/logo.svg" alt="" width="72">

# Merowl

[简体中文](README.md) · [Development guide](docs/development.md) · [GitHub pilot](docs/github-pilot.md) · [Roadmap](docs/roadmap.md)

Merowl is an open-source AI assistant for repository maintainers. It searches a specific commit, compares the implementation with confirmed project rules, and proposes fixes and tests with references you can inspect.

**Self-hosted development preview.** The current prerelease candidate is `0.1.0-alpha.2`. Local Git and read-only synchronization of public GitHub repositories have been tested. The pilot verified GitHub App installation, a single live ping and public source indexing. The [Issue center](docs/issue-center.md) supports investigation, drafts and manual review. A live Issue triggered synchronization, two-pass analysis and local review in the pilot. GitHub writes are disabled by default.

## Follow an investigation

Suppose a payment times out and the reserved inventory stays unavailable.

1. Select the affected snapshot and describe the expected behavior. Review the selected code and project rules, the model endpoint, and the estimated cost.
2. Once approved, the model proposes a hypothesis and requests a read-only search. The second pass produces a report with links to the original files and lines.
3. If the evidence does not cover asynchronous compensation, that question stays open. A maintainer can correct the report, confirm a rule, or export a development task bundle. A valid reference does not establish causality.

## Quick start

Use Node.js 22.13 or later (22 LTS recommended) and pnpm 10.28.2. From the repository root, install the locked dependencies.

```sh
pnpm install --frozen-lockfile
```

**Explore the interactive prototype.** Run `pnpm --filter @merowl/web dev` and open the [prototype](http://localhost:5173/prototype.html). It uses simulated data and needs no database or API key. Stop this server before starting the full application.

**Run the full application.** Provision a dedicated PostgreSQL 17 database, Redis 7, and Git. Set `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, `PGPASSWORD`, `REDIS_HOST`, `REDIS_PORT` and, if needed, `REDIS_PASSWORD`. Use `MEROWL_ORIGIN=http://localhost:5173` and `MEROWL_LOCAL_HTTP=1` for loopback development. The API and worker must share the database, Redis settings, and model encryption key.

```sh
pnpm init:local
psql -v ON_ERROR_STOP=1 -f deploy/001-probe.sql
pnpm db:migrate
pnpm dev
```

In another terminal with the same settings, run `pnpm dev:worker`. Open the [console](http://localhost:5173/) and create an administrator using the local `.secrets/setup-token`. There is no default password. The initialization script does not provision a native database or export shell variables.

To index a local repository, set `MEROWL_MOUNTS` to a JSON map of mount names to workspace IDs on both processes and set `MEROWL_MOUNT_ROOT` on the worker. See the [local Git guide](docs/local-git.md). A model is optional for indexing. For inference, [configure an OpenAI-compatible endpoint](docs/model-quickstart.md). The [Compose setup](docs/development.md) still needs an end-to-end container rehearsal.

## What works today

| Area | Capabilities |
| --- | --- |
| [Source browser](docs/code-browser.md) | Local Git and public GitHub snapshots, static parsing for Java, Kotlin, JavaScript, TypeScript, and Python |
| [Knowledge center](docs/project-knowledge.md) | Human review, stale rule detection, hybrid retrieval, [document import and batch extraction](docs/initialization.md) |
| [Issue investigation](docs/issue-analysis.md) | Two-pass analysis, code references, feedback, and a six-file task bundle |
| [Models and costs](docs/model-policy.md) | Multiple credentials, repository and task bindings, cumulative limits, and usage records |
| [Bots](docs/bot-guide.md) | Observation mode, prompt revisions, [event simulation, templates, and monitoring](docs/bot-operations.md) |

The initial sync reads a file manifest. Saving source requires separate confirmation. Review the endpoint, excerpts, and costs before authorizing inference. Keep secrets, personal data, and unauthorized code out of prompts and shared exports.

## Development and licensing

```sh
pnpm check:source
pnpm check
```

Use an isolated database for integration tests. See the [contribution rules](AGENTS.md), [architecture](docs/architecture.md), [quality guide](docs/quality/README.md), and [release plan](docs/first-release.md). Most engineering documentation is in Chinese.

Merowl's own code in this version is licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). Third-party components retain their own licenses. See [third-party notices](THIRD_PARTY_NOTICES.md). For modified network deployments, review section 13 and provide the Corresponding Source for the running version. Set `VITE_MEROWL_SOURCE_URL` before building to display the source link.
