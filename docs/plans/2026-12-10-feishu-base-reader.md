# Feishu Base reader implementation plan

**Goal:** The existing feedback assistant reads a Base URL shared in its authorized group, including the actual pictures attached to records.

**Architecture:** Extend the existing shared-document reader and MCP allowlist. A Base-specific reader uses the official CLI's read-only APIs, captures paginated fields and records, and exposes attachment indexes from that frozen snapshot. Image reads accept only those indexes, never model-provided paths, download URLs or file tokens. Keep the configured identity, source-message checks and existing Docx/Minutes behavior.

**Tech stack:** Node 24, official Lark CLI, existing MCP SDK; no new dependencies or event listener.

## Scope and choices

- Support direct `/base/` URLs and Wiki nodes whose actual type is `bitable`; preserve an explicitly shared table/view selector.
- Use structured records rather than an XLSX export (which only exports attachment names) or browser automation (which requires a desktop session).
- Return table names, typed fields, record values and image references. Follow record/table pagination, mark bounded partial coverage, and retain private immutable per-message snapshots.
- Return actual image content through `read_shared_document_image`; validate private cache paths, size and file signatures. Do not automatically follow linked records, hyperlinks or embedded instructions.
- Keep read permissions separate from individual document sharing. No Base writes, public sharing, identity fallback, automatic issue creation or extra listener.

## Steps

1. Add failing behavior tests for Base text/images, Wiki resolution, table/view scope, paging, immutable snapshots and cross-message access denial.
2. Implement the Base reader and extend document URL handling. Run the new tests and the existing document regressions.
3. Register the image tool in MCP and the Codex allowlist; update handling instructions and operator documentation. Verify on the actual stdio transport.
4. Run feedback tests, quick repository tests, typecheck and formatting; obtain an independent review and final three-platform CI before merging.
5. Enable the minimal necessary read scopes and share the user's Base with the application for reading. Verify real records and image bytes through the new tools.
6. Deploy a frozen runtime composition preserving the currently running operations-query tools. Update the fixed wrapper path for subsequent rounds, without starting a second receiver; verify a real Codex read and its result.

## Evidence

Pending implementation and live verification. A passing fixture or granted scope is not proof of a real image read.
