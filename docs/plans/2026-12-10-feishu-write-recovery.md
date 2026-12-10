# Feishu Issue write recovery

## Incident

Run 40058 read its Base and four images. It completed four of five action decisions, including Issues 457 and 458. The reimi POST had an unknown outcome, and the original CLI error was discarded. The one unresolved action made the wrapper emit `feedback_decision_missing` five times, suppressing a useful partial result.

## Implementation

1. Preserve bounded, redacted GitHub diagnostics: HTTP status, request ID, CLI exit/signal and error message. Distinguish explicit HTTP rejection from transport/response uncertainty.
2. Store creation attempts, exact approved drafts and failure facts in the existing private Inbox database, atomically with the creation claim. Keep existing intake, decisions, issue markers and card receipts.
3. Explicit rejections release the creation claim for a subsequent retry. Unknown outcomes only reconcile the same original action marker. Persisted blockers produce a truthful partial-result card instead of another full AI retry; undecided work without a recorded blocker still fails completion validation.
4. Provide an operator-only recovery entry, outside MCP. It checks the fixed repository's complete issue history back through the source message time. A matching marker is restored without a POST. A confirmed operator retry after a complete absence check is audited and uses the same original marker and draft.
5. Keep the current four completed decisions and sent cards. Recover only reimi, verify its GitHub result and original-group receipt, then give the bot a complete summary.

## Verification and rollout

- Write regression tests before implementation: retained/redacted error, safe retry after rejection, no duplicate POST after unknown outcome, current legacy recovery, incomplete readback refusing reset, and partial wrapper output without masking missing decisions.
- Run the feedback suite, quick repository suite, typecheck and formatting. Independently review the change.
- Merge after local validation under the user's explicit instruction not to wait for CI. Deploy a frozen runtime preserving the currently running Base/image and operations tools; do not add a receiver.
- Retain the failed request evidence. A fresh successful request cannot reconstruct the discarded original error.
