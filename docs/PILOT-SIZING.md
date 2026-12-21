# Self-hosted pilot sizing worksheet

Use one copy per candidate size to record [acceptance gate 10](SUPPORTED-DEPLOYMENT.md#8-acceptance-gates).
Set the acceptance limits before testing. A clean install or a short burst does not qualify a
production size. This worksheet covers sizing only; it does not replace the other acceptance gates.

## 1. Environment and plan

- Product release/commit or artifact checksum, UTC run window, operator, and evidence references:
- Host shape, architecture, vCPU, RAM, Docker/Compose versions, and single-app topology:
- Storage class and performance settings; filesystem for checkout, Docker root, live data, and
  backup staging; initial free space at each location:
- Provider mode (simulated or approved real service), model/configuration, and known delay or
  rate-limit settings. Do not record credentials, prompts, user data, or identifiable payloads:
- Representative workload: concurrent sessions and arrival rate, sign-ins, chats by prompt
  size and expected outcome, attachment sizes/types and extraction volume, enabled detectors,
  retained data volume, and any overlapping maintenance:
- Agreed bounds: latency percentiles by flow, minimum completed throughput, maximum errors and
  timeouts, minimum free space and memory headroom, sustained-run duration, and stop conditions:

## 2. Capture results

Run on an authorized non-production system with representative synthetic data. Include steady
baseline, representative peak, and a sustained window long enough to expose relevant throttling
or pressure. Observe the system until deferred work or backlog settles. A sustained result is
inconclusive if relevant capacity limits were not exercised or observed.

| Window | UTC, duration, and active mix | Concurrency and request counts | Latency, throughput, and failures | CPU, RAM, and disk observations |
|---|---|---|---|---|
| Baseline | | | | |
| Representative peak | | | | |
| Sustained | | | | |
| Recovery after load | | | | |

- When available, record p95 separately for login, time to first user-visible feedback, and
  end-to-end completion. For provider-backed chat, report upstream timings separately where
  measurable; do not subtract unrelated aggregate percentiles. Split application and upstream
  errors or mark attribution unknown. Expected policy blocks are not infrastructure failures.
- Record CPU utilization and throttling or credits when applicable, peak memory, restarts or
  out-of-memory events, and minimum free space. For AWS burstable instances, use the
  [AWS recipe](cloud/aws.md#create-the-vm).
- Account for database and WAL/checkpoints, retained uploads and extracted data, temporary
  files, build/cache/logs, upgrade/restore headroom, and backup staging. Record both installation
  preflight readings even if they point to one filesystem; count that space only once in the
  capacity plan. Project growth against retention and record the alerts and owners.

## 3. Approve or retest

- Measured bottlenecks, limit breaches, missing observations, and planned corrections:
- Tested/approved envelope: instance or host class, CPU/RAM, storage, retention, traffic mix,
  and concurrency. Do not generalize beyond the measured workload:
- Decision (go, no-go, or retest), accountable approver, and UTC date:
- Outstanding sizing evidence: a simulated provider does not qualify real upstream latency,
  rate limits, or cost. Carry forward every relevant unverified or failed condition; do not
  mark this gate passed while required evidence is missing.
