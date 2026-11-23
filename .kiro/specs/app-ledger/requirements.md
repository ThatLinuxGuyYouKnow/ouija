# Requirements: app-ledger (Zero-Trust Micro-Merchant Ledger)
1. Users SHALL create a local identity and name it.
2. Users SHALL record a `claim` (e.g. "I delivered 10 units, 5000") signed by them.
3. WHEN the counterparty acknowledges a claim THEN an `ack` entry referencing the claim id SHALL be appended by them.
4. Unacknowledged claims SHALL display as `pending`; acknowledged ones as `agreed`.
5. A disputed claim SHALL be recorded as a `dispute` entry; nothing is ever deleted.
6. Users SHALL sync by copying/pasting a token, and see a verification report (tamper/equivocation evidence).
7. After sync, each side SHALL append a checkpoint of the other's head.
8. The app SHALL work fully offline (PWA).
