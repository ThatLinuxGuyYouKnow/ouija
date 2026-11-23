# Requirements: app-incident (Air-Gapped Incident Chain-of-Custody)
1. Responders SHALL record actions (`observation`, `command`, `remediation`) with free-text and optional artifact hash.
2. Multiple responders' logs SHALL merge into one ordered, verified timeline.
3. Equivocation or tampering SHALL be shown prominently in the timeline.
4. Users SHALL export a postmortem report (Markdown) including every author, head hash and verification result.
5. Works as a CLI (record, sync via token files/stdin, report) with a small static HTML viewer.
