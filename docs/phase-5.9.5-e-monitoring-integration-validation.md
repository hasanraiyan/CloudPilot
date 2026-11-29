# Phase 5.9.5.E — Monitoring API security and integration validation

## Baseline and boundary

Validated commit `fc9d97bd8d8870d92326310301876b57d6f679e6` on the preserved `phase-5.9.5-d-platform-monitoring` worktree. Remote main matched that commit. The worktree was clean at preflight. Phase E adds only integration tests and documentation. Shared build outputs were read as installed dependencies and were not rewritten.

## Security and integration evidence

| Surface | Evidence |
| --- | --- |
| Mounted HTTP app | The production Express app and route registration, cookie parser, session hash and auth middleware, error handler, and both monitoring controllers ran on an ephemeral loopback port. Prisma delegate reads were fixtures and outbound metric transport was injected. The test blocked writes to the exercised delegates and unintended fetch destinations. |
| Session and deployment authorization | Missing, invalid, expired and revoked sessions were denied. Foreign and unknown deployments returned identical 404 responses. A forged workspace header did not choose workspace context. Membership loss and runtime supersession during retrieval suppressed output. Overview, verified memory and CPU history exercised real mounted routes. |
| Platform grants | Member, owner and administrator identities without an explicit grant were denied. Missing, malformed, oversized and non-regular file cases failed closed. An authorized identity reached all seven mounted groups. Grant removal or session expiry during retrieval prevented response release. File I/O errors also fail closed in source review. A separate OS permission-denial ACL fixture was not applied. |
| Isolation and bounds | Four simultaneous platform operations reached the upstream fixture, while the fifth returned `MONITORING_BUSY` before upstream. Unsupported platform selection of a deployment metric performed no upstream work. Regression fixtures cover disabled access, malformed filters, deadlines, range, point limits and response size. |
| Real Prometheus | A disposable Prometheus v3.13.5 instance used an ephemeral loopback port, synthetic local TSDB input and zero scrape targets. The real client checked all catalog expressions, vector and matrix payloads, non-finite values, idle zero, a raw 0.25 error ratio, the series cap, and missing recovery observations. Retained queue and PostgreSQL values disappeared at collection failure and expiry. Worker, health and recovery capability signals used observed fixture samples. |
| Real Docker lifecycle | A disposable collector and labelled Docker containers covered A → B → A slot reuse, collector restart, same-ID Docker restart, removal during collection, memory-limit absence and history isolation. Regression tests covered rejected foreign and stale observations, ordered identity segments, gaps, resets, and runtime supersession. Network rates stayed gated. |

The grant source is an administrator-configured absolute path, defaults to no grant and is independent of workspace roles. The grant list is bounded to 4 KiB and 100 lowercase user UUIDs. File contents and credentials are excluded from responses. Authorization rereads the file and checks the session before upstream access and again before release. Provisioning must keep the file and its containing directory writable only by the deployment administrator, and grants should be revoked by atomic replacement. Revocation cannot recall a response already released.

## Results and scope

The combined run reported 94 passes, one fixture failure, and zero skips. After reducing the synthetic 101-series seed to one sample per series to keep the Windows process arguments bounded, the two targeted integration tests both passed. Final effective coverage is 95 distinct passing tests, zero unresolved failures and zero skips, including 86 monitoring regressions, two new integration tests, six collector/history regressions and one Docker lifecycle test. The API TypeScript check ran with no emit.

Tests using real HTTP plus mocked persistence/transport do not establish production database connectivity. The live Prometheus and collector checks used disposable resources, separate from primary infrastructure. No runtime implementation changes were needed. Historical collector retention remains process-local, deployment network rates remain deferred, and Prometheus response times are evaluation timestamps. The frontend contract is in [the Phase 5.9.6 reference](phase-5.9.6-monitoring-frontend-contract.md).

## Protected environment and rollout

Before and after validation, protected listener PIDs and ports, CloudPilot Docker container IDs and states, and the four persistent volumes matched. The API listener remained PID 5916 and the worker PID 29868. The primary configuration still explicitly disables automatic recovery and leaves monitoring exposure flags at their disabled defaults. No primary checkout update, service restart, environment edit, shared rebuild, migration, production grant, commit or push occurred.

Phase 5.9.6 may implement against the authenticated contract after review. Primary activation is a separate approved rollout requiring an approved deploy, explicit monitoring flags, dedicated collector credentials for deployment observations and a protected grant file for platform access. No production activation is implied by this validation.
