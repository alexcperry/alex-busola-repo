# Busola deployment watch list

Date: 5 November 2026. Owner: root/deployment coordinator with router owner for contract reconciliation. Status: **four inherited test findings remain open**. The user requested these on the watch list while deployment proceeds; this document does not claim they are fixed or the complete offline suite is green.

Source evidence: SOURCE-ROUTER-AUDIT.md. Completed focused offline rerun: **4 tests run, 0 pass, 4 fail**, exit 1; same failures as the pre-v3.2 baseline. No repeated tests after that evidence. Both response tests used injected authorizer/fetcher fixtures and did not contact a provider.

| ID | Test and evidence | Current interpretation | Close when |
|---|---|---|---|
| ROUTER-01 | `scripts/test-harness.mjs:102` — route policy accepts the live snapshot shape; gateway_policy rejection. | Legacy fixture omits currently required localFallbackPolicy:last and compatFilterFailOpen:false. This test did not inspect live policy. | Router owner confirms the authoritative policy contract, updates the fixture and meaningful negative cases, and the focused test passes. |
| ROUTER-02 | `scripts/test-harness.mjs:136` — shipped allowlist build-format assertion rejects a full +union identity. | Bare-hash test regex conflicts with inherited full artifact identity handling. | Exact full identity and malformed/unknown rejection remain enforced, and the reconciled format test passes. |
| ROUTER-03 | `scripts/test-harness.mjs:177` — expected paid-provider-header rejection does not occur. | Inherited Busola client validates provider syntax; cost admission is owned centrally. No live billing behavior was tested. | Central per-connection cost/fallback guarantees are evidenced and the client contract/test is reconciled without weakening that boundary. |
| ROUTER-04 | `scripts/test-harness.mjs:201` — reasoning test fails at line 219 on cc versus claude. | Visible-content assertion already succeeds; current failure is provider alias expectation. | Canonical naming is reconciled and all content-filtering assertions pass. |

These are inherited router-contract/test findings, not new v3.2 regressions. Current source, candidate and BASELINE.json gateway adapter/allowlist hashes match exactly. Installed router BUILD_SHA is `b1f73d08+union-9ddebce0d7e8`, already present in the preserved allowlist; that entry does not independently prove current provider availability or cost qualification.

Recheck upon a router owner update to the adapter, allowlist, policy contract, test harness or active artifact identity, or a new concrete runtime failure. Use the bounded four-test command in SOURCE-ROUTER-AUDIT.md under the offline guard before any separately authorized live qualification. Do not repeatedly run unchanged tests or hide the failures. No scheduled monitor or background process was created; this is a durable watch list handed to root.
