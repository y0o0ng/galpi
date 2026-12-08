# XION R2 Storage Routing — Implementation Design

This is an implementation design subordinate to [the canonical R2 architecture](memory-architecture-design.md), especially §§42, 45–47, 50–51 and 54. It does not change semantic authority. The accepted choice is one **logical** EvidenceRef/address layer over existing owning stores (Option B); SQLite is the Phase-1 physical implementation of that layer, not a unified evidence ledger.

## Agreed formation front-end and storage flow — 2026-10-01

This records the end-to-end responsibility boundaries, not a claim that every stage is implemented. The canonical transition semantics remain in §§42.2–42.6; the family-specific v1 constraints below still apply.

```text
Local-memory / formation front-end

source episode
↓
Bundle Builder
    - candidate/topic discovery
    - source-grounded anchor selection
    - relevant evidence bundle selection
↓
Ambiguity / Escalation
    - can this visible bundle sufficiently determine the candidate's meaning?
    - CLEAR → next stage
    - ESCALATE → stronger path / unresolved
↓
Durability
    - is this a candidate worth remembering long-term?
    - WRITE candidate / NO_WRITE
↓
Extractor
    - source-grounded structured representation
↓
accepted structured candidate
    - semantic family
    - subject
    - attribute / relation
    - value
    - source refs

────────── R2 LTM storage boundary ──────────
↓
Storage Router
    - EvidenceRef binding
    - semantic-family handler dispatch
↓
Target Lookup
    - does the same state identity already exist?
    - NEW / no target → initial formation evaluation
↓
Build Replay Package
    - new evidence
    - current state
    - original support
    - relevant history
    - counterevidence / exceptions
    - assumptions, where applicable
↓
Change Classification
    - EXPANSION
    - WORLD_UPDATE
    - CORRECTION
    - ADDITIONAL_CONTEXT
    - CONTRADICTION
    - TEMPORAL_SCOPE_CHANGE
    - INTERPRETATION_REVISION
    - AMBIGUOUS / UNRESOLVED
↓
Propose Transition
    - NO_CHANGE
    - CREATE
    - EXPAND
    - SUPERSEDE
    - REVISE
    - FORK / KEEP_AMBIGUOUS
    - INVALIDATE
↓
Domain-specific validation
↓
atomic commit
    - derived state
    - derivation / dependency provenance
```

Front-end ambiguity concerns whether the source/bundle determines the candidate's meaning; change classification concerns that structured candidate's relationship to an existing derived state. `WRITE` admits a candidate to durable formation evaluation, not state-mutation authority. `NEW / no target` is a lookup outcome, not an additional change class or automatic CREATE; justified initial formation uses `changeClass = null` under the existing General Fact contract.

The front-end stages are not implemented by the manual candidate-input UI. The current General Fact storage path supports only the executable transitions documented below, with separate owner HUMAN semantic approval before atomic commit. This flow does not open arbitrary subjects, attributes/relations, assumptions or unsupported transitions in v1, and does not connect production ingress.

### Agreed development execution boundary — 2026-10-03

Design outside-in: the existing pipeline's processing order is not the order in
which this track must implement its components. Ambiguity inference belongs to
the separate local-memory track. Preserve the existing Builder contracts and
storage implementation; first establish their outer execution boundary.

The owner accepted **one explicit source episode in → per-bundle processing
results out**. Each result keeps the same bundle identity, anchor and original
evidence references throughout the run. The result explains where processing
stopped and why, rather than returning only whole-run success/failure:

| Outcome | Retained information |
| --- | --- |
| Meaning judgment deferred | Original bundle and deferral reason |
| NO_WRITE | Original bundle and durability reason |
| Extraction deferred | Original bundle and representation-deferral reason; no candidate |
| Processing error | Original bundle and failed stage |
| Storage review prepared | Original bundle, extracted candidate and existing review identity |

These are execution outcomes, not new Derived-State statuses or semantic labels.
The first development connection ends at HUMAN review preparation; actual state
mutation continues to require the existing approval path. The initial agreement
was an outer contract only; the development runner below now implements its wiring
with explicit callbacks and synthetic connection tests. Internal model design,
new families and production integration remain separate work; no additional model
call is authorized by this design step.

### Agreed stage inputs and advisory durability reason — 2026-10-03

Stage execution order does not imply forwarding every preceding judgment to the
next model. The runner retains each result against the unchanged bundle identity,
anchor and source references, and uses gate outcomes to control progression.

| Stage | Judgment input | Output responsibility |
| --- | --- | --- |
| Ambiguity | Anchor and evidence bundle | CLEAR / ESCALATE and reason |
| Durability | The same anchor and evidence bundle, without the Ambiguity judgment/reason | WRITE / NO_WRITE and a short durability reason |
| Extractor | The same anchor and evidence bundle, plus the WRITE durability reason | Source-grounded structured representation of that one target |

The durability reason is advisory context for extraction, not source evidence or
authority to broaden the anchor. Every extracted claim must remain supported by
the original bundle; source references point to original evidence, never to the
durability explanation. Durability does not produce the extracted claim or choose
its semantic family/attribute. Conditions and uncertainty belonging to the target
must survive extraction even if the advisory reason misstates or omits them.

This is an accepted interface design, not an implementation or measured quality
improvement. An explanation may help preserve relevant conditions, but may also
propagate an upstream interpretation error; its performance benefit remains
unverified. Ambiguity, Durability and Extractor remain unimplemented here.

### Agreed extraction success / deferral boundary — 2026-10-03

After CLEAR and WRITE, extraction has two semantic outcomes:

- Success: one structured candidate faithfully representing the anchor, with
  original source references and the target's conditions/uncertainty preserved.
- Deferral: no candidate, with a specific reason why faithful representation
  could not be produced within the supported extraction contract. Retain the
  original bundle, anchor and evidence references for review.

Extraction deferral is not NO_WRITE and does not overturn the earlier judgments.
Do not force an unsupported target into an unrelated registered family/attribute
or omit material conditions merely to produce a valid candidate. A malformed
response or execution failure remains a processing error, not a semantic deferral.
Success does not authorize state mutation or bypass Router/transition validation
and HUMAN review. The development callback shape is specified below; this
agreement adds no family, storage schema or model call.

### Agreed direction for attribute proposals — 2026-10-03

New attribute creation belongs to a separate proposal/review path, not inline
runtime invention by the Extractor. Preserve an unsupported bundle as deferred;
a future proposal path checks existing attributes for overlap and presents the
proposed meaning, value shape and need to the owner through a notification/review
flow. Initial authority is HUMAN approval, modification, hold or rejection.
After a definition is supported and registered, the original bundle can be
extracted again. Attribute approval is not approval to store an individual fact.

Not every representation failure is a missing attribute: unsupported cardinality,
conditional structure or semantic family requires its own implementation design,
not a new name that bypasses existing constraints. Current developer-registered
attributes remain the executable contract. Model-assisted registration and its
notification UI are future work; later automation requires a separate decision
based on observed proposal/review quality. No automatic registration, semantic
family expansion or notification implementation is adopted by this direction.

### Agreed extraction output / source binding responsibility — 2026-10-03

Successful extraction reuses the existing candidate-v1 Router shape rather than
introducing a second storage ingress. The model returns the semantic family,
family-specific payload and the IDs of evidence it used from the supplied bundle.
Code verifies those IDs against that bundle and maps them to owning-source
addresses to construct `sources`; the model does not invent database addresses or
EvidenceRef IDs. The runner preserves the original bundle identity and anchor
outside the fixed candidate shape. EvidenceRef registration remains the Router's
responsibility.

The initial supported payload remains `general_fact` with `subject: USER`,
`attributeKey: primary_laptop` and the existing string/no-replacement-null value
contract. Deferral produces no candidate and retains its reason; a missing
attribute may later enter the separate proposal path above. Structural and
source-ID validation does not establish semantic faithfulness. This records the
accepted division of responsibility; the outer runner below implements the
connection, while the three semantic-stage model adapters remain unimplemented.

### Development formation runner — 2026-10-03

`lib/memory-storage/formation-runner.js` exports
`runFormationEpisode(episode, { selectBundles, assessAmbiguity, assessDurability,
extractCandidate, prepareReview })`. Every callback is explicitly supplied by
trusted development code; there is no default model, CLI, provider, retry,
production connection or automatic approval. It reuses `discoverEvidenceBundles`
and the existing Router candidate validator. The review callback is the existing
Router composed with `createGeneralFactReviewHandler`, not the committing handler.

The runner snapshots the explicit episode, selects bundles once, then processes
each bundle sequentially. Each semantic callback receives a fresh copy of
`{ bundle, evidence }`; evidence contains only selected source turns with IDs,
roles, text and source timestamps. Extraction alone additionally receives
`durabilityReason`. Previous decisions/reasons remain in the returned execution
record and are not otherwise forwarded into judgment inputs.

- Ambiguity returns exactly `{ disposition: CLEAR | ESCALATE, reason }`.
- Durability returns exactly `{ disposition: WRITE | NO_WRITE, reason }`.
- Extraction returns `{ disposition: EXTRACTED, semanticFamily, payload,
  evidenceTurnIds }` or `{ disposition: DEFERRED, reason }`.

These callbacks return objects; future model adapters must parse their own
responses. Unknown/additional fields, empty reasons, malformed candidates and
empty/duplicate/out-of-bundle evidence IDs fail closed. The code derives source
addresses in original source order, never accepts model-supplied addresses, and
passes a separate candidate copy to review preparation. Original bundle/span
identity remains outside the fixed Router candidate shape. Owning-source and
family validation remain in the existing storage modules; no semantic correctness
is inferred from the structural checks.

Per-bundle outcomes are `MEANING_DEFERRED`, `NO_WRITE`, `EXTRACTION_DEFERRED`,
`REVIEW_PREPARED` or `PROCESSING_ERROR` with the failed stage. The existing
handler's idempotent return for an already HUMAN-committed candidate is reported
as `ALREADY_COMMITTED`, not as a new commit or review. A stopped bundle does not
stop unrelated bundles, and no callback is retried. Invalid source/configuration
or failed discovery rejects the episode before downstream stages; zero bundles
returns zero results, not NO_WRITE. Exceptions are sanitized rather than copying
provider/private error bodies into results. The report is returned in memory and
contains private source/candidate material; it is not a public artifact or durable
resume journal. The Builder's `NOT_VALIDATED` completeness marker is preserved;
this connection does not replace the separate bundle audit or create an audit gate.

Validation uses synthetic stage judgments and an in-memory SQLite development
database with existing migrations explicitly applied. The existing Router/review
path creates a pending HUMAN review, leaves messages and derived state unchanged,
and only an explicit synthetic approval in the test commits a fact. Tests also
cover gates, extraction deferral, error isolation, input-copy protection, selected
source binding, idempotent prior commits and malformed callback outputs. No real
HUMAN judgment, external/model call, Pi access, schema change or production write
occurs. The three semantic-stage implementations and attribute proposal workflow
remain future work.

Validation at baseline `80e7210e3cce89d7667e2ffb7f6355d375886578`: new runner
tests **6/6 PASS**; focused Builder/storage/proposer/review tests **163/163 PASS**.
`npm test -- --test-concurrency=2`: **1,989 PASS / 2 FAIL / 3 SKIP** (1,994 tests).
The failures are the existing theme assertions at
`test/assistant-task-ui.test.js:219` and `:312`; that test and its `public/app.js`
and `public/style.css` inputs are byte-identical to the baseline. No UI fix is
included. `git diff --check` and AGENTS/CLAUDE body equality pass. These are local
mechanical tests with synthetic judgments, not a semantic model evaluation.

## Formation loop step 1 — anchor discovery with fixed evidence windows — PREREGISTERED 2026-10-30

Owner decision (2026-10-30): before any further policy research, run one thin
formation loop end to end on cloud models — (1) anchor discovery with fixed
evidence windows, (2) Luna Ambiguity / Durability / Extractor adapters plus 5–10
developer-registered attributes, (3) reading approved states into the chat
`<memory>` block. This section preregisters step 1 only. The minimal-bundle
evidence selection came from the local-model study; on a cloud path, generous
evidence removes the observed missing-antecedent failures, so the model now
finds anchors only and code attaches evidence. Existing evidence-selection and
audit code stay as they are; this path does not call them.

**Episodes (mechanical, no hand-picking).** Source: a read-only copy of the Pi
DB in a private 0700 directory outside the repository. Session `shared-main`,
messages created 2026-08-01 00:00 to 2026-10-30 00:00 KST. An episode is a
maximal run of consecutive messages with no gap of 30 minutes or more; keep
episodes of 6–24 messages; drop any overlapping message IDs 1684–1707 (earlier
probes). Order the rest by `sha256("formation-loop-step1-v1\0" + firstId + "\0" +
lastId)` and take the first 15. The committed manifest holds only session, first
and last message IDs, message counts and source-copy SHA-256; episode text stays
private.

**Owner reference lists (blind, before any model call).** For each episode the
owner writes, in free text, the user states XION should remember — the user's
own state, stance, plan, preference, commitment, habit, situation or
relationship. These are recall references, not HUMAN gold or P1-B6 labels. The
list file is frozen by SHA-256 before discovery runs; the owner does not see
model output first.

**Change.** A new discovery prompt version returns anchors only
(`{"anchors":[{"turnId","text"}]}`, same user-centered target rules, same exact
unique-substring anchor rule). Evidence is attached by code: the whole episode
when it has 16 turns or fewer, otherwise the anchor turn ±4 turns clipped to the
episode. The resulting bundles use the existing `buildEvidenceBundles` shape, so
the formation runner accepts them unchanged.

**Run.** One Luna call per episode (`reasoning.effort` medium, no retries, the
existing development selector settings), inputs frozen before dispatch. No
storage commit, no downstream stage, no production write.

**Scoring (owner, private).** For each reference item: covered by which anchor,
or missed. For each anchor: about the user (IN) or not (OUT). A script computes
recall = covered items / items and out-of-scope = OUT anchors / anchors.
Duplicate or over-split anchors are reported, not gated.

**Gate.** PASS when recall ≥ 70% and out-of-scope ≤ 20%. On FAIL, one prompt
revision may be rerun on the same 15 episodes; a second FAIL returns the
discovery design to the owner. The fixed window is not tuned on this set.
Step 2 does not start before PASS. Nothing here opens production integration.

### Formation loop step 1 — result: PASS (2026-10-30)

Source: Pi online backup `galpi-20261030-1621-…` (raw `bc8c7435…`), copied to a
private 0700 directory; 15 episodes sampled by the preregistered rule
(`fixtures/memory-formation-step1-manifest.json`, IDs and hashes only). One Luna
call per episode (`gpt-6-luna`, medium, anchor-only prompt
`memory-anchor-discovery-user-state-v1`), no storage, no downstream stage.

| measure | value |
| --- | --- |
| reference items | 32 |
| covered | 30 — **recall 93.8%** |
| anchors | 73 |
| out of scope | 1 — **1.4%** |
| duplicate / over-split anchors (reported, not gated) | 6 |

**Deviations from the preregistration, all recorded here:**

- **Reference lists were drafted by the assistant**, not written blind by the
  owner: draft raw `8b6c48ef…`; the owner then removed 1 item, added 3 and
  rewrote 1 (frozen raw `089ad958…`, 32 items). The draft may favor what a model
  notices, so recall can be optimistic; one of the owner's three additions
  (a Zigbee interest) was missed.
- **Scoring was drafted by the assistant and reviewed by the owner unchanged**
  (raw `afdaeede…`).
- **Episode 10 was rerun once after a code fix.** The first call failed the whole
  episode with `ANCHOR_NOT_UNIQUE_IN_SOURCE` (one anchor string occurred twice in
  its turn; the response was not retained). `attachAnchorWindows` now drops only
  an anchor that cannot be located exactly once (or repeats) and reports it in
  `droppedAnchors`; the other 14 results are unaffected by the change. The failed
  attempt's records are kept; the rerun returned 4 anchors with none dropped.

**Observations.** Anchors are dense and almost all are user-centered. Many are
one-off operational commands (schedule and reminder requests, `등록해줄래?`) that
count as IN under the scope definition; filtering them is the Durability stage's
job, not discovery's. The two misses were a shared repository URL and an interest
voiced only as a question. Per the gate, step 2 may now be preregistered.

## Formation loop step 2 — Luna stages on SINGLE attributes — PREREGISTERED 2026-10-30

Owner decision (2026-10-30), option A: prove the loop on the existing
SINGLE-valued `general_fact` contract and let observed extraction deferrals pick
the first multi-valued family, instead of designing one now. Of step 1's 32
reference items only about two (major, primary laptop) fit SINGLE; projects,
interests, preferences, purchases and plans will mostly defer. That is the
expected result, not a failure. No new family, transition, table or migration.

**Change.**

- Three Luna adapters (`gpt-6-luna`, medium, structured output, one call each,
  no retry) for the existing runner callbacks, with the agreed inputs:
  Ambiguity sees anchor + evidence → CLEAR / ESCALATE + reason; Durability sees
  the same, not the Ambiguity result → WRITE / NO_WRITE + reason; Extractor sees
  the same plus the WRITE reason and the registered attribute list → EXTRACTED
  (`general_fact`, `USER`, attribute, string value, evidence turn IDs) or
  DEFERRED + reason. The existing Luna transition proposer prepares HUMAN review.
- Developer-registered SINGLE string attributes added beside `primary_laptop`:
  `academic_major` (the user's field of study), `affiliation` (the school or
  organization the user belongs to), `residence_area` (where the user currently
  lives), `primary_phone` (the phone the user identifies as their main one).

**Run.** The 73 step-1 anchors are reused, not rediscovered: each episode's
selector returns its frozen step-1 anchors and the fixed windows rebuild the same
bundles (bundle IDs must match). A writable development copy of the same Pi
backup in a private directory is the only database written; the source copy and
production are untouched. Every `REVIEW_PREPARED` candidate is reviewed by the
owner in the existing development review UI.

**Gate.** PASS when all of:

- zero `PROCESSING_ERROR`;
- Durability keeps ≥ 80% of the 30 keep-set anchors (those covering a step-1
  reference item) as WRITE — an anchor stopped by ESCALATE counts as not kept;
- Durability marks ≥ 5 of the 7 operational-set anchors (one-off reminder,
  registration and cancellation mechanics) as NO_WRITE.

Both sets were drafted by the assistant from anchor text before any stage ran,
excluding anchors in the keep set, and are frozen privately (raw `40dfee3e…`) for
owner review. ESCALATE rate, extraction success / deferral counts, grouped
deferral reasons and HUMAN approvals are reported without thresholds. On FAIL,
one prompt revision may rerun the same 73 anchors; a second FAIL returns to the
owner. Nothing here connects production or the chat read path (step 3).

### Formation loop step 2 — result: FAIL twice, returned to the owner (2026-10-30)

Both runs reused the 73 step-1 anchors (bundle IDs verified) on fresh
development DBs holding only `messages` and the LTM tables (a full Pi copy is
refused by the review DB guard; the first attempt stopped there before any call).

| run | keep WRITE | operational NO_WRITE | ESCALATE | NO_WRITE | extracted / deferred | errors |
| --- | --- | --- | --- | --- | --- | --- |
| r1 (preregistered prompts) | 23/30 (76.7%) | 5/7 | 0 | 15 | 1 / 57 | 0 |
| r2 (contract-revised prompts) | 19/27 (70.4%) | 7/7 | 3 | 35 | 1 / 34 | 0 |

**Between runs (recorded deviations).** The owner withdrew "schedules are
memory" under canonical §47.7 / RC36 / RC40 (operational commitments are owned by
the task store), so three schedule anchors left the keep set (30 → 27, set raw
`0e841e22…`). The single allowed revision rewrote all three prompts against the
contracts: Ambiguity now carries the user-centered and v4 CLEAR / ESCALATE rules;
Durability judges the anchor alone, treats NO_WRITE as keep-as-source-only and
leaves operational commitments to their owning store; Extractor preserves user
wording without normalization, defers rather than dropping conditions, ignores
assistant statements and may return a `null` retraction value as `general_fact`
v1 allows. The gate's fixed keep-set size was removed for the 27-item set.

**Reading.** The pipeline is mechanically sound: zero processing errors, plausible
ESCALATEs after the revision, the only extraction (`academic_major` = 기계공학부)
correct, a MacBook mention correctly not forced into `primary_laptop`. The r2
keep misses are mostly transient experiences the owner's references include but
the conservative contract wording excludes (pre-order worries, a color remark,
calluses, a watch language setting, a week of uptime), plus a news-interest
request read as an operational commitment owned by the news store and one
ESCALATE on a mixed question anchor. This is the open WRITE threshold (§50 B2),
not a model malfunction. Separately, Durability judged 35 anchors worth
remembering and SINGLE `general_fact` could hold one: the storage family, not
judgment quality, now bounds what the loop can remember.

## Formation loop step 2b — claim-set storage: project family and attribute cardinality — PREREGISTERED 2026-10-30

**Owner decisions (2026-10-30).** The write baseline stays conservative as in
step 2's revised Durability prompt (transient experiences remain source-only;
§50 B2 threshold settled for this loop, not for R3). Step 3 waits for a storage
family that can hold what Durability keeps.

**Contract basis.** A derived claim carries evidence, assumptions,
counterevidence, temporal / contextual scope and status, and one target may hold
1..N live claims without exclusivity (§44.2, §51.4); `EXPAND` is a first-class
transition (§42.4); history is preserved rather than flattened (SI-12); a
summary never replaces experience (SI-4); mutation is minimal and
provenance-scoped (SI-6); unsafe merges are worse than unresolved state (SI-9,
RC42–RC45); the v1 SINGLE restriction is an implementation choice, not an R2
rule (Phase 2 above). So every family is a target holding registered attributes
with declared cardinality plus claims that keep accumulating.

**Project family.** A project is the user's own multi-session undertaking —
building, researching, studying or preparing something. Schedules and
commitments stay with the task store (§47.7); interests and subscriptions are a
later family.

```text
Project (opaque project_id minted at CREATE; names are aliases derived from
         approved mentions, never identity)
├─ registered attributes, cardinality declared per attribute
│   └─ status: SINGLE current + history — PLANNED / ACTIVE / PAUSED / DONE / ABANDONED
└─ open claims 0..N: user-grounded statements about the project, each with
    the user's wording, EvidenceRefs, optional time / condition scope and a
    lifecycle of CURRENT / HISTORICAL / CORRECTED / INVALIDATED
```

No sub-project relation in v1; nested undertakings are separate projects.

**Attribute cardinality for `general_fact`.** Each registered attribute declares
SINGLE (one current value plus history) or MULTI (0..N current values).
`primary_laptop`, `academic_major`, `residence_area` and `primary_phone` stay
SINGLE; `affiliation` becomes MULTI. Attribute-less claims about the user stay
unsupported — the router's no-generic-fallback rule holds, and new attributes
still enter through the proposal → HUMAN approval path.

**Transitions (§42.4), each scoped to one target or one claim.** CREATE (new
project with its first status or claim; first value of an attribute); EXPAND
(a new claim on an existing project, a new value on a MULTI attribute);
SUPERSEDE (WORLD_UPDATE: the earlier claim / value becomes valid history);
REVISE and INVALIDATE (CORRECTION); NO_CHANGE (a restatement, which adds no
independent support, §54.3); KEEP_AMBIGUOUS (target project or related claim
unclear — the candidate stays pending and nothing commits). FORK stays
unsupported. Every commit is owner-approved and atomic (SI-10).

**Responsibilities.** The Extractor turns one anchor into one candidate and does
not choose identity: project candidates are
`{ projectMention, kind: STATUS | CLAIM, status | claimText }` with the user's
wording. The storage-side Luna proposer sees the current projects (aliases,
status, current claims) or the attribute's current values plus the replay
package, and proposes target and transition, preferring KEEP_AMBIGUOUS over a
doubtful match.

**Storage.** New `memory_project_*` tables modelled on the General Fact tables,
plus the cardinality change, delivered as the first module migration under
`lib/memory-storage/` with its own version record, applied explicitly to
development DBs only (Future migration boundary above). The development review
UI shows the chosen target project and the claim it touches prominently.

**Evaluation.** 15 fresh episodes sampled by the step-1 rule with hash domain
`formation-loop-step2b-v1`, excluding every step-1 message, processed in
chronological order from an empty store so EXPAND has real targets. Anchor
discovery and the Ambiguity / Durability prompts are the frozen step-1 and
step-2 r2 versions; only the Extractor gains the new output kinds. Every prepared
project or MULTI review is decided by the owner, who tags each rejection
WRONG_TARGET, WRONG_CONTENT or OTHER.

**Gate.** PASS when both hold: zero WRONG_TARGET proposals (a merge into a
different project, or a claim attached to the wrong project); owner approval
≥ 70% of prepared project / MULTI reviews. Duplicate projects created for the
same undertaking are reported, not gated. One prompt revision may rerun the same
episodes on a fresh DB; a second FAIL returns to the owner. No production, Pi or
chat read-path change.

### Step 2b owner decisions during implementation (2026-10-30)

- **First status on an existing project is CREATE on that status slot**
  (`changeClass = null`), as the preregistration's "first value of an
  attribute" already says and as `general_fact` treats an empty slot; once the
  slot has a value, changes are SUPERSEDE / REVISE / INVALIDATE.
- **Reviews are prepared one candidate at a time.** Ambiguity, Durability and
  Extractor run for the whole episode up front (they do not read the store);
  target / transition proposal and review preparation happen per candidate,
  after the previous one is decided, against the updated state. Batch
  preparation would let every candidate of a multi-anchor episode see an empty
  store and propose NEW, and approving one would stale the rest; the approval
  boundary requires fresh review on a changed snapshot and SI-7 requires replay
  of the actual current state.

### Step 2b run 1 stopped at episode 10 — revision and amendment (2026-10-30)

**Observation.** Episodes 1–9 prepared no review (NO_WRITE or extraction
deferral, mostly interests with no family). Episode 10 is a conversation where
the user pasted a summary of the memory design: anchor discovery made one anchor
per document item, Durability kept them as project detail, and 20 project
candidates followed — `WORLD_UPDATE ≠ CORRECTION.`, `전부 rebuildable.` and so
on — with project names taken verbatim from local phrases (`현재 시온 기억
시스템`, `연구`, `Separate on write, associate on read 원칙`). The first review was
left undecided; that development DB is kept as a record and run 1 is not scored.

**Governing contracts (unchanged).** The unit is already fixed by
`Current independent-target granularity` and `Accepted development anchor
contract` item 1: anchor = adjudication target = storage target, one bundle
carries one target, and the Extractor changes representation, not identity or
scope. Anchor discovery must not pre-filter by storage value (item 8),
independently adjudicable user states get their own anchors even within one turn
(item 5), and a document the user wrote states the user's own decisions, so its
items can be legitimate targets. **Anchor discovery therefore stays exactly as
step 1 passed it;** the fix belongs to the later stages.

**The one allowed revision, applied to all 15 episodes on a fresh DB:**

- *Durability — write threshold (§50 B2, owner policy for this loop):* each
  anchor is still judged on its own. For a project, the user's goal, current
  stage, major decision or blocker is WRITE; fine-grained design or document
  items stay source-only (NO_WRITE, KEEP AS SOURCE ONLY per §52.6) and remain
  retrievable directly (§54.5).
- *Extractor:* one candidate per bundle, representing that bundle's anchor
  (`Agreed extraction success / deferral boundary`). `projectMention` is an
  expression that actually refers to the project in the bundle, verbatim, or
  null when none does — never composed (anchor contract item 2 applies the same
  no-invented-label rule to anchors).

**Design amendment — project display name.** Mentions stay aliases and never
decide identity (RC42). At CREATE the proposer selects a display name from an
expression present in the evidence, and the owner approves or edits it in the
review UI; an owner-edited name is a HUMAN-authored label. It lives on the
project target, is not a claim and is not used for matching; renaming later is
out of scope for v1. Delivered as module migration 2.

### Step 2b run 2 stopped at episode 11 — owner amendment and run 3 (2026-11-01)

**Observation (run 2, fresh DB, same 15 episodes, unscored).** Episodes 1–9
again prepared no review. Episode 10: 25 anchors → 13 NO_WRITE, 1 extraction
deferral, 11 project candidates → 1 APPROVE (CREATE `시온 기억 시스템`),
5 REJECT `WRONG_CONTENT`, 3 processing errors, 2 KEEP_AMBIGUOUS. Episode 11:
10 anchors → 2 NO_WRITE, 4 deferrals, 4 candidates → 1 APPROVE (CREATE of a
separate research project), 3 processing errors. `WRONG_TARGET` 0: every
proposal chose the right project, split the research idea from the memory
system and recognized a restatement.

**Processing errors are an implementation defect, not a policy result.** All
six stored proposals were mechanically rejected `INVALID_TRANSITION_TARGET`:
five were `EXPAND` with `ADDITIONAL_CONTEXT`, one was `NO_CHANGE` with a null
class. The validator pairs `EXPAND` with `EXPANSION` and requires a class for
every non-CREATE transition (and this document maps `ADDITIONAL_CONTEXT` to
`NO_CHANGE`), but the proposer instructions never stated the pairing. Six of
twelve proposals were lost to this, including a stage statement the owner would
have kept, so run 2 measured the defect rather than the loop.

**Write-threshold boundary found during review (§50 B2, owner policy).** The
owner rejected the design-principle candidates and confirmed the working
criterion: for a project, the user's *relation to the project* — goal, current
stage, a decision (the event of choosing), a blocker — is WRITE; the *content of
the project's artifacts* — structure, principles, rules, item descriptions of a
design, document or code — is source-only (NO_WRITE, KEEP AS SOURCE ONLY per
§52.6) even when the user wrote it, and stays directly retrievable (§54.5). The
earlier `주요 결정 / 세부 설계 항목` wording left principles readable as
decisions. The owner noted the details must still be knowable; that requirement
belongs to direct source retrieval in step 3, not to project claims.

**Owner amendment (a second revision, beyond the one preregistered).** Run 2 is
stopped and kept as a record, unscored. Two changes only, then the same 15
episodes on a fresh DB as run 3, with the unchanged gate:

- *Proposer:* state the change-class pairing — CREATE null, EXPAND EXPANSION,
  SUPERSEDE WORLD_UPDATE, REVISE / INVALIDATE CORRECTION, NO_CHANGE
  ADDITIONAL_CONTEXT, KEEP_AMBIGUOUS AMBIGUOUS / UNRESOLVED; a restatement or
  context that leaves existing claims unchanged is ADDITIONAL_CONTEXT /
  NO_CHANGE, only a separate new claim is EXPANSION / EXPAND. Validation is
  unchanged.
- *Durability:* the relation-vs-artifact-content criterion above replaces the
  earlier wording.

Not changed on purpose, to keep the effect attributable: anchor discovery, the
Extractor (it still writes stage statements as CLAIM with a null mention rather
than STATUS — observed, deferred), and the queue not advancing past a candidate
with no review (handled by running `next` by hand).

### Step 2b run 3 FAIL at episode 11 — identity signal amendment and run 4 (2026-11-01)

**Observation (run 3, fresh DB, same 15 episodes).** The relation-vs-content
threshold worked: episode 10 went 26 anchors → 22 NO_WRITE, 1 deferral,
3 candidates → 2 APPROVE (CREATE `시온 기억 시스템` with the home-lab decision;
first STATUS `PLANNED` on it via mention `연구`), 1 KEEP_AMBIGUOUS. The owner
called it the first result that felt right. Episode 11 (10 anchors → 3 NO_WRITE,
3 deferrals, 4 candidates) then broke identity: a separate research idea, which
run 2 had split into its own project, was proposed as EXPAND onto `시온 기억
시스템` "in the research context" — no expression in the new source referred to
that project; only the generic alias `연구` and being the sole project linked
them. The owner rejected it `WRONG_TARGET`; the next proposal repeated the same
target and was left undecided. **The gate's zero-WRONG_TARGET condition is
violated, so run 3 is FAIL**; the owner stopped it there rather than finish
episodes 12–15. The two runs choosing differently on the same question also show
the proposer's identity choice is unstable.

The Extractor additionally split one sentence, moving the research question into
`projectMention` and leaving a meaningless tail as `claimText`, and wrote a stage
statement as CLAIM after writing another as STATUS.

**Governing contracts.** RC42: identity is not decided by name strings. RC43: no
unsafe merge when the identity choice changes answers or downstream
contamination is plausible; assignment may stay unresolved. RC44 lists the
admissible identity signals — same event, temporal adjacency, explicit
descriptors, relationship cues, co-occurrence / provenance; topical similarity is
not among them. §42.2's specialization table gives identity resolution a stricter
fail-close gate because false merges are costly; a wrong split is repairable
(RC46). Extraction success is "one structured candidate faithfully representing
the anchor" (`Agreed extraction success / deferral boundary`).

**Owner amendment, applied to the same 15 episodes on a fresh DB as run 4, gate
unchanged:**

- *Proposer — identity signal:* attaching to an existing project (EXPAND,
  SUPERSEDE, REVISE, INVALIDATE, NO_CHANGE, an existing project's first STATUS)
  requires a positive signal in the new source or its conversation that it is the
  same undertaking — an explicit designation, the same event or continued work,
  co-occurring context. Topic similarity or a shared generic word (`연구`,
  `실험`) is not a signal. Without one: NEW if the source itself describes a
  distinct undertaking, otherwise KEEP_AMBIGUOUS. The rationale names the signal.
- *Extractor:* `projectMention` is only a name or designation of the undertaking,
  never claim content; `claimText` must carry the anchor's meaning on its own or
  the bundle is DEFERRED. An anchor that states the project's stage itself
  (not started, in progress, paused, finished, abandoned) is STATUS; anything
  else is CLAIM.
- *Runner (operational):* a candidate that ends without a review (processing
  error, KEEP_AMBIGUOUS) no longer stalls the queue; preparation continues to the
  next candidate. Still one proposal call per candidate, no retry.

Unchanged: anchor discovery, Durability (run 3 confirmed it), validation code and
the gate. Trade-off accepted: real continuations without a signal may now split
or stay pending; a wrong NEW is also rejected `WRONG_TARGET`, so the gate still
sees it.

### Step 2b run 4 FAIL — returned to the owner (2026-11-03)

All 15 episodes finished on a fresh DB: 74 anchors → 49 NO_WRITE, 11 deferrals,
14 candidates → 13 reviews + 1 KEEP_AMBIGUOUS, 0 processing errors. Transitions
6 CREATE, 6 EXPAND, 1 NO_CHANGE; 4 projects, no overlapping aliases. Owner: 11
APPROVE, 1 `WRONG_CONTENT`, 1 `WRONG_TARGET`. Approval 84.6% clears 70%, but **the
zero-WRONG_TARGET condition is violated, so run 4 is FAIL.** Run 3 and run 4 are
the two FAILs the gate allows, so this returns to the owner instead of another
automatic rerun. Private text and decisions stay in the owner-private run
directory.

*What the amendment fixed.* The research idea that broke run 3 was split into its
own project and no claim was attached across projects without a signal. The
relation-vs-content threshold held, and the queue no longer stalled.

*What failed.* In episode 15 a feature decision the user mentioned as made during
a larger renewal became a CLAIM on a new project named after that renewal. The
proposer took the mention as a signal: being done *during* an undertaking was read
as being *part of* it. The owner rejected it `WRONG_TARGET` under the existing
rule that a wrong NEW counts. This differs from run 3, which attached with no
signal at all. The anchor was the decision itself, so a project-only candidate
alone would not have prevented it.

*Other observations.*

- The Extractor paraphrased two claims so they read alone, against its "user's
  wording" instruction; the code does not check `claimText`. The owner approved
  both. No canonical contract sentence requires verbatim claims: SI-1/SI-3 guard
  integrity through preserved source and provenance, so verbatim is a development
  rule of this step.
- Two adjacent evaluations in one turn got opposite Durability answers (one
  NO_WRITE, one WRITE, then approved), so the threshold is still not fully stable.

*Open for the next preregistration — none adopted yet:*

1. A candidate that presents only a project, with no status or claim. Today CREATE
   requires a first status or claim; this is a v1 limit, not a canonical rule. Two
   options: a third candidate kind that leaves the status slot empty and displays
   `identified (date)` from the evidence turn's time (assistant's recommendation),
   or an `IDENTIFIED` status value (owner's alternative; simpler, but it mixes
   system knowledge with project stage and needs an exception for the first-status
   CREATE rule). Either way a stage stated in the source must still be written.
2. A rule separating "happened during an undertaking" from "part of it".
3. The claim wording rule: allow a self-contained sentence that keeps the anchor's
   meaning, with the source shown beside it at review.
4. How status expresses failure. The owner would have preferred a failed status
   for a project that collapsed; the enum has none, and `ABANDONED` would merge
   "tried and blocked" with "dropped".
5. Where a one-off achievement goes. One was held KEEP_AMBIGUOUS because nothing
   showed a multi-session undertaking, and no registered attribute fits it.

### Step 2b run 5 — project-only candidate and belonging rule (2026-11-03)

The owner authorized one more run after the second FAIL, on the same 15 episodes
with a fresh DB and an unchanged gate. Rule 2 below was written from episode 15,
so run 5 is a regression check, not evidence the rule generalizes. If it passes,
a fresh-episode confirmation is preregistered separately before step 3.

**Governing contracts.** Anchor = adjudication target = storage target: "Evidence
may mention other targets without authorizing their storage." RC44 lists
*candidate clustering* signals, so run 4's prompt overread them as proof of
belonging. RC43 lets an assignment stay unresolved. Project claims are 0..N.

- *Project-only candidate:* `kind: IDENTIFIED`, `projectMention` required, `status`
  and `claimText` null. Only for an anchor that designates the undertaking and
  states neither a stage nor another fact; those stay STATUS and CLAIM. New project
  → CREATE with no state row (so no migration); existing project → NO_CHANGE. A
  later first status (CREATE) or claim (EXPAND) follows the existing rules. Without
  evidence of a multi-session undertaking: KEEP_AMBIGUOUS. A project with no current
  status displays `identified (date)`, the date being computed from its earliest
  evidence turn and never stored. The owner's `IDENTIFIED` status value was not
  taken because it mixes system knowledge with project stage.
- *Belonging rule:* a claim belongs to a project only if the claim is about the
  undertaking itself — its goal, scope, stage, a decision within it, a blocker. When
  the undertaking appears only as background or reason (`~하면서`, `~하다가`,
  `~때문에`) and the claim is about something else, that is neither a signal nor a
  ground for NEW: the Extractor defers and the proposer keeps it ambiguous. This
  applies to a new project's first claim too.

Unchanged: anchor discovery, Ambiguity, Durability, DB schema, gate. Limits: a
project-only candidate arises only from an anchor targeting the project, and frozen
Durability may mark such anchors NO_WRITE, so it may never fire in this run; it is
then reported as verified by synthetic tests only. Accepted trade-off: a real
project decision phrased with `~하면서` may be held back, so the result reports what
became of run 4's 11 approved items, outside the gate. Not in this run: claim wording,
a failed status, a home for one-off achievements.

**Run 5 owner correction (2026-11-03).** In episode 11 the owner meant to reject a
claim attached to the wrong project as WRONG_TARGET but clicked approve, and
confirmed the mistake. The DB keeps the recorded APPROVE and its committed transition,
because rewriting them by hand would break replayable history (SI-2, SI-3). The
private `owner-corrections.json` holds the review ID and the intended decision. Run 5
is therefore FAIL by the owner's decision, whatever `gate` prints: the tool counts
this review as approved. The wrong claim stays in the project's state for later
proposals, so results on that project from episode 11 on are marked possibly
contaminated. By the 2-FAIL rule, run 5 returns to the owner after episode 15.

### Step 2b run 5 FAIL — returned to the owner (2026-11-04)

91 anchors → 45 NO_WRITE, 32 deferred, 6 KEEP_AMBIGUOUS, 8 prepared reviews, 0
processing errors. `gate` prints PASS (7/8 approved, 0 WRONG_TARGET). With the owner
correction above: 6/8 approved (75%), 1 WRONG_TARGET, **FAIL**. The other rejection
is WRONG_CONTENT. Projects: 3, all owner-approved names; the second kept a file suffix
in its display name because the approval screen was not edited.

**The failure.** In episode 11, run 3's failure spot, a claim about a separate research
idea was attached to the memory-system project. Run 4 extracted the same anchor with
two evidence turns, one naming the research, and a naming mention, and correctly
created a new project. Run 5's Extractor chose only the anchor turn and a bare
demonstrative as the mention, so the proposal had no naming evidence and the rationale
asserted a referent the evidence did not state. The next candidate, with naming
evidence, was separated correctly. So run 4's pass at this spot depended on which
evidence the Extractor happened to pick; the run 3 fix is not proven.

**What the belonging rule did.** The run 4 news-agent decision was deferred with
background-only reasoning: the case it was written from is fixed, on the episode it
came from. `IDENTIFIED` never fired, so it is verified by synthetic tests only.

**Run 4's 11 approved items, outside the gate.** 3 approved again; 3 approved as
equivalent content from a different or wider anchor; 1 is the wrong-target claim; 2
deferred because the anchor alone did not identify the project; 2 held KEEP_AMBIGUOUS
along with the whole renewal project, which run 5 never created. A causal link from
these 4 losses to the belonging rule was not established; anchor-only identification
and the proposer's ambiguity are the visible reasons.

**Instability.** Anchor discovery is frozen yet produced 91 anchors against 74, of
which one letter-style episode went from 1 to 21. Excluding that episode, deferrals
are 13 against about 11, and the rise in deferrals is mostly that episode.

**Review tool gap.** An approval cannot be undone from the UI and a display name
cannot be edited afterward. The owner also approved a coverage-number claim that the
owner had rejected as too detailed in run 4; which decision reflects the standard is
open.

Next step is the owner's decision. Not started: run 6, fresh episodes, step 3.

### Step 2b confirmation run — identifying mention and fresh episodes (2026-11-04)

The owner approved one run on fresh episodes instead of a sixth run on the same 15.

**Contract basis.** RC43 fails closed when identity choice could contaminate downstream
state and lets the assignment stay unresolved. RC42 rules out requiring a match with an
existing alias, because one entity may have many aliases. RC44's signals cluster
candidates; they do not prove belonging.

**Why.** Both attachments to a wrong existing project (runs 3 and 5) had a null or
bare-demonstrative mention and one evidence turn. The proposer was told to look for
signals "in that conversation" but its replay holds only the candidate's evidence and
project history.

- *Code:* an attachment to an existing project whose mention is null or an exact bare
  demonstrative stays KEEP_AMBIGUOUS, whatever the proposer chose. Ceiling: a phrase
  such as "a thing made today" passes, and so does a generic word like "research",
  which was approved as a correct attachment in runs 3 to 5. Those stay with the prompt
  and HUMAN review.
- *Proposer:* the signal is an explicit designation or description in the provided new
  evidence. "Mentioned together" and "in that conversation" are removed.
- *Extractor:* with only a demonstrative in the anchor, take the identifying name or
  description from the bundle, else null.
- *Gate:* reads `owner-corrections.json` from the private results directory and reports
  `ownerCorrections`. DB history is untouched; removing a wrong claim from state is a
  separate decision before step 3. Run 5's gate now prints FAIL at 75%.
- *Sampling:* `sample-confirm` uses hash domain `formation-loop-step2b-confirm-v1` and
  excludes step 1 and step 2b episodes.

Replayed on the review records of runs 3 to 5, the rule holds 3 reviews: 2 WRONG_TARGET
and 1 approved restatement. It was written from those cases, so this is not evidence
that it generalizes.

**Run rules.** Empty DB; anchor discovery, Ambiguity and Durability frozen; gate
unchanged; run once. A FAIL returns to the owner without a rerun on these episodes; a
PASS allows step 3 to be preregistered. The owner decides each review before seeing the
assistant's opinion, then the assistant checks each attachment against the source and
the owner confirms any correction.

**Stopped at sampling.** The preregistered window (2026-08-01 to 2026-10-30) has only 11
unused episodes of 6 to 24 messages, so `sample-confirm` failed with
INSUFFICIENT_EPISODES. The source has no `shared-main` message after 2026-10-04, and the
Pi has the same count. Another 18 eligible episodes predate the window.

**Owner decisions.** The window starts at 2026-06-01, giving a pool of 29. The cost is
that older conversations may repeat fewer projects, so the result reports how many
attachments to an existing project were actually tested. Four June-to-July episodes
contain a blank assistant message, which the episode reader rejects, so episodes with
a blank message are now ineligible before the hash order: a pool of 25, and step 2b's
August-onward sample is unaffected. The coverage-number claim
approved in run 5 was passed over, not a change of standard: artifact detail remains
source-only.

### Step 2b confirmation run FAIL — no reviews prepared, returned to the owner (2026-11-04)

15 fresh episodes, 66 anchors → 32 NO_WRITE, 22 deferred, 12 KEEP_AMBIGUOUS, **0
prepared reviews**, 0 processing errors, 0 projects. `gate` prints FAIL because it
requires at least one prepared review. This says nothing about target accuracy: no
attachment to an existing project was tested, and the new identifying-mention rule never
fired because the store stayed empty.

All 12 holds are the proposer's own choice on a new project (8 STATUS, 4 CLAIM). Most
rationales say the evidence does not show a multi-session undertaking. A candidate's
evidence comes from one session and the store was empty, so a first mention can rarely
show that. The project definition asks for a multi-session undertaking and the
`IDENTIFIED` rule added in run 5 states the same test; which of these drives the holds
was not measured. Some holds look right (a purchase intent, a one-off request) and some
may be real undertakings; that labelling is the owner's.

**Gate gap.** KEEP_AMBIGUOUS is outside the denominator and the owner never sees it, so
over-holding is invisible except through `prepared > 0`. One approved review with every
other candidate held would pass.

The remaining unused eligible pool is 10 episodes, fewer than one more sample. Not
started: any rerun, step 3.

### Step 2b rerun after the empty confirmation — first mentions and missed undertakings (2026-11-04)

**Owner labels.** The owner labelled the 12 held results privately, per undertaking and
per candidate. Five undertakings should be stored; one result is a correct hold because
the conversation does not name its target; two more belong to those undertakings but
are not worth storing, one of them a request copied by the Extractor. That Extractor
issue stays open: an anchor that is only a request should end as no write.

**Contract reading.** Step 2b prefers KEEP_AMBIGUOUS `over a doubtful match` and RC43's
fail-close concerns merging into an `existing entity`; neither covers a new project in a
store with nothing to match. `multi-session undertaking` describes the undertaking, and
one session's evidence can rarely prove it. The prompt had widened both.

**Changes, approved by the owner.** Proposer: several sessions are not a condition a
first mention must prove; an undertaking not in the store that the user is building,
researching, studying or preparing goes to NEW and owner review; doubt holds apply to
matches with existing projects and claims; a mention that only names an artifact, so the
undertaking cannot be identified, holds. The background-only rule and the code hold are
unchanged. Gate: every held candidate gets an owner label in
`owner-held-labels.json` (private, in the results directory), MISSED with an undertaking
or CORRECT_HOLD, and an unlabelled hold fails. New condition:
`missed undertakings / (created projects + missed undertakings) ≤ 30%`. The 30% mirrors
the approval line and has no other basis. Existing conditions are unchanged.

**Evaluation.** The same 15 confirmation episodes on a fresh DB. The prompt was revised
after seeing these labels, so this is not a clean confirmation. PASS freezes the prompt
and the 10 unused episodes become the fresh check required before step 3. FAIL returns
to the owner with no further revision, and comparing the dedicated local model is
decided then; there is no evidence yet that it reduces this instability.

### Step 2b rerun FAIL — projects form, missed undertakings over the line, returned to the owner (2026-11-04)

The same 15 episodes on a fresh DB, not a clean confirmation. 62 anchors → 34 NO_WRITE,
16 deferred, 7 results held (5 candidates), 5 prepared reviews, 0 processing errors.
4 project reviews, 4 approved (3 CREATE, 1 SUPERSEDE), 0 WRONG_TARGET, 0 duplicate
projects. Owner labels on the holds: 2 undertakings MISSED, 3 candidates CORRECT_HOLD.
Miss rate 2 / (3 + 2) = 40%, over the 30% line, so **FAIL**. The labels follow answers
given before this run; the owner kept them after seeing that changing one would pass.

The first-mention change worked: the same episodes went from 0 prepared reviews to 4,
all approved. Target accuracy is still thin, with one attachment tested. The owner
deliberately kept a proposed name to see whether a later mention would find that
project; the proposer held it, judging that a shared topic is not a
signal, so no wrong merge and no duplicate, but a missed attachment. It counts as
CORRECT_HOLD because the undertaking is already in the store, so the miss rate does not
see missed attachments. The artifact-only hold fired as registered.

**Open for the owner.** One miss is a purchase plan, held as not building, researching,
studying or preparing. The owner holds that a project need not be academic, so the
definition's reach over personal undertakings is unsettled. The other is a finished
product feature whose anchor names no undertaking. Also open: renaming a project after
approval (owner request; `display_name` is checked against the approval record at
`project-review.js`, so a rename needs its own history rather than an UPDATE), approval
undo, and the Extractor copying requests. Not started: the 10-episode fresh check,
step 3, the dedicated local model comparison.

### Owner direction after the rerun — dedicated tuning and the written project standard (2026-11-04)

**Direction.** Luna prompt revision stops here. The owner's aim is fine-tuned local
models on the Qwen family for Ambiguity, Durability and the Extractor, as it has been
from the start; the Bundle Builder is outside tuning, and Ambiguity stays with P1-B6.
An earlier draft of this note said Extractor and proposer; that narrowing was the
assistant's, never the owner's. A gate on the untuned model
decides nothing, so no such gate runs; an untuned score is taken once, on the held-out
evaluation set, only as the reference for measuring tuning. The owner will buy training
hardware, so raw conversation need not leave the owner's machines. The 10-episode fresh
check is not started. Tuning can only address what remains once the standard is fixed:
two of the failures above were prompt and definition issues, not model limits.

**Project standard (owner-confirmed).** This is the answer key for relabelling and
training. It widens no storage rule outside the project family.

| Question | Standard |
| --- | --- |
| Scope | Not limited to academic or technical work. A personal undertaking the user is actually preparing counts, such as a purchase plan |
| Intent versus interest | Stated intent to do or buy it counts; merely finding something appealing is an interest and stays out |
| Goals (owner, 2026-11-04) | A goal the user holds is a project, whether near or long-term. A passing mood stays out |
| Excluded | Schedules and commitments (§47.7); interests and subscriptions |
| What is written | The user's goal, stage, decision and blocker; artifact detail stays source-only |
| Request anchors | A request for help is not itself written; a state it reveals is written from the anchor that states it |
| Unnamed target | When the conversation cannot identify the undertaking, holding is the correct answer |
| Same undertaking | A shared topic word is not enough; an expression that directly names part of that undertaking attaches |
| Finished features | A feature the user reports finishing is its own project, since sub-projects stay closed in v1 |
| Error cost | A wrong merge is worse than a missed attachment (RC43) |

The earlier proposer prompt does not yet state this. No prompt changes here: the standard
goes into the relabelling and the training data first.

**Where the project path departs from the agreed flow (open).** The flow at the top of this
document separates Target Lookup, Build Replay Package, Change Classification and Propose
Transition. The step 2b preregistration, written by the assistant, put target, change class and
transition into one proposer call and did not flag that as a departure. The replay also carries
every project because no target is chosen first. Separating them lets code own the replay scope, the
no-target outcome and the class-to-transition pairing; a name match can only narrow candidates
(RC42), so confirming identity stays a model or owner judgement. Whether this reduces target
errors is unmeasured. The project candidate also differs from the agreed candidate shape:
by owner decision (2026-11-04), value holds one of status, claim text or identified as its
sub-field, which gives `IDENTIFIED` its place, and `projectMention` takes the relation slot. That
slot then holds the expression pointing at the undertaking rather than a relation type, a slight
widening accepted by the owner. It stays an alias source, never identity (RC42). Labels convert
mechanically. The owner also decided that the Extractor picks the bundle's most recognisable
expression as `projectMention`, and at CREATE code uses it as the default display name, which the
owner may edit at approval; an attachment only adds it as an alias. The proposer no longer picks a
name. The expression stays verbatim, the Extractor still does not know whether the undertaking is
new, and renaming after approval is still needed. Code follows when storage reopens. To settle when storage reopens; the
three tuned stages sit before this boundary.

**Stored candidate boundary (owner).** With a parent undertaking named in the bundle, its detail
stays source-only because the project leads back to the source. A problem the user states with no
parent named has no such path and is worth keeping. No family holds it, nor a preference, because
attribute-less user claims stay unsupported, so today's correct Extractor answer is DEFERRED.

**Fact cardinality (owner, 2026-11-04).** Facts and preferences accumulate 0..N claims with history
(§44.2, §45, §51.4); the SINGLE declaration in step 2b was narrower than the contract. Only the
attributes whose meaning names one thing keep one current value: `primary_laptop` and
`primary_phone`. `academic_major`, `residence_area` and `affiliation` may hold several current values.
A preference target holds several current claims, read through the Preference Set projection (§45).
Stated problems stay out of this change and are counted from label notes first. Code follows when
storage reopens; until then preferences are labelled DEFERRED with a note.

**`residence_area` means where the user lives, not only an area (owner, 2026-11-20).** A dwelling
such as "아빠 집" is a value, as is a region; the first train label of this attribute set it. A place the
user only spends the day at stays out. Both kinds can be current together, so a later region is
EXPAND, not SUPERSEDE, of a dwelling; nothing in the attribute tells the two apart yet, which leaves
that judgement to the proposer and is to be checked when storage reopens.

**Preference and possession attributes (owner, 2026-11-04).** 100 Extractor labels left 37 of 74
storable anchors with no family, 15 of them preferences and 6 possessions. Both now register as
MULTI `general_fact` attributes under the proposal → HUMAN approval path. `preference`: what the
user says they like, habitually do or follow; a passing reaction and a news subscription stay
out. Behaviour stated as behaviour is kept in the user's wording and never rewritten as liking
(behavior ≠ preference). `possession`: an item the user says they now have, with its kind added
from the bundle when named there; absence, purchase plans (projects) and consumables stay out.
Preference Set remains a later projection (§45.4). Interests are held in `preference` for now,
while news subscriptions stay with the news store; a later interests family may move them.
`possession` has no canonical counterpart. Free text in `preference` sits close to an attribute-less
claim, so label counts are watched for other statements drifting in. Noted DEFERRED labels are
reopened through a relabel queue; later rows win and the first label stays in the log.

**A condition of one undertaking is not a preference (owner, 2026-11-05).** A liking that holds
apart from any one undertaking goes to `preference`. A condition of one undertaking, such as walking
distance while looking for a home, is a project claim on that undertaking. All 15 train `preference`
labels are general taste, so none change. In the eval set this settled one label already written as
a project claim; a second label's claim, which had copied the assistant's question, was reworded
as the user's statement with its source row kept. Both reviews came after the untuned baseline was
seen, and no other eval label reopens.

**Extractor train labels complete (owner, 2026-11-25).** All 223 train items are labelled; eval
(21/21) and eval Durability (12/12) were already done. The relabel queue closed at 21/21, all moved: 15
to `preference` and 6 to `possession`. Final train gold, last row per item with relabel rows winning:
project 90, `preference` 48, `possession` 10, `primary_phone` 3, `academic_major` 1, `residence_area` 1,
DEFERRED 39, NO_STORE 31. DEFERRED notes are free text in 26 spellings: an opinion or stance on one
topic appears under five (7 labels), instructions or handoff quotes in 10 labels, some with a second
tag, and routines or daily patterns in 5. Notes are not gold, so they are counted only after a fixed
tag map. The train Durability queue stands at 51/142 of Luna's NO_WRITE results, so Durability gold is
not complete. Training hardware has arrived (RTX 5060 Ti 16 GB, 32 GB RAM; private `train-env` with
torch 2.14.1+cu130, transformers 5.23.0, peft 0.21.3). Before tuning: finish the Durability queue,
fix the note tags, and review the labels once.

**Train label review applied (owner, 2026-11-25).** One review pass over all 223 train labels found few
plain errors but the same kind of state labelled several ways, which teaches the Extractor two answers. The
owner adopted every proposal; 73 corrections were appended through the label store, so the earlier rows stay
in the log. The rules fixed by the review:
values keep the user's words but are whole sentences, without trailing connectives or a third-person
"사용자가". This settles open item 3 of run 4 (claim wording) and extends it to `general_fact` values: the owner had already
moved to it while labelling, because a value often does not show its target on its own (`반도체` alone became
`주식에서 반도체 관련 분야를 관심있게 보고 있음`), so a value names its target when the anchor leaves it to the
bundle, and the source stays beside it at review. Verbatim was a development rule of step 2b, not a canonical
one (SI-1/SI-3 rest on the preserved source). The Luna Extractor prompt still says verbatim; it changes only if
that path is used again; a goal is `STATUS:PLANNED` on the goal's own expression, and `IDENTIFIED` only points at an
undertaking; a hobby or activity with no time attached is `preference`, a timed daily schedule or diet is a
DEFERRED routine; judging a work in a taste domain is `preference`, a stance on an argument is a DEFERRED
opinion, an outburst is NO_STORE; an instruction to the assistant is DEFERRED; a finished feature is
`STATUS:DONE` on that feature, with its implementation detail left to the source; obvious transcription errors
are corrected in values and claims but never in `projectMention`; when one state recurs, an anchor that states
it keeps it, while an anchor that only gives a reason or a feeling is NO_STORE. Final train gold: project 92
(CLAIM 53, STATUS 39), `preference` 51, DEFERRED 39, NO_STORE 26, `possession` 10, other attributes 5.
DEFERRED notes now map to one tag each in a private `note-tags.json` bound to the label file's hash:
instruction 11, opinion 9, routine 5, environment 4, trait 3, user state 3, about the assistant 2, problem 1,
subscription 1. Eval labels got only the mechanical checks, which passed; their meaning was not reopened.

**Laya feasibility check for Durability — preregistration (owner direction, 2026-11-05).** The
owner prefers Laya over Qwen for Durability and Ambiguity, since both are decisions and Laya
(`convaiinnovations/laya`, Apache-2.0) answers typed questions with probabilities and never generates
text. The Extractor stays on Qwen. Ambiguity stays with P1-B6, whose training base is still open.
Laya cannot write the `short durability reason` of the agreed stage contract, so the local path drops
that advisory input to the Extractor; the effect is measured when the Extractor is tuned. The Luna path
is unchanged.

This check asks only whether a cheap fit on the owner's Mac (Intel i5, 16 GB, no usable GPU) is already
useful. Base: the multilingual checkpoint at a commit pinned on download; the card names no Korean score.
The environment, weights and outputs stay under `~/galpi-private/`, and runs use `HF_HUB_OFFLINE=1` after
the download. Gold is `NO_STORE` = NO_WRITE and anything else = WRITE, from the train labels only: 151 items
in 36 episodes, 76 WRITE and 75 NO_WRITE. Input is the anchor plus its bundle, keeping the turns nearest
the anchor up to the 1,024-token limit, and the truncated count is reported. The backbone is frozen; only
the head and calibration fit, because a full fine-tune waits for the hardware. If the package or PyTorch
will not run on this Mac, or offers no head-only fit, the check stops and returns to the owner.

Temperature and threshold come from episode-grouped 5-fold validation inside train: the lowest false-WRITE
rate with misses at or below 30%, the bar of the 2b missed-undertakings gate. The eval set of 33 items
(11 WRITE, 22 NO_WRITE) is then scored once. Untuned Luna on it: 10/22 false WRITE, 0/11 missed, 23/33
correct. PASS needs both false WRITE at or below 5/22 and misses at or below 3/11. Brier and calibration
error are reported, not gated. PASS means the full fine-tune is worth planning, not that Laya is adopted.
FAIL says a frozen backbone on this data is not enough and does not reject Laya; the full fine-tune is its
real test.

Known limits: 33 eval items are coarse; eval has no session over 18 messages; the owner saw Luna's draft while
labelling, which may favour Luna; train labels carry the assistant's advice; train over-represents
Luna's WRITE side (100 of 223 against 51 of 142), so calibration may shift on eval. No Pi, DB, Luna
stage or Ambiguity change.

**Laya feasibility check — FAIL (2026-11-05).** Frozen backbone on the eval set: 14/22 false WRITE (bar 5),
4/11 missed (bar 3), 15/33 correct; untuned Luna had 10/22, 0/11 and 23/33. Episode-grouped validation inside
train had already shown no separation: AUC 0.52, threshold 0.4904 at 46/75 false WRITE and 22/76 missed, with
training loss staying near chance. No pipeline fault was found: the anchor survived in all 151 states and a
synthetic pair separated. As preregistered, this says the frozen backbone on 151 items is not enough and does not
reject Laya. Limits on the reading: 115 of 151 train and 19 of 33 eval states lost turns to the 768-token state budget,
and calibration fit on 15 items hit the temperature clamp. Setup departures from the first install: Python 3.11,
transformers 4.48.3, numpy below 2 and torch 2.2.2, the newest torch for this Intel Mac; 8 epochs with an update per
micro-batch, fixed before eval; temperature from the package's 10% slice. Only aggregates were read from eval.
Each later candidate scores on it once. The full fine-tune waits for the hardware. Scripts: `scripts/memory-laya-durability.py`.

### Extractor tuning — preregistration (owner-approved, 2026-11-25)

**Question.** Does a LoRA-tuned local Qwen Extractor reproduce the owner's train labels at least as well as
the Luna drafts the owner labelled from? This picks a tuned Extractor to carry forward. It does not adopt a
production model, connect storage, or change Durability, Ambiguity or the Bundle Builder.

**Data.** The input is the train labels as of `note-tags.json`'s bound hash (`40d996ed…`); the eval labels are
used as they stand.
- NO_STORE rows are left out. The Extractor's contract has no "not worth storing" output: that is Durability's
  judgement, and those rows feed Durability gold instead. This leaves train 197 items in 30 episodes and eval 11
  items in 5 episodes (corrected when the data was built; episodes holding only NO_STORE rows drop out).
- Targets use the Extractor output schema unchanged. A DEFERRED target gives its `note-tags.json` category as
  the reason; DEFERRED rows with no category fail closed.
- The input is the anchor-marked bundle in the shape the Luna Extractor receives. It has no Durability reason,
  because the owner's Durability path (Laya) cannot write one (see the Laya preregistration).
- Bundles are never truncated: the longest train bundle is 16,543 characters. A configuration that cannot fit
  the longest bundle in memory fails closed and is reported; it is not shortened.

**Candidates.** Two Qwen-family instruction checkpoints, about 4B and about 8B. The exact checkpoints, licences
and commits are pinned on download and recorded here before any training. Weights, data and outputs stay
under `~/projects/galpi-private/` and runs use `HF_HUB_OFFLINE=1` after the download.
- 4B is trained as bf16 LoRA. 8B is trained as 4-bit QLoRA. Both run on the RTX 5060 Ti 16 GB with the private
  `train-env`.
- Hyperparameters are fixed up front: LoRA rank 16, alpha 32, dropout 0.05 on the attention and MLP
  projections; learning rate 1e-4 with cosine decay; 3 epochs; effective batch 8; loss on the output tokens
  only; one fixed seed.

**Selection, inside train only.** Episode-grouped 5-fold cross-validation over the 197 items.
- Each candidate is scored on held-out folds.
- The Luna drafts on the same items are scored with the same metrics, with no new API calls.
- The candidate with the higher primary score is chosen. A tie goes to 4B.
- The chosen configuration is then trained once on all 197 items.

**Metrics, per item.**
- **Primary, structured exact:** disposition, family, `attributeKey` or project kind, and status all equal the
  gold.
- **Mechanical checks:** `evidenceTurnIds` include the anchor turn and only bundle turns, and `projectMention`
  appears verbatim in the bundle.
- **Owner-judged (secondary):** for EXTRACTED items whose structure is correct, does the value or claimText
  say the gold's meaning as a whole sentence (P1), and does the mention point at the same undertaking? Judged
  blind to which system wrote it.
- String equality is not used. Values follow the self-contained wording rule (`Train label review applied`), so
  the same meaning has many correct strings; the Luna drafts were written under the older verbatim prompt.
- Invalid JSON or schema output counts as wrong. There are no retries and no JSON repair.

**Eval, once.** The final model and the untuned base of the same checkpoint are each scored once on the
11 eval items. That untuned score is the reference §"Owner direction after the rerun" calls for, not a gate.
Only aggregates and the owner-judged pairs are read.

**Pass (amended by the owner before any cross-validation run, 2026-11-25).** All conditions must hold:
- the chosen candidate's cross-validated primary score is at least that of the untuned base of the same
  checkpoint, run with the same instructions and attribute list on the same held-out folds;
- on eval, its primary score is at least the untuned base's on the same 11 items;
- both are also at least the Luna drafts' scores.

The Luna drafts are a weak reference. They were written before `preference` and `possession` were registered,
so they score 0/51 and 0/10 on those families: 88/197 overall, 39/39 DEFERRED, 46/92 project. Clearing them
alone would show nothing, which is why the untuned-base condition was added. The untuned base needs only
prediction, with no training and no API calls.

PASS means this tuned Extractor goes forward into the integrated formation run. FAIL returns to the owner
with the per-family breakdown. It does not reject local tuning.

**Known limits.**
- 11 eval items can only catch a collapse; they cannot rank close systems.
- The owner labelled from Luna drafts, which favours Luna on the train comparison.
- Train is music-heavy: one episode supplies most of the `preference` rows.
- `possession` and four attributes have 1–10 examples, so per-attribute results are anecdotes.
- Some eval values predate the wording rule; only meaning is scored, so this does not change a score.

**Setup record (2026-11-25).** Pinned before any training. Both checkpoints are Apache-2.0.
- **Checkpoints.** `Qwen/Qwen3.5-4B` at `851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a` and `Qwen/Qwen3.5-9B` at
  `c202236235762e1c871ad0ccb60c8ee5ba337b9a`. Per the Hugging Face Qwen listing, these are the newest Qwen models
  at about 4B and 8B; later Qwen releases (3.6, 3.8) are 27B and up. The larger candidate is 9B, not 8B.
  Qwen3.5 mixes linear-attention and full-attention layers and carries a vision tower that is not used.
- **Environment.** `bitsandbytes` 0.50.2 and `flash-linear-attention` 0.6.0 were added to the private
  `train-env`.
- **Data.** `scripts/memory-extractor-tuning-data.js` builds the private chat-format data with episode-grouped
  folds. Train fold sizes are 54/36/36/36/35; the 54 is the single music episode.
- **Training details the preregistration left open** (fixed by the script before any run): AdamW with weight
  decay 0, gradient clipping at 1.0, no warmup, and loss on the assistant JSON plus its end token.
- **Memory probe on the longest train item** (8,536 tokens, no truncation): 4B bf16 peaks at 12.9 GB and 9B
  QLoRA at 14.0 GB.
- **Instructions.** The Luna Extractor instructions with three changes: the self-contained wording rule replaces
  "verbatim", the Durability-reason line is dropped, and the review rules and DEFERRED categories are stated. The
  untuned base gets the same instructions. The Luna drafts being compared were written under the old prompt.

**Cross-validation run (2026-11-25–26).** Run-time changes, none of which touch the preregistered values:
- `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` after 4B fold 1 ran out of memory with the desktop holding
  about 1.4 GB; the fold was rerun unchanged.
- `--checkpoint-every N` saves the adapter, optimizer, scheduler and RNG state, and a rerun resumes from it. A
  4-step run stopped at step 2 and resumed differed from an uninterrupted run by 0.00070 in weights and 0.0068 in
  loss; two uninterrupted runs differed by 0.00069 and 0.0046. Resume is equivalent within GPU non-determinism.
  The 1%-of-largest-weight bar set before the check was tighter than that non-determinism, so both pairs failed it.
- 9B training ran out of memory at the start of fold 0: the probe had no optimizer state. `--offload-activations`
  keeps autograd's saved tensors in pinned CPU memory. On the 4B probe the loss is identical (0.7061) and the
  peak drops from 12.9 to 11.9 GB; the 9B probe peaks at 12.3 GB. It was used for 9B training only. 9B fold 3 was
  stopped at the owner's request and resumed from step 50.
- A `causal-conv1d` kernel built for sm_120 ran about 3% faster and was not installed.

Cross-validated primary score on the 197 train items (each item scored by the fold model that did not see it):

| System | All | project | preference | possession | DEFERRED |
| --- | --- | --- | --- | --- | --- |
| 4B tuned | **116** | 45/92 | 36/51 | 6/10 | 26/39 |
| 9B tuned | 74 | 28/92 | 29/51 | 9/10 | 5/39 |
| 4B untuned | 34 | 0 | 0 | 0 | 34/39 |
| 9B untuned | 36 | 0 | 0 | 0 | 36/39 |
| Luna drafts | 88 | 46/92 | 0/51 | 0/10 | 39/39 |

4B is chosen; it leads on every fold (36/26/16/18/20 against 33/12/9/10/10). Its cross-validation conditions
hold against both references. Limits: on `project` it only matches Luna, so most of the lead over Luna is in the
families Luna could not use; per-fold scores range from 16 to 36. Why 9B almost never defers is not known.

Post-hoc reference, added after the 4B results were seen and not a pass condition: the untuned bases wrote
schema-invalid payloads for every EXTRACTED answer, because the instructions name the outer keys but not the
payload keys that Luna received from its structured-output schema. With the payload keys stated, both untuned
bases score 50/197 (project 3 and 2). The tuned lead is therefore not only schema learning.

**Extractor tuning — FAIL, returned to the owner (2026-11-26).** 4B was trained once on all 197 items (75
steps) and scored once on eval: tuned 5/11, untuned base 0/11, Luna drafts 6/11. The eval condition against Luna
fails, so the preregistration fails. By structure only (no eval text was read): four of the six misses are
`STATUS` where the gold is `CLAIM` (two `DONE`, two `PLANNED`); one is DEFERRED where the gold extracts, and one
is a `general_fact` with no attribute (schema-invalid). Luna's misses are different items. The eval labels
predate review rules P2 and P6, which turn goals into `STATUS:PLANNED` and finished features into
`STATUS:DONE`, so some of these misses may be a rule gap between train and eval rather than model error;
deciding that needs the owner to read those items. One miss in 11 separates the two systems, which the
preregistration already said eval cannot rank.

**Open for step 3: the path from a project to source-only detail (owner, 2026-11-04).** "Source-only"
assumes detail can be reached later, but a NO_WRITE anchor leaves no EvidenceRef, so a project links
only to the turns behind its stored states. Detail in other turns, or spread across sessions, is
reachable only by search. Step 3 must define that boundary and routing, measured on questions whose
answer is source-only, before the source-only standard counts as safe.

### Durability tuning — preregistration (owner-approved, 2026-11-26)

**Train Durability label review applied (owner, 2026-11-26).** The 142 train Durability labels (the anchors
Luna dropped) were checked against the Durability baseline, §47.7 and review rules P1–P8. Nine were changed
through the label store, each memo ending `[review-durability-2026-11-26]`; the private report is
`reports/durability-label-review-2026-11-26.md`. Two rules were settled:
- **Settings owned by another system stay NO_WRITE**, like schedules: mail alert rules and news interest
  removal. This marks the boundary with P5, which keeps standing instructions to the assistant as DEFERRED.
- **Purchase plans are projects**, as on the Extractor side: a camera or phone purchase anchor that states the
  plan, its stage or a fact about it is WRITE (`STATUS:PLANNED`, `STATUS:PAUSED` or `CLAIM`).

Changes: five purchase anchors became WRITE, the first mention of the lecture-note project became
`STATUS:PLANNED`, a subscription intent became DEFERRED, a pure-pointer `IDENTIFIED` became `CLAIM` (P2), and
the two novel-ending candidates became NO_WRITE as artifact content. Train Durability is now 133 NO_STORE and 9
WRITE. Eval was not reopened.

**Question.** Does a fully fine-tuned Laya decide WRITE / NO_WRITE on the owner's labels well enough to replace
Luna's Durability call? The frozen-backbone check of 2026-11-05 failed and said the full fine-tune is Laya's
real test. This picks nothing for production and does not change Ambiguity, the Extractor or the Bundle Builder.

**Gold and data.** Every labelled anchor from both queues: the Extractor queue (anchors Luna kept) and the
Durability queue (anchors Luna dropped). `NO_STORE` is NO_WRITE; anything else, DEFERRED included, is WRITE.
- Train: 365 anchors, 206 WRITE and 159 NO_WRITE. Eval: 33 anchors, 11 WRITE and 22 NO_WRITE, the same set the
  frozen check used.
- Luna's own split on the same labels, for reference: train 26/159 false WRITE and 9/206 missed; eval 10/22
  false WRITE and 0/11 missed.
- The input is the anchor-marked bundle, built as in the frozen check but with a 7,936-token state budget
  (`max_len` 8,192 minus the 256-token question budget), so bundles are not cut except where one exceeds it;
  the cut count is reported.
- `scripts/memory-durability-tuning-data.js` builds the private data; `scripts/memory-durability-tune.py` trains
  and scores.

**Model and training, fixed up front.** `laya-multilingual` (mmBERT-base, 322M, Apache-2.0) at the commit pinned
on 2026-11-05 (`1720e3e3…`), on the RTX 5060 Ti. Full fine-tune with the package defaults: 4 epochs, encoder
learning rate 2.5e-5, head 1e-4, RLCD loss, seed 0, effective batch 8 with an update per micro-batch of 8. If a
memory probe on the longest states cannot fit 8 per micro-batch, it is split by gradient accumulation with the
same effective batch, and the split is recorded before any cross-validation. The question is one yes/no:
whether the marked utterance holds durable information about the user, with the current baseline's examples
(goals, plans including purchases, decisions, stages, blockers, affiliation, major, preferences, possessions,
traits, standing instructions) and counterexamples (dated schedules and their requests, other systems'
settings, passing reactions, artifact detail, reason- or feeling-only remarks).

**Threshold, inside train only.** Episode-grouped 5-fold cross-validation over the 365 anchors gives every
anchor a held-out score. The threshold is the lowest false-WRITE rate with misses at or below 30%, as before.
The final model is then trained once on all train anchors.

**Eval, once.** The final model is scored once on the 33 eval anchors at that threshold. The untuned base is
also scored once, at its own train threshold, as a reference. Only aggregates are read.

**Pass.** Both must hold on eval: false WRITE at or below 5/22, and misses at or below 3/11 (the bars of the
frozen check). Brier score, calibration error and the cross-validated train rates are reported, not gated.
PASS means a tuned Laya goes forward into the integrated formation run. FAIL returns to the owner with the
breakdown; it does not reject Laya or local tuning.

**Known limits.**
- 33 eval anchors are coarse, and this is the second candidate scored on them.
- The labels were drawn up by reviewing Luna's two piles, so Luna's errors that the owner did not notice are in
  the gold on both sides.
- The question text states the label rules, so the model is told the baseline as well as shown it.
- Eval has no session over 18 messages, so long-session behaviour is not tested there.

**Durability tuning — FAIL, returned to the owner (2026-11-26).** Eval: tuned 14/22 false WRITE (bar 5) and
0/11 missed (bar 3), 19/33 correct, at the cross-validated threshold 0.5183. Untuned base at its own train
threshold 0.9419: 19/22, 1/11, 13/33. Luna: 10/22, 0/11, 23/33. The frozen check also had 14/22 false WRITE.
- Cross-validated train: 127/159 false WRITE and 52/206 missed (base on the same anchors 132/159 and 61/206);
  Brier 0.296, calibration error 0.209; 2 of 365 states cut. Training loss fell each epoch (0.85 → 0.44 → 0.27
  in the final fit), so the model fit train without learning a split that holds out of fold.
- Pooled out-of-fold AUC is 0.38, below chance, and per fold it ranges 0.36–0.79. The folds' WRITE shares differ
  (held-out 0.30–0.85), and each fold's mean score moves opposite to its held-out share, as a model that mostly
  learned the training prior would. The pooled threshold therefore mixes fold offsets.
- Eval AUC is 0.76 (base 0.55) on 33 anchors. Read only as a diagnostic after the gate: even the best threshold
  picked on eval itself reaches 9/22 false WRITE at 3/11 missed, so the failure is the ranking, not the
  threshold.
- Setup deviation, recorded before scoring: Laya's pre-training calibration pass scores 16 states per fp32
  forward and needed about 16 GB at 7k tokens; the memory probe had used 8 rows and never reached it. It now
  scores one state per forward (`calibration_records` with `batch_size=1`); padding is masked, so per-anchor
  logits are the same, and training settings are unchanged.
- This does not reject Laya or local tuning. Open for the owner: whether 365 anchors with this split carry a
  learnable WRITE signal for a 322M encoder, and whether Durability should stay with Luna while the Extractor
  question is settled.

### Formation structure v2 — owner direction (2026-11-26)

**Why.** After both tuning FAILs the owner read the six Extractor eval misses (table private:
`extractor-tuning/final/score/eval-miss-table.md`). Owner calls: item 1 (a wished-for game) accepts `CLAIM` or
`STATUS:PLANNED`, since a long-running wish is a goal and so a project; item 2 is a rule gap, because a project
name must pick out a separate thing and `@V3` does not; item 3 is `CLAIM`. Rescored after the fact the tuned 4B
and Luna are both 6/11; the FAIL stands. Item 2 is one of three ways the labels treat an anchor whose project
is not named in the bundle (NO_STORE in train-064 with owner memos, a parent `CLAIM` in eval-002, `DONE @feature`
under P6). Dropping such anchors would lose too much, since people rarely say a project's name.

Rescoring the existing cross-validated predictions with no retraining (train, 197):

| | current primary | kind/status ignored | category only (general_fact / DEFERRED / project) |
| --- | --- | --- | --- |
| tuned 4B | 116 | 156 | 159 |
| tuned 9B | 74 | 114 | 115 |
| Luna drafts | 88 | 99 | 99 |

40 of the tuned 4B's 81 misses differ only in `STATUS` vs `CLAIM`, in both directions (14 `CLAIM` → `PLANNED`,
17 `STATUS` → `CLAIM`), so the boundary itself is unclear rather than the model leaning one way. 38 misses are
already wrong at the category level. Luna's 62 general_fact → DEFERRED likely reflects fewer registered
attributes when its drafts were made (not checked).

**How deployed memory systems handle the same two questions** (vendor docs and secondary write-ups; no
independent head-to-head comparison was found):
- Linking to an existing entity: candidates are retrieved and an LLM judges with "no match" as the default
  (Graphiti dedupe prompts, Mem0's original ADD); a pending-review tier between auto-merge and new (Neo4j agent
  memory: 0.90 merge, 0.85 pending); no cross-type merges by default (Cognee); merges keep the union of source
  links so they can be undone. Pronouns are resolved at write time when the context allows, otherwise the text is
  kept with candidate antecedents (LycheeMemory V2, Redis agent-memory-server, Semantic Anchoring). No system
  drives wrong links to zero; they make links reversible.
- Status slot vs accumulated facts: most keep a small structured slot layer next to an append-only record
  (LangMem profile/collection, Memobase profile/events, Letta core/archival; Zep advises custom attributes only
  when structured fields are needed). The recent trend is to keep every fact and resolve change by links or at
  read time: Mem0 v3 (2026-04) dropped the LLM UPDATE/DELETE pass for ADD-only with linked memories, Supermemory
  marks `updates`/`extends` with `isLatest`, Graphiti invalidates instead of deleting, and DISCERN, CoMMA and
  APEX-MEM resolve at read time. The cost is stale values sitting beside new ones (mem0 issue #4956).
  Sources: Mem0 paper arXiv 2504.19413 and docs.mem0.ai/migration/oss-v2-to-v3; Zep arXiv 2501.13956;
  neo4j.com/labs/agent-memory; supermemory.ai/docs/concepts/graph-memory; help.getzep.com/entity-types;
  DISCERN arXiv 2611.15729; LycheeMemory V2 arXiv 2608.12990.

**Owner direction.**
1. After Durability, a first-stage reader sorts WRITE anchors into general_fact, DEFERRED or project, and each
   goes down its own pipeline.
2. Project pipeline: the bundle is unchanged (the Bundle Builder contract stands). Existing project candidates
   (name, aliases, short summary) go in as a separate input. The linker returns an existing project, NEW, or
   UNRESOLVED with its candidates attached; UNRESOLVED is kept, not dropped, and is attached later when a name
   appears or the owner confirms. Every link keeps its evidence and can be undone.
3. The project Extractor writes one self-contained sentence and the mention as it appears (or null). It no longer
   chooses `STATUS` or `CLAIM`.
4. Changed facts are not resolved at write time. Sentences accumulate with their time; reconciling them moves to
   the linker (which may mark that a sentence updates an earlier one), to read time, and to a nightly
   consolidation pass that rebuilds each project's current stage as a regenerable projection, merges duplicates
   and flags contradictions without deleting sources.
5. general_fact keeps its attribute slots.

This replaces step 2b's single `status` slot and its write-time SUPERSEDE transitions for projects. What gate
replaces `WRONG_TARGET` = 0 once links are reversible is open. The first test is the first-stage reader, which
the current labels can score; it needs its own preregistration.

**Owner note for later (2026-11-27), not opened.** When the DEFERRED and preference stores are built, their
extractors also output a short genre / category memo. The nightly consolidation then uses it: DEFERRED items that
pile up under one category are reviewed for promotion to project or general_fact, and preferences are grouped into
sub-folders by category. Nothing is implemented or preregistered for this yet.

### First-stage reader — preregistration (owner-approved, 2026-11-26)

**Question.** Does a tuned Qwen 4B sort WRITE anchors into general_fact, DEFERRED or project better than the
three-way split the tuned Extractor gives as a by-product?

**No fresh eval.** The owner first chose a new 30–40 anchor eval from unused conversations, but the 2026-11-04
episode build used all of `shared-main`; only one 12-message session has been added since. Instead nothing is
selected on cross-validation: model, prompt and settings are fixed here, so every anchor's held-out prediction is
an honest measurement. A check on fresh conversations runs separately once enough have accumulated.

**Gold and data.** Derived mechanically from the existing final labels: EXTRACTED gives its family
(general_fact or project), DEFERRED gives DEFERRED. 206 WRITE anchors: the 197 Extractor-queue anchors
(66 general_fact, 39 DEFERRED, 92 project) and the 9 Durability-queue anchors made WRITE by the 2026-11-26 review.
No new labels. The input is the Extractor's (anchor, evidence window, registered attributes); the target is one
word. The instructions restate the project standard, the registered-attribute rule and the DEFERRED categories
without the payload rules. Folds are reassigned over the 206 anchors with the same episode-grouped rule.

**Model and training, fixed.** Qwen3.5 4B bf16 LoRA with the Extractor recipe: r 16, alpha 32, lr 1e-4 cosine,
3 epochs, effective batch 8, seed 20261125, checkpoints during training. Episode-grouped 5-fold cross-validation
is run once; the final model is then trained on all 206 and scored once on the 11 old eval anchors (9 project,
2 general_fact) as a secondary reference only. The untuned 4B with the same prompt is scored once on train.

**References.** The tuned Extractor's by-product on train: 159/197 (81%); general_fact 48/66 (73%), DEFERRED
26/39 (67%), project 85/92 (92%), on the earlier folds. Luna drafts 99/197, handicapped by fewer registered
attributes at the time.

**Pass.** Both on the cross-validated predictions: overall accuracy at or above 85%, and recall at or above 75%
for each of the three classes. PASS makes it the first stage of structure v2; FAIL returns to the owner with the
confusion table.

**Known limits.**
- The general_fact / DEFERRED boundary (P3 activity vs routine, P4 opinion vs taste) is unclear in the labels
  themselves, so some errors there may not be the model's.
- DEFERRED has 39 anchors; one anchor is about 2.6 points of its recall.
- The gold came from the owner reviewing Luna's drafts, so errors both missed remain in it.

**First-stage reader — FAIL, returned to the owner (2026-11-26).** Cross-validated on the 206 anchors: 157/206
(76.2%); recall general_fact 45/67 (67%), DEFERRED 21/41 (51%), project 91/98 (93%). Both bars are missed
(85% overall, 75% per class). Rows are gold, columns predicted:

| gold \ predicted | general_fact | DEFERRED | project |
| --- | --- | --- | --- |
| general_fact | 45 | 11 | 11 |
| DEFERRED | 5 | 21 | 15 |
| project | 0 | 7 | 91 |

- The untuned 4B scored 46/206 (22%), almost everything DEFERRED or unparsed, so the gain is from tuning.
- The dedicated reader did not beat the tuned Extractor's by-product (general_fact 73%, DEFERRED 67%, project 92%
  on 197). Dropping the payload rules from the instructions did not make the three-way call easier.
- Errors sit on two boundaries: DEFERRED read as project (15) and general_fact vs DEFERRED (16 both ways).
  Project is never read as general_fact.
- Secondary reference, the final model on the 11 old eval anchors: 10/11 (one project read as general_fact).
- Setup: `scripts/memory-reader-tuning-data.js` builds the rows, `scripts/memory-reader-tune.py` reuses the
  Extractor's training loop; peak GPU 12.9 GiB, full training 27 minutes.

### Step 3a — general_fact path, zero-API scoring — preregistration (owner-approved, 2026-11-26)

**Question.** Of the proposals made by structure v2's general_fact path (first-stage reader → Extractor with the
family fixed to general_fact → HUMAN review), how many are wrong? The owner chose to narrow step 3 to
general_fact after the reader FAIL: proposals that reach review must be right; misses stay recoverable from source.

**Why offline.** `shared-main` had one episode in October and one in November (the owner is not using the paid chat
for now), and only four unlabeled episodes remain from June–July. So the run reuses labeled episodes and calls no
API. Two limits follow and are part of the verdict: upstream steps (anchors, Ambiguity, Durability) are not run —
their gold labels are used, so their errors are outside this score — and it is not an independent check.

**Input, fixed.** The 206 WRITE anchors of the reader preregistration.

**Path, fixed.**
1. Reader: the existing out-of-fold cross-validated predictions. Only anchors read as general_fact go on (50).
2. Extractor: the existing tuned 4B. Each anchor runs on the fold adapter (`4b-f0`…`4b-f4`) that did not train on
   it; the 9 Durability-queue anchors, absent from Extractor training, run on `4b-all`. The output is prefilled
   with `{"disposition":"EXTRACTED","semanticFamily":"general_fact",` so the family cannot change; the model
   writes the rest. An attribute outside the seven registered keys or a malformed output counts as wrong.
   The owner chose fixing the family over training a general_fact-only Extractor: in cross-validation, where the
   old Extractor kept general_fact on an anchor the reader got right, the attribute matched 38 of 39.
3. Scoring: mechanical wrong = the gold is not general_fact, or the attribute key differs from gold. The owner
   judges only key-matching proposals, one question: does the value mean the same as gold? Wording differences
   count as right.

**Pass.** Wrong-proposal rate (wrong ÷ all proposals the reader passed) at or below 20%, with at least 20
proposals. Misses (gold general_fact that never became a proposal) are reported, not scored. The 11 old eval
anchors (2 general_fact) run the same way as a secondary reference. PASS: step 3b (reading approved states into
the chat `<memory>`) is preregistered when the chat is in use again. FAIL: returns to the owner with the error
types.

**Known limits.**
- The reader's 90% precision was seen before this was written, so the open part is mostly whether the Extractor
  writes the value right.
- The 20% bar was set after seeing cross-validation numbers; a pass speaks for this data only.
- The owner wrote the gold and judges the values.
- No development DB writes and no review UI; scoring is offline.

**Step 3a — FAIL, returned to the owner (2026-11-26).** Train: 12 of 50 proposals wrong (24%, bar 20%) — 5 not
general_fact in gold (reader errors), 2 attribute-key mismatches, 5 values the owner judged different. 38 values
matched; 22 gold general_fact anchors never became proposals. All 50 parsed and every key was registered.
Eval reference: 1 of 3 wrong (a project read as general_fact). Owner's value rule, set during review: the same
referent with descriptive context dropped is the same; a broader referent (a named model reduced to its
category) or a dropped part of a listed value is different. One value was marked same with a wording note.
Deviation: the prefill ends with the opening quote of the next key, because cutting at the comma made the model
drop that quote; the family is fixed either way. Script: `scripts/memory-step3a.py`; scoring files are private
under `galpi-private/step3a/`. The owner observed that most different values trace to the evidence bundle; that
is open.

### Evidence belongs to the bundle — contract restored (owner, 2026-11-26)

The owner's contract: the Evidence Bundle Builder refines evidence around the anchor (Phase 10: the anchor is
fixed by code and the model returns only evidence IDs), and the Extractor receives that finished bundle and only
extracts. Formation loop step 1 replaced this with a fixed window ("the model finds anchors only and code attaches
evidence … this path does not call them") as a shortcut for a thin cloud loop, and every later step — the Luna
Extractor, the train labels' `evidenceTurnIds`, the Qwen Extractor, the reader and step 3a — inherited it: the
Extractor chose its context. That was never the contract and was not flagged when the Extractor became a tuning
target. ~~In structure v2 evidence selection belongs to the bundle; the reader and the family extractors do not
select evidence. The owner's evidence choices in the train labels stand in for refined bundles until the Bundle
Builder is run in the loop.~~ (Superseded by the terms below, 2026-11-27.)

**Terms, owner (2026-11-27).** The **bundle** is the set of turns the Bundle Builder selects around one anchor from
the whole episode, enough to judge that one target alone; it is the input of every later stage, and only the
Bundle Builder chooses it. **Evidence** is the turns inside the bundle that an extracted item explicitly draws on,
kept as its reference (EvidenceRef) when there is explicitly extracted material. So the Extractor may cite
evidence turns from its bundle; it does not choose the bundle. The owner's `evidenceTurnIds` in the train labels
are valid evidence labels in this sense — the error was using them as the bundle (step 3a-R), not labelling them. After the step 3a FAIL the owner rejected narrowing the design further before it has
been measured as designed.

### Step 3a-R — general_fact path on refined bundles — preregistration (owner-approved, 2026-11-26)

**Question.** With the evidence contract restored, does the general_fact path stay at or below 20% wrong
proposals?

**Refined bundle.** Anchor plus the owner's gold `evidenceTurnIds`, in turn order, in the same input shape as the
fixed window. Every general_fact and project gold set contains the anchor (158/158). DEFERRED gold sets are empty
(39), so a DEFERRED bundle is the anchor alone.

**Arms, both on the 50 step 3a proposals (the reader's out-of-fold general_fact reads, unchanged).**
- **R1, primary:** the Extractor retrained on refined bundles — same recipe, seed, 4B base and folds as the
  Extractor tuning; the target JSON is unchanged. Each proposal runs on the adapter that did not train on it,
  with the step 3a prefill.
- **R2, secondary:** the existing fold adapters with refined bundles as input (trained on windows, so the input
  is unfamiliar).

**Scoring and pass.** As step 3a: mechanical wrong (gold not general_fact, malformed, unregistered key, key
mismatch), the owner judges key-matching values with the step 3a rule; a value string identical to one already
judged keeps that mark. PASS: R1 wrong-proposal rate at or below 20% with at least 20 proposals. No API.

**Known limits.**
- The reader is not re-measured: its training on refined bundles would leak the label (an empty DEFERRED bundle),
  and a real Bundle Builder does not know the class. Its 5 errors carry over, so the value and key errors share
  the other 5 of the 10 allowed. The reader on real bundles waits for the Bundle Builder in the loop.
- Gold evidence is the owner's choice, an upper bound on what a Bundle Builder would give.
- The 20% bar and the reader's 5 errors were known before this was written.

**Step 3a-R — FAIL, decided before owner review (2026-11-26).** R1 (retrained on refined bundles): of 50 train
proposals, 8 are mechanically wrong (5 reader, 3 attribute key) and 3 values carry over the owner's step 3a
"different" mark because the predicted string is identical — 11 wrong at least, over the 10 allowed, so the 20
values left unjudged cannot change the verdict. R2 (existing adapters, refined input): 9 mechanical (5 reader,
4 key) plus 5 inherited "different". All 53 outputs parsed in both arms; one key per arm was unregistered.
Training: folds 15 minutes each, all 18 minutes, peak 11.8 GiB, checkpoints every 5 steps (the original Extractor
CV ran without; resume equivalence was checked there). Of step 3a's 5 different values, 3 came out unchanged with
the owner's own evidence as the bundle, so for those the missing value detail is not explained by the window.
Scripts: `scripts/memory-step3a-r-data.py`, `scripts/memory-step3a-r.py`.

**Correction (owner, 2026-11-27): the refined bundles were not contract bundles.** The owner's `evidenceTurnIds`
were chosen while the whole window was visible: they cite the turns that state the fact, not the context needed to
judge it (median 1 turn). Under the contract a later stage judges from the bundle alone, so a bundle must carry
the context that decides the target's meaning (Phase 10: "Conditions, exceptions and corrections that determine
one target's meaning remain its evidence"; anchor contract 4: "enough source text to distinguish that target").
Step 3a-R therefore measured citation-only input, not the designed bundle, and its FAIL does not speak for the
contract. No gold for contract bundles exists yet.

### Contract-bundle gold — owner-reviewed (2026-11-27)

**Method.** The 72 general_fact anchors of steps 3a/3a-R were given to the assistant with their whole episode
(not a window) and without the train labels. For each anchor it chose the bundle — the turns needed to judge that
one target alone — with a one-line reason; the owner chose to have the assistant select rather than author them.
The owner then reviewed every bundle with the anchor, the bundle text, the reason and the ±2 neighbouring turns
left out, marking OK or turns to remove/add. Private files: `galpi-private/bundle-gold/` (`bundles-reviewed.jsonl`
keeps the assistant's selection beside the reviewed one).

**Result.** 54/72 OK unchanged, 18 trimmed (24 turns removed), 0 additions. Mean bundle size 3.19 → 2.86 turns;
anchor-only bundles 7 → 15. Every correction removed context that did not change the target's meaning (a turn
about another object, or background the anchor already closes); none found missing context. The owner kept two
wider bundles on purpose so a later stage can still read them as part of a purchase project instead of being
forced into general_fact, and noted one bundle where the preceding question is what makes the anchor readable.
The owner also observed that the Builder's one-anchor-one-bundle shape — several bundles over the same turns,
one per storable state, rather than several extractions from one bundle — works as designed.

**Status.** This is the first contract-bundle gold. It is owner-reviewed but assistant-proposed, so it may lean
toward the assistant's choices; it covers general_fact anchors only. A first apply dropped three of one item's four removals (turn IDs written without the `m` prefix); the
assistant's cross-check caught it and the counts above are after the fix. The owner later
clarified one target (preference for a sound within a genre, not for the song the turns name); its bundle stands.

### Step 3a-B — general_fact path on contract bundles — preregistration (owner-approved, 2026-11-27)

**Question.** If the fixed window is replaced by the contract bundle and nothing else changes, how many of the
general_fact path's proposals are wrong? Step 3a measured the path on the window; this run changes only the
input, so a difference is attributable to the bundle and not to retraining.

**Input, fixed.** The 72 anchors of the contract-bundle gold, with their owner-reviewed bundles: the 67 train
anchors whose gold is general_fact (45 that became step 3a proposals, 22 that did not) and the 5 train anchors
the window reader passed as general_fact whose gold is DEFERRED. The 3 eval anchors have no bundle and are not
run.

**Path, fixed.** Same models, instructions, attribute list and anchor field as step 3a; only the `evidence` list
changes — from the window turns to the bundle turns, in episode order, with the same fields (`turnId`, `role`,
`text`, `createdAt` from the source message).
1. Reader: each anchor runs on the reader fold adapter (`reader-tuning/cv/f0`…`f4`) that did not train on it.
   Only anchors read as general_fact go on.
2. Extractor: the step 3a adapter assignment (fold adapter that did not train on the anchor; `4b-all` for the
   Durability-queue anchors) and the same prefill, so the family cannot change.
3. Scoring: step 3a's rule. Mechanical wrong = gold not general_fact, malformed, unregistered key, or key
   mismatch. The owner judges the value of key-matching proposals with the step 3a value rule. A value
   string-identical to the step 3a value for the same anchor inherits the owner's step 3a mark; only new strings
   are judged.

**Pass.** Wrong proposals ÷ all proposals at or below 20%, with at least 20 proposals — the step 3a bar.

**Reported, not scored.**
- Side-by-side with step 3a on the same anchors: proposals, wrong by type (reader / key / value), misses.
- The reader's reading of all 72 anchors (how many of the 67 gold general_fact are read so, how many of the 5
  DEFERRED still pass).
- Evidence: the turns the Extractor cites (`evidenceTurnIds`) against the owner's train-label `evidenceTurnIds` —
  overlap, and whether each cited turn lies inside the bundle.

**Outcomes.** PASS: the bundle is shown to carry the path on this data; the next step is the Bundle Builder itself
(producing these bundles from the episode), then bundle gold for the other families, preregistered separately.
FAIL: returns to the owner with the error types. If the errors look like the models meeting a shorter input than
they were trained on, retraining on bundles needs bundle gold for every family first; that is the owner's call,
not an automatic next step.

**Known limits.**
- Both adapters were trained on windows; bundles are shorter (mean 2.86 turns). A FAIL can be train/test mismatch
  rather than the contract.
- The other 134 WRITE anchors have no bundle and are not run. On the window none of them was read as general_fact;
  on bundles some might be, so the wrong-proposal rate here can be optimistic.
- The bundles are owner-reviewed gold, not Builder output: this measures the path given correct bundles.
- The owner wrote the gold, reviewed the bundles and judges the values; not an independent check. Values are
  judged knowing step 3a's result.
- No API calls, no development DB writes. Script and outputs private (`galpi-private/step3a-b/`), never printing
  conversation text or values.

**Step 3a-B — FAIL, decided before owner review (2026-11-27).** 49 proposals. Mechanical wrong 8 (reader 4: gold
DEFERRED read as general_fact; key 4). Of the 41 key-matching values, 27 are string-identical to step 3a and
inherit its marks — 4 of them marked different — and 14 are new. 8 + 4 = 12 wrong already (24.5%, bar 20%: at
most 9 allowed), so the 14 new values cannot change the verdict and were not required for it.
- Reader on bundles: 45/67 gold general_fact read as general_fact (11 DEFERRED, 11 project) and 4/5 gold DEFERRED
  still passed — the same totals as on the window; 48 of the 49 proposals were step 3a proposals too.
- Key mismatches 2 → 4; the two step 3a ones recur.
- Values: 4 of step 3a's 5 different values came back word for word with the reviewed bundle as input.
- Evidence (report-only): every one of the 66 cited turns lies inside the bundle; 49 of them are in the owner's
  train-label evidence, which the proposals cover 49 of 54.
- Reading, with the known limits above: on these anchors the input change did not move the reader and did not
  repair the values the owner had traced to the bundle; the models were trained on windows, so this does not yet
  separate "the bundle does not help" from "models trained on windows do not use a bundle". Script
  `scripts/memory-step3a-b.py`.

**Step 3a-B error review with the owner (2026-11-27).** The 8 errors that recur or are new (4 values, 4 keys) were
read against their bundles. In all 8 the information needed was inside the bundle. Three values copy the anchor
span and drop the referent the bundle names; one keeps the user's words and drops the identifying detail that only
the assistant turn states, although the Extractor cites that turn. The owner agreed these four are Extractor
failures to write a self-contained value, not bundle failures. Two key errors read "what I own" as preference (as
in step 3a); two flipped key only on the shorter bundle input. The owner holds a phone written as possession where
primary_phone is registered to be wrong. Count: 25 of the 45 key-matching values are verbatim spans of the anchor
against 18 in gold; 22 of the 66 general_fact train labels are verbatim, some legitimately (short names). The owner's
direction: the cause looks like training, but plain supervised training alone will not reach the intended
behaviour. Next approach open.

### Step 3a-C — general_fact Extractor with a referent field and a self-containment check — preregistration (owner-approved, 2026-11-27)

**Why.** Step 3a-B showed the values fail by leaving out a referent the bundle names. One generation currently has
to find the referent, put it in the value and make the value read on its own, with a single target sentence as the
only signal, and a third of the targets are anchor spans. Two changes the owner chose (1+2) address the cause
directly: the output names the referent before the value, and a separate stage checks that the value stands alone.
Making a sentence stand alone is treated as its own task in the literature — Choi et al. 2021, "Decontextualization:
Making Sentences Stand-Alone" (TACL); Chen et al. 2023, "Dense X Retrieval" (a separately trained propositionizer).
Per structure v2 (per-family extractors), the owner chose to train a general_fact-only Extractor this time. The owner
confirmed the referent definition, the check seeing only `attributeKey` and `value`, and hold-without-rewrite.

**Labels (before any training).**
1. The 67 gold general_fact anchors get a `referent` — what the state is about, as words a reader without the
   conversation understands (e.g. a named thing, a genre, a field), or null when the value is the thing itself.
2. Gold values that do not stand alone are rewritten to include their referent; values that legitimately are short
   names stay. The assistant drafts both, marking each change; the owner reviews all 67. These become the training
   and scoring gold; the step 3a marks are not inherited for changed gold.
3. Self-containment gold for the check: every reviewed gold value is a positive. Negatives are the step 3a / 3a-R /
   3a-B predicted values the owner marked different for a dropped referent, plus values the owner marks NOT
   self-contained in a short pass over the remaining predicted strings. Assistant drafts, owner decides.

**Extractor.** Qwen 4B LoRA, general_fact only, input = the reviewed contract bundle (training and scoring use the
same input kind, which removes step 3a-B's window/bundle mismatch). Output
`{"payload":{"attributeKey","subject":"USER","referent","value"},"evidenceTurnIds"}`; no family field. 5-fold
cross-validation; same hyperparameters as the extractor tuning (r16, α32, lr 1e-4 cosine, 3 epochs, effective
batch 8, seed 20261125) — not tuned on this data.

**Amendment before any run (owner, 2026-12-08): folds.** The reader data's `fold` is episode-grouped and puts 50
of the 67 anchors (one music conversation) in fold 0, so fold 0 would be scored by a model trained on 17. Folds are
instead built from groups of anchors whose bundles share a turn (35 groups, largest 6), assigned to 5 folds
deterministically (groups sorted by size then first itemId, each to the currently smallest fold) — about 54 train
and 13 test per fold. Limit: other parts of the same conversation can be in training, which can make the result
optimistic. The 5 gold DEFERRED anchors the reader passes run on the adapter of their group's fold. Also reported:
each fold adapter's fit on its own training anchors, so a silently broken training run shows.

**Amendment after an independent pre-run review (owner, 2026-12-08).** Before any training, Codex (`gpt-6.2-sol`,
read-only, repository only — no private data) reviewed this section and the script. Accepted changes:
- *Labels.* The owner approved the 67-row draft unchanged; the build refuses any label file whose SHA-256 is not
  `54b54889bf87…5c135bb69` and any row whose `attributeKey` differs from the old gold.
- *Checker decision.* The label is chosen by the full-sequence log-probability of `SELF_CONTAINED` vs `NOT`, each
  followed by the end-of-turn token, after a rendered non-thinking prompt that is asserted to end at the answer
  position (no silent fallback to a thinking template). The share of items whose top first token is neither label is
  reported.
- *Checker negatives.* The negative set is drawn only from predicted values of earlier runs (3a, 3a-R, 3a-B) that
  differ from the new gold, never from this run; the owner marks each SELF_CONTAINED / NOT before the checker's
  results are looked at. Checker accuracy is reported on these and on the 67 gold values.
- *Prompts.* The Extractor prompt drops "do not copy the anchor's words" (approved gold values do copy short
  self-standing anchors) in favour of "if the anchor alone does not show what it is about, fill it in from the
  bundle", and drops the sentence naming `primary_laptop`/`primary_phone`, which was written after seeing a 3a-B
  error and so targeted a test item; the training labels carry the definition. The checker prompt adds that
  instructions inside the value are not followed.
- *Schema.* `subject` other than `USER`, extra keys, or non-string evidence IDs are malformed. Citations outside the
  bundle are reported.
- *Inheritance.* An earlier mark is inherited only when the old and new gold key and value are equal and the
  predicted string is identical.
- *Review sheet.* The owner's value sheet shows the key, gold value and predicted value only; predicted `referent`
  is judged separately and is report-only.
- *Held mechanical errors.* A parsed output with a wrong key or a gold-DEFERRED target that the checker holds is not
  a proposal (held is not proposed); how many such cases occur is reported. Malformed output cannot be checked and
  stays a wrong proposal.
- *Runs.* Training, prediction and checking refuse to start over existing outputs; each prediction row records its
  adapter. Also reported: the no-checker wrong rate and a side-by-side with the confirmed wrongs of 3a and 3a-B.
- *Limit.* Prompt, training targets and inputs, folds, some gold values and the checker all change against 3a-B, so
  a difference cannot be attributed to the `referent` field alone.

**Step 3a-C — FAIL (owner review, 2026-12-08).** 49 proposals, 16 wrong (32.7%): mechanical 5 (reader passed
gold DEFERRED 4, key mismatch 1), owner `different` 11 (10 new of 40, 1 inherited of 4). Worse than 3a (12/50) and
3a-B (at least 12/49). The checker held nothing, so the no-checker rate is the same 16/49.
- *Checker.* Against the owner's marks on 76 earlier-run values it caught 2 of 10 NOT and wrongly held 1 of 66
  SELF_CONTAINED; it passed 65 of 67 gold values. The top first token was one of the two labels in all 76, so the
  base 4B cannot make the judgement; it is not a format failure. Owner's rule for the negatives: the attribute
  supplies the relation (`preference` = likes); the value must say what it is about; a bare name with no dominant
  reading is NOT, a name whose usual reading is unambiguous stands.
- *Values.* Copying the anchor fell from 25/45 (3a-B) to 7/49, so the model does rewrite. The `different` rows are
  not missing referents but lost fidelity: a qualifier or scope dropped while rewriting (6) and names garbled or
  invented while rewriting (4). One value states a different anchor that shares the bundle.
- *Training fit.* Every fold fitted its own training anchors (parse and key 100%, exact value 17–24 of 53–55), so
  the run itself was not broken.
- Four rows whose gold gained clarifying words or examples at label review were judged `same` without them. The
  owner marked only `different`; blank rows and one "not different, awkward wording" were recorded as `same` under
  the sheet's rule (raw sheet kept privately). The outcome does not depend on that reading.
- Before the run, a Codex audit (`gpt-6.2-sol`, repository only) of the reader, Durability and Extractor tuning
  FAILs found no implementation bug that could have produced a false FAIL; fold/adapter pairing, duplicates, data
  timing and schema validity were then checked directly against the private artifacts.

**Self-containment check.** Base Qwen 4B (no tuning) sees only `attributeKey` and `value` — no conversation — and
answers `SELF_CONTAINED` or `NOT`. `NOT` holds the proposal (not proposed, kept, recoverable from source); no
rewrite loop in this step. Its prompt is fixed before scoring and not changed after seeing results.

**Path.** Reader (step 3a-B's bundle-input fold predictions, reused) → general_fact Extractor → check → proposal.

**Scoring.** As step 3a: mechanical wrong = gold not general_fact, malformed, unregistered key, key mismatch; the
owner judges values of key-matching proposals against the reviewed gold with the step 3a value rule. A held
proposal is not a proposal (counted as a miss).

**Pass.** Wrong ÷ proposals at or below 20% with at least 20 proposals (the step 3a bar). Holding cannot pass a run
by emptying it: below 20 proposals is FAIL.

**Reported, not scored.**
- The same run without the check (Extractor alone) — separates what the referent field and the check each do.
- The check against its gold (accepts on positives, rejects on negatives), and how many held proposals the owner
  would have judged same.
- Values that are verbatim anchor spans, before and after; misses; side-by-side with step 3a and 3a-B.

**Known limits.**
- 67 training anchors (about 54 per fold): small; a FAIL can be data size.
- The owner writes and reviews every gold, the check's gold included, and judges the values; not independent.
- Only general_fact; the 134 other anchors are not run (as step 3a-B), so the rate can be optimistic.
- Bundles are owner-reviewed gold, not Builder output.
- No API calls, no development DB writes; data and outputs private (`galpi-private/step3a-c/`).

## Storage topology and authority

| Current code/store | Present authority | Phase-1 treatment |
| --- | --- | --- |
| `messages` (`server.js`) | Durable conversation source; only embeddings are updated after insert | First and only EvidenceRef resolver |
| Topic Markdown QA-LOG (`lib/topic-store.js`) | Saved Q/A source with stable `qaId` | No resolver yet |
| `note_chunks` (`lib/topic-chunk-store.js`) | Rebuildable retrieval/index representation | Not an owning source |
| Promoted library attachment blob (`lib/attachment-library.js`) | Durable attachment source after explicit promotion | No resolver yet; temporary attachments remain temporary |
| `attachment_documents` / `attachment_chunks` | Parsed, rebuildable representations | Not owning sources |
| `assistant_tasks`, reminders, series | Operational commitments and lifecycle truth | No resolver; router cannot grant commitment |
| `schedule_history` Markdown | Projection from task DB state | Not an owning source |
| `note_edges` | Semantic association | Not derivation provenance |
| `auto_save_decisions`, retrieval shadows, memory-inference observations | Policy/access/evaluation traces | Not memory truth or ingress candidates |
| `_system/memory.md` | Legacy privileged memory state | Not this registry |

Canonical constraints: source evidence remains separate from interpretation and derived state; ordinary revisions do not rewrite source history; provenance differs from semantic association and access traces. Direct source/QA anchor retrieval and bounded reader-context reconstruction remain available without EvidenceRef registration. The read path is untouched.

## Phase-1 boundary

Schema v29 adds `memory_evidence_refs(evidence_id, source_domain, source_key, locator, source_version, content_sha256, created_at)`. Its address tuple is unique and non-null; v1 conversation addresses use empty locator/version. `evidence_id` is `ev1_` plus lowercase SHA-256 of UTF-8 `xion-evidence-ref-v1\0domain\0key\0locator\0version`. It is independent of SQLite rowid. `content_sha256` is SHA-256 of the owning message's exact UTF-8 content. It is integrity metadata; neither content nor embeddings are copied into the registry. `created_at` records registry materialization time, not a canonical valid/knowledge-time model (§54.4 remains open).

The only registered source resolver is `conversation_message`. Its key is the canonical positive decimal form of `messages.id`. It reads `id`, `session_id`, `role`, `content`, and `created_at`, computes the content hash, and rejects missing messages. Registration is idempotent for the same address and unchanged content. A changed owning message, conflicting registered hash/address, unsupported domain, noncanonical key, or nonempty conversation locator/version fails closed; no silent rebind occurs. The resolver returns content to its in-process caller for future replay, but the registry table never stores it. This phase does not migrate existing messages into EvidenceRefs.

## Accepted candidate and router

The post-extraction ingress is an **already accepted** candidate, distinct from `research_memory_inference_observations`:

```json
{
  "schemaVersion": 1,
  "semanticFamily": "developer_registered_family",
  "payload": {},
  "sources": [{ "sourceDomain": "conversation_message", "sourceKey": "1234" }]
}
```

The router validates the fixed top-level shape, bounded family name, plain JSON-compatible payload, and nonempty source list. It requires a developer-supplied `Map` handler, resolves/registers **all** sources in one SQLite transaction, then dispatches `{ candidate, evidenceRefs }`. A bad source prevents all source bindings and handler execution. An unregistered family fails before registration; there is no generic fact or other fallback. No production semantic-family handler is registered in Phase 1. Neither extraction nor this router selects transition target/change, projection, memory-worthiness, or operational permission. Handler-side derived-state/provenance commit semantics remain for the next phase.

This is deliberately not wired into chat, auto-save, attachment, task, mail/news, or Local Memory Inference research paths. No Derived-State, hypothesis, provenance-edge, or projection table is added. The first real semantic family should determine the minimum persistent state/provenance shape; its producer adapter can later call this router. The existing direct retrieval path remains independent.

## Checks and failure behavior

Focused tests cover canonical IDs and addresses, migration/unique constraints, idempotent and integrity-checked conversation resolution, atomic multi-source binding, fail-closed candidate/handler dispatch, and unchanged owning message rows. `npm test` checks existing production behavior. These tests use only local SQLite and synthetic candidates; no model, network, Vault, or production DB is involved.

## Phase 2 — General Fact storage core

The Phase-1 statements above preserve that phase's boundary. Phase 2 adds a narrow `general_fact` core under canonical §§42.2–42.4, 50.4 C1/C2 and 51.4–51.5. It is a provenance-backed derived claim/state, not a Projection or an unrestricted memory bucket. Preferences, routines, relationships and operational commitments are not routed into this family.

All storage modules live together in `lib/memory-storage/`: `evidence-registry.js`, `router.js`, `general-fact.js`, the Phase-3 `general-fact-review.js`, and the Phase-4 `review-ui.js`. Existing schema v29/v31/v32 remain in `lib/database-migrations.js`; future storage changes follow the migration boundary below. No production candidate producer or registered production handler is connected; existing retrieval and source ownership are unchanged.

### Future migration boundary — owner decision, 2026-09-30

Unconnected LTM development must not require a Pi schema upgrade or block lecture-note deployment. Existing shared migrations v29, v31 and v32 retain their SQL, numbers and application history; they are not removed, renumbered or skipped. V31/v32 add family-local tables and indexes only, without rewriting existing conversation/lecture data or activating a production memory path. Their actual Pi application status is not established by this decision.

Starting with the next LTM schema change, migrations and an independent module-version record belong under `lib/memory-storage/`, rather than consuming another shared `schema_version` number. Apply them explicitly to a separate development/test SQLite DB. Do not import or execute that migration runner from production server startup. A Pi application path requires a separately approved production-integration step; deploying unrelated features must not apply these future LTM changes.

This separates schema release timing, not source authority or the selected production storage topology. It does not require a second production database or copy owning evidence. Development fixtures remain synthetic or separately authorized. No empty migration runner/version table is introduced now; implement the narrow module runner with the first actual module migration. Production migration numbering remains available to lecture-note and other production work.

### Accepted ingress and target identity

The upstream flow remains source episode → Bundle Builder → Ambiguity/Escalation → Durability → Extractor → accepted structured candidate. Source/bundle ambiguity concerns the candidate's meaning; later change classification concerns its relationship to an existing derived state. `WRITE` is permission to enter durable formation evaluation, not permission to mutate state. This phase implements only the handler boundary after extraction, not those upstream stages.

```json
{
  "schemaVersion": 1,
  "semanticFamily": "general_fact",
  "payload": {
    "subject": "USER",
    "attributeKey": "primary_laptop",
    "value": "Intel MacBook Pro"
  },
  "sources": [{ "sourceDomain": "conversation_message", "sourceKey": "1234" }]
}
```

V1 accepts only `USER`, developer-registered **SINGLE** attributes and string claim values. The initial registry contains only `primary_laptop`: the device the user identifies as their primary laptop. This does not establish a separate device/entity identity. Strings are preserved without inferred aliases or semantic normalization. Generic scope, arbitrary subjects, SET-valued/contextual/conditional facts and runtime-invented attributes are unsupported. Additional attribute-specific semantic validation remains open.

The identity key is `(general_fact, USER, attributeKey)`; value is excluded. A target without a current state proceeds to formation evaluation, not automatic CREATE. A target with a current state requires replay/change evaluation. An incompatible or broken state history fails closed rather than selecting a latest row.

By owner decision, `payload.value = null` is also accepted as a **no-replacement review candidate** (for example a retraction). Null is never persisted as a fact value. CREATE, SUPERSEDE and REVISE require a nonblank string (maximum 2,000 JS characters); null does not automatically select INVALIDATE. The registry and SQLite timestamps are materialization/source metadata only; §54.4 remains open/unadopted.

### Replay, proposal and validation

`createGeneralFactHandler` requires explicitly supplied `proposeTransition` and `validateTransition` functions. There is no default model, heuristic classifier, automatic approval, API call, or generic fallback. Local-model use remains an open implementation direction. A valid proposal JSON object is not proof that its semantic judgment is correct; tests inject synthetic judgments only.

The handler binds sources via the existing router and persists a pending candidate. Its immutable in-process replay package contains the candidate, current state, original support, slot transition/state history, other unresolved candidates, and the actual owning-message content resolved through EvidenceRefs. Correction/invalidation evidence is identified separately. Replay reads the complete slot history in v1; bounded selection can be added if measured input size requires it. V1 does not represent assumption-bearing claims, so `assumptions` is empty; this is not a replacement for the canonical assumption/provenance model.

Proposal shape is `{ changeClass, transition, evidenceIds, rationale }`; validation returns `{ approved, reason }`. Selected support must be present in the replay and include at least one incoming candidate EvidenceRef. This is structural binding, not proof of independent evidence or semantic support. The configured domain validator must judge support and change meaning. All canonical change distinctions remain named: EXPANSION, WORLD_UPDATE, CORRECTION, ADDITIONAL_CONTEXT, CONTRADICTION, TEMPORAL_SCOPE_CHANGE, INTERPRETATION_REVISION, AMBIGUOUS and UNRESOLVED. No string comparison chooses a class.

| Executable proposal | V1 constraint / effect after approval |
| --- | --- |
| CREATE | No current state; `changeClass = null` means initial formation, not a new change class; create string claim |
| SUPERSEDE | WORLD_UPDATE; preserve earlier state as valid history |
| REVISE | CORRECTION with replacement; earlier claim is corrected, not valid previous-world history |
| INVALIDATE | CORRECTION; invalidate current claim without fabricating a replacement |
| NO_CHANGE | Explicit non-null change classification and approval; record evaluation while preserving current state and its original support |

EXPAND, FORK and KEEP_AMBIGUOUS execution is not implemented. Such proposals fail closed and remain pending with their actual classification; they are not silently mapped to overwrite or a different change class. Future family extensions must decide their representations. The SINGLE implementation is not a claim that canonical R2 disallows multiple hypotheses.

### Initial development approval boundary — owner decision, 2026-09-30

For the first connected General Fact development workflow, the semantic proposer produces an evidence-backed transition proposal; code checks its shape, EvidenceRef bindings, supported transition constraints and replay snapshot integrity; the repository owner reviews and approves the **semantic judgment** before atomic commit. A model proposal, structurally valid JSON or successful mechanical checks alone must not authorize commit. Until that HUMAN approval is supplied, the candidate remains pending and the stable state is unchanged.

Approval applies to the reviewed proposal and replay snapshot. A changed snapshot requires fresh review rather than carrying approval to a different target/evidence package. The existing stale-replay check remains mandatory.

This selects the initial development authority boundary, not a permanent requirement to manually approve every future memory. Automatic semantic approval conditions remain OPEN and must be evaluated against the actual proposer/validator before adoption. Local-model use remains an option. Phase 3 implements the review persistence/decision backend and Phase 4 adds its development-only browser interface; Phase 5 adds the provider-neutral mock-tested proposal path; Phase 6 adds the explicitly invoked Luna development adapter. Production remains unconnected. Synthetic test callbacks are not production approval authority. This decision instantiates canonical §42.2 SI-10 / §42.6 without changing their shared transition semantics.

The owner has also accepted three development review choices:

| HUMAN choice | Meaning and effect |
| --- | --- |
| Approve | Accept the proposed semantic judgment and transition for the reviewed snapshot; commit is permitted only after the existing mechanical and snapshot checks pass |
| Hold | Evidence is insufficient to judge; preserve the stable state and pending candidate/evidence without commit |
| Reject proposal | Judge this transition proposal wrong; preserve the stable state and pending candidate/evidence for possible later evaluation without commit |

Hold and rejection remain distinguishable review decisions, even though both leave the candidate pending. Rejection is not source deletion, candidate disposal, a new NO_WRITE triage decision, or automatic INVALIDATE of the existing claim. These are review-contract choices, not new derived-state statuses; their persistence is implemented in Phase 3 and their development browser interface in Phase 4.

The owner has accepted four information groups for each proposal review:

| Review information | Required content |
| --- | --- |
| Incoming candidate and evidence | The accepted structured candidate and inspectable owning-source text for its bound EvidenceRefs |
| Existing fact and support | The current claim (or explicit absence of a current claim) and inspectable original support evidence |
| Proposed change and resulting state | The proposed change class/transition and the state that would result if approved and committed; clearly marked as a proposal, not an already-written fact |
| Judgment rationale | Why the proposer classified this as a world update, correction or other named class; rationale is a proposed interpretation, not approval authority |

These are presentation groups, not a reduction of the replay package. Relevant history, unresolved candidates and known counterevidence already present in the replay must remain inspectable, consistent with canonical §42.2 SI-7: derived summaries alone are insufficient. The reviewer must be able to check original source evidence rather than having only a model summary available. Phase 3 binds a review to the replay fingerprint without copying source text; Phase 4 presents these groups and the remaining replay details.

### Physical state and provenance — schema v31

| Family-local table | Responsibility |
| --- | --- |
| `memory_general_fact_candidates` | Accepted candidate/address JSON, bound EvidenceRef IDs, PENDING/COMMITTED status, latest pending diagnostic, proposal and validation record |
| `memory_general_fact_states` | Immutable string claim versions; one version per creating candidate |
| `memory_general_fact_transitions` | Ordered slot revisions, previous/next state identity, operation/change class, replay SHA-256 |
| `memory_general_fact_transition_evidence` | EvidenceRefs supporting that transition |

No owning message content is copied into these tables. Candidate/state values are derived representations; evidence content is resolved in memory only. Candidate identity is `gf_candidate_` plus SHA-256 of `xion-general-fact-candidate-v1\0` and recursively key-sorted canonical candidate JSON (array order preserved, source address defaults explicit). Identical accepted candidates are idempotent. State/transition UUIDs are opaque family-local identities, not evidence addresses.

State status is reconstructed from the validated transition chain: CURRENT, HISTORICAL after SUPERSEDE, CORRECTED after REVISE, INVALIDATED after INVALIDATE. Invalidation leaves no current claim; earlier versions remain. NO_CHANGE has no new claim version and does not silently attach additional support to the current claim. The original support of a state is the evidence of its introducing transition. This narrow source→claim and prior-state→transition lineage does not implement a cross-family dependency graph, projections, or downstream invalidation propagation.

Commit re-reads and compares the complete canonical replay snapshot, including owning-source integrity, before writing. A stale or tampered package fails closed. State version, transition, supporting EvidenceRefs and terminal candidate status commit in one SQLite transaction. Provenance failure rolls all those writes back; the pending candidate and bound source remain. Denied validation or evaluation exceptions preserve the stable state and unresolved candidate. A replay failure also preserves the already-bound candidate. Pending diagnostics retain the latest evaluation, not a multi-attempt audit engine.

### Verification and remaining integration

Synthetic SQLite tests cover USER/attribute/value boundaries; null retraction; source binding and unchanged owning rows; replay of original support and counterevidence; required semantic callbacks; CREATE/SUPERSEDE/REVISE/INVALIDATE/NO_CHANGE; unsupported proposals; idempotence; stale/tampered replay; source integrity; atomic provenance rollback; and invalid slot histories. Migration tests cover schema-30 upgrade, repeat migration, uniqueness, foreign keys and transition mapping constraints.

## Phase 3 — Durable proposal review and HUMAN decision backend

`createGeneralFactReviewStore(db, evidenceRegistry)` in `lib/memory-storage/general-fact-review.js` reuses the family core for replay, structural proposal checks and atomic commit. Schema v32 adds only `memory_general_fact_reviews`; no production route, model/provider, browser UI or source adapter is added.

The review row stores an opaque review UUID, candidate ID, canonical proposal JSON, replay SHA-256, proposal SHA-256, and package SHA-256. The package hash binds schema version 1, candidate ID, replay hash and proposal hash using the core's key-sorted canonical JSON. It also stores materialization time, optional HUMAN reason, decision time and the approved transition ID. It does not store owning-message text or a raw replay-content copy; proposal values/rationale are derived representations, not a second owning source.

| Backend operation | Contract |
| --- | --- |
| `create({ candidateId, replaySha256, proposal })` | Require an existing pending candidate, current exact replay hash and mechanically valid/supported proposal; persist a new review attempt without commit |
| `get(reviewId)` | Return integrity-checked review metadata and proposal; approved records must match their own committed candidate/transition/snapshot |
| `read(reviewId)` | Reconstruct the replay from owning sources, require the stored replay hash, and return the full in-process replay plus a clearly marked proposed-state preview |
| `listPending()` | List undecided review IDs for pending candidates, ordered by materialization time and review ID |
| `decide(reviewId, { choice, packageSha256, reason? })` | Accept only APPROVE, HOLD or REJECT_PROPOSAL for the exact reviewed package; no proposal/validation override fields |

Pending review resumes after SQLite reconnect without calling a proposer again. If the current replay no longer reproduces the stored fingerprint, `read` and approval fail closed: they do not substitute current content into an old review. The old fingerprint/proposal remains audit metadata; a fresh review must be created against the changed snapshot. The v1 full-slot replay fingerprint includes unresolved-candidate context as well as state/source integrity, so changes there may also invalidate a pending review.

APPROVE rechecks the current replay and executes the existing commit in the same outer SQLite transaction as the HUMAN decision/transition link. A failed provenance insert or decision write rolls back all state, transition, candidate-terminal and decision changes. No successful approval record can be left without its committed transition, and no review-path transition can survive failure to record approval.

HOLD and REJECT_PROPOSAL record distinct decisions and leave the candidate pending with `HUMAN_HOLD` or `HUMAN_REJECT_PROPOSAL`; they do not mutate stable state or remove evidence. They may be recorded against the reviewed fingerprint without granting mutation authority, even if that snapshot has since become stale. Every submitted review decision is immutable through this backend. An identical choice/reason/package retransmission returns the existing record without another commit; a conflicting retransmission fails closed. A held/rejected attempt can be followed by an explicitly created new review; old decisions are retained, and no automatic requeue or proposer retry occurs. Other undecided reviews for an already-committed candidate cannot grant a second approval.

The `decide` entry point is for a trusted repository-owner review adapter. It records HUMAN choices; it does not authenticate a caller or establish that an arbitrary program's boolean came from a human. A future UI/adapter must enforce owner authority and route initial development commits through this review boundary. The existing lower-level core/callback seam remains available for synthetic tests and trusted code, and is still not wired into production.

Focused synthetic tests cover no-write review creation, restart/resume, source-copy absence, proposal/package integrity, choices, immutable/idempotent decisions, current/stale snapshots, source integrity, competing reviews, proposed invalidation, approval/transition audit binding, and transaction rollback in both directions. Migration tests cover schema-31 upgrade, repeat migration, foreign keys and complete decision constraints.

The Phase-4 interface below implements the development review adapter. Evaluation of the actual semantic proposer (local model remains an option) remains next, followed by production ingress only after its gates are specified. Automatic semantic approval, active elicitation, Projection and Context Assembly remain outside this implementation.

## Phase 4 — Development-only owner review UI

`lib/memory-storage/review-ui.js` is a standalone Node HTTP server bound to `127.0.0.1:8766`, using the existing Phase-3 store. It opens an explicitly supplied, existing development database; it neither runs migrations nor constructs candidates/proposals. There are no model/provider calls, production routes, Pi deployment, new schema or production DB/Vault integration.

```sh
npm run review:memory-general-fact -- \
  --development-db /private/development-directory/general-fact-development.db
```

The example directory is operator-supplied, not a new default runtime path. The DB must live outside the repository in an owner-private directory (0700), be an owner-private regular file (0600, no hard links), and have that explicit development filename. Real paths are checked, and only the seven existing development `messages`/LTM tables are permitted. Missing schemas and production-shaped DBs are rejected without automatic repair or migration. Synthetic fixtures are used for UI verification; pointing at a production DB is not authorized by this command. Existing developer setup must prepare the LTM schema, owning-message fixtures and persisted proposals before review.

The Korean browser view presents incoming candidate/source evidence, current claim/original support, an explicitly uncommitted transition/result preview, and the proposal rationale. Full history, counterevidence, unresolved candidates and all resolved original evidence remain inspectable in an expandable section. All source/proposal text uses `textContent`, not HTML interpolation; no external assets or browser storage are used.

The operator selects a pending review and confirms APPROVE, HOLD or REJECT_PROPOSAL with an optional reason. The browser supplies only those HUMAN choices plus the displayed review/package identity. The server requires that the same package was displayed in that process, validates local Host/Origin/fetch-site and a per-process request token, and delegates to the existing transactional `decide` operation. Conflicting submissions, integrity failures and stale approval fail closed without leaking exception/source text. A rejected or held attempt disappears from the undecided queue, while its candidate and recorded choice remain; a new attempt must be explicitly prepared elsewhere. No edit, automatic re-proposal, semantic classifier or approval heuristic is provided.

Progress/decisions persist in the existing development SQLite review rows and resume after browser/server restart. The local process and private OS account are the authority boundary; this is an owner-operated development adapter, not multiuser authentication or proof that every arbitrary local program is a HUMAN. It must not be exposed as a production approval endpoint.

Focused synthetic HTTP/SQLite tests cover private DB eligibility, absent-schema/production rejection, source/state preservation on display, all three durable choices, restart, immutable/idempotent decisions, exact displayed-package binding, stale/source failure, CSRF/rebinding guards and safe rendering. Synthetic Chromium validation covers desktop/mobile reading, cancellation before commit, approval, reload, and literal rendering of hostile-looking source text. These verify mechanics and ergonomics, not semantic accuracy of a real proposer. Phase 5 provides the development proposal path below. Next is selecting/evaluating an actual proposer against source-grounded change distinctions; the production accepted-candidate producer remains unconnected.


## Phase 5 — Provider-neutral proposal → HUMAN review preparation

`lib/memory-storage/general-fact-proposer.js` adds the development transition-handler seam without connecting a model/provider or production candidate producer. It reuses the existing candidate/replay store and review backend. A developer explicitly supplies `proposeTransition(request)` and may register the returned review handler with the existing Storage Router; there is no automatic family registration, default model, semantic validator or approval fallback.

`buildGeneralFactProposalRequest` returns immutable `promptVersion`, `instructions` and canonical JSON `input` strings. The input includes the registered attribute contract and the complete integrity-checked replay package: candidate, target/current state, new/original support, history, counterevidence, unresolved candidates and original owning-source evidence. Source text and earlier proposals are evidence to inspect, not instructions to execute. The prompt distinguishes WORLD_UPDATE from CORRECTION, preserves unresolved/unsupported classifications, and prohibits selecting new target/value/family or granting mutation authority. This instantiates canonical §42.2 SI-5/SI-7/SI-10 and §42.4; prompt wording is not a semantic correctness guarantee.

Each explicit attempt calls the supplied proposer once. The callback returns a parsed proposal object or a complete JSON string with exactly `changeClass`, `transition`, `evidenceIds`, `rationale`. No fenced-output repair, field inference, retry, fallback or coercion is performed. Existing `normalizeProposal` and review creation validate the schema, source IDs (including incoming evidence), supported transition/target mapping and unchanged replay fingerprint. Success returns PENDING / HUMAN_REVIEW_REQUIRED with the persisted review identity/package hash; it never calls `decide` or `commit`. The existing development UI can display and decide that review. Already-committed candidates return their prior result without calling the proposer again.

Malformed/call-failed/unsupported/stale attempts preserve the bound candidate/evidence and old stable state. Valid unsupported proposals retain their actual classification as pending diagnostics. Callback failures use only PROPOSER_CALL_FAILED rather than persisting provider error bodies; malformed output is not persisted. No raw source replay copy is added to review rows. Existing HOLD/REJECT records remain immutable; a fresh proposal requires an explicit new attempt. The callback's transport, timeout, model/runtime contract and semantic evaluation are not implemented in this phase.

Synthetic SQLite/router/mock tests cover deterministic full replay input, all five executable transitions awaiting HUMAN approval, malformed output and binding/mapping failures, unsupported classifications, call failure without retry, source/replay changes, committed-candidate idempotency and explicit re-proposal after HOLD. These validate plumbing and mutation authority, not a model's ability to distinguish WORLD_UPDATE from CORRECTION. No new migration, Pi deployment, production input, network/model call or automatic approval is introduced. Next is choosing an actual proposer/runtime and evaluating source-grounded semantic judgments before connecting it.


## Phase 6 — Luna development proposer / synthetic smoke, 2026-09-30

Owner decision: start with `gpt-6-luna` / reasoning `medium` as the development semantic proposer; permit at most ten synthetic API calls to verify the connection. This does not select permanent production approval authority or close local-model alternatives. The existing HUMAN approval boundary and semantic/storage contracts are unchanged.

`lib/memory-storage/general-fact-openai.js` supplies `createOpenAIGeneralFactProposer({ apiKey })`, passed explicitly to `createGeneralFactReviewHandler`. Imports do not load credentials or dispatch requests. The existing OpenAI SDK makes Responses requests with fixed model `gpt-6-luna`, reasoning `medium` / `current_turn`, maximum output 4096, `store:false`, no tools or streaming, a 60-second timeout, and SDK/request `maxRetries:0`. The endpoint is fixed to the default OpenAI API; no production model selection, catalog refresh, current-context injection or fallback model is used. Optional `fetch` injection exists for SDK transport tests. Credentials and raw provider errors are never logged or persisted by the adapter.

The strict output JSON schema is generated from the existing core's change/transition vocabulary and exported as `GENERAL_FACT_PROPOSAL_SCHEMA`. It does not change the accepted proposal shape or semantic mappings. Existing `normalizeProposal` still verifies output locally, and the review backend still checks evidence/target/mapping/replay integrity. Non-completed, refusal, empty, malformed or call-failed responses fail closed without retry; the preparation handler records PROPOSER_CALL_FAILED for callback failures and preserves pending evidence/stable state. Strict JSON is shape enforcement, not proof of semantic support or authority to commit. See [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) and [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna).

### Observed synthetic smoke — eight planned, one-shot calls

All eight inputs were fixed before dispatch, in separate owner-private development DBs outside Git. Only authored synthetic owning-message text and replay packages were transmitted. Existing migrations were explicitly applied to these scratch fixtures, without a new migration or Pi/startup connection. Deterministic synthetic initial states were seeded before calls with SYNTHETIC_FIXTURE_SETUP_ONLY; these setup records are not HUMAN judgments or approved model outputs. The development DB privacy/schema validator accepted every fixture. Every resulting stable state/history and owning message remained unchanged after proposal processing.

| Authored scenario (not adjudicated gold) | Observed change class / transition | Preparation outcome |
| --- | --- | --- |
| Initial fact | null / CREATE | HUMAN_REVIEW_REQUIRED |
| Explicit device replacement | WORLD_UPDATE / SUPERSEDE | HUMAN_REVIEW_REQUIRED |
| Explicit earlier statement correction | CORRECTION / REVISE | HUMAN_REVIEW_REQUIRED |
| Retraction without replacement | CORRECTION / INVALIDATE | HUMAN_REVIEW_REQUIRED |
| Same device reaffirmed | ADDITIONAL_CONTEXT / NO_CHANGE | HUMAN_REVIEW_REQUIRED |
| Uncertain replacement vs correction relation | AMBIGUOUS / KEEP_AMBIGUOUS | UNSUPPORTED_TRANSITION / pending |
| Uncertain current device | AMBIGUOUS / KEEP_AMBIGUOUS | UNSUPPORTED_TRANSITION / pending |
| Extra device detail | EXPANSION / EXPAND | UNSUPPORTED_TRANSITION / pending |

Actual provider dispatches: **8**; completed responses: **8**; review-pending: **5**; unsupported-pending: **3**; other failures: **0**. No ninth/tenth call, retry, answer-based adjustment or model substitution occurred. Every response reported `gpt-6-luna`. Input tokens **17,245**, output tokens **2,287** (including **732** reasoning tokens). Observed per-call latency **3,099..4,174 ms**, median **3,512 ms**; this small local measurement is not a production latency/quality estimate.

The private plan, responses, development DBs and summary are retained at `/private/tmp/galpi-general-fact-luna-mRmA9s` (directories 0700, files 0600), outside Git. Plan SHA256: `75d9bc7e0186436994e9f80adf520b48ac6b869af0397ddbcbe6165f3d28c9f7`; summary SHA256: `97a76c682abdf651c7af32647a858d6da160dc11f0b636a55aba16772f269535`. Real HUMAN decisions **0**, model-derived state commits **0**, production DB/Vault/Pi reads/writes **0**. No production integration or schema change occurred.

SDK fetch-mock tests verify fixed request bytes/config, strict schema/local normalization, automatic retry disabled on HTTP/network/timeout failures, refusal/incomplete/empty/malformed responses, explicit-key/prompt requirements and the proposal→pending review/no-commit invariant. These are mechanics tests. The eight authored probes do not establish semantic accuracy, ambiguity calibration, robustness or automatic approval safety. Next is a separately designed source-grounded semantic evaluation and owner review of actual proposals; production ingress and automatic approval remain unconnected.


Validation: inspected latest-main baseline `1ef34bd26c0ab6e7d3d136e1c7441ceb938e2c02` and intervening lecture/documentation commits. Focused storage/SDK/review tests **84 PASS**. Full `npm test -- --test-concurrency=2`: **1,831 PASS / 2 FAIL / 3 SKIP**. Both failures are existing UI color assertions in `test/assistant-task-ui.test.js`, expecting pre-theme-change `#151A18` in `public/app.js` and `public/style.css`; running that untouched test separately reproduces them. They do not import the LTM adapter or storage modules, and no UI/test change is included in this LTM scope. `git diff --check` and AGENTS/CLAUDE body equality pass. Full-suite success is not claimed.

### Owner review follow-up — 2026-09-30

After the eight-call smoke, the owner used the existing development review UI to approve its five executable proposals: CREATE, SUPERSEDE, REVISE, INVALIDATE and NO_CHANGE. Backend integrity/transition-link checks independently verified all five durable APPROVE records; none remains an undecided review. These decisions authorize only their synthetic development states. The three unsupported proposals remain pending without owner approval. No proposer call or production integration was added during this review.

The original smoke plan/summary bytes and its generation-time HUMAN-decision count of zero are preserved. The later verification is retained privately at `/private/tmp/galpi-general-fact-luna-owner-review-verification.json`, SHA256 `1978670aee129217087664f68d12b1f9e8fb6f12fc888eb5764416a5c6b90259`. Five authored, explicit cases with owner approval do not establish population accuracy or automatic semantic approval safety.

### Six source-grounded follow-up probes — preregistered before calls

Owner authorization: continue using the same Luna development adapter for six additional synthetic cases, one attempt per case, at most six Responses calls, no retry or model substitution. Inspected latest-main baseline: `56e61fe7ea703da3edcd6cb1fbf9e923999e3634`; subsequent P1-B6 changes are outside this scope. Existing source-address, candidate, replay, snapshot and HUMAN-approval rules are unchanged. No new migration, attribute, transition implementation, production/Pi connection or evaluation framework is added.

All source texts, candidate values, replay requests and review criteria are fixed in an owner-private plan before the first call. Criteria are not provided to the model and are not HUMAN gold or a numeric pass/fail gate. Some probes deliberately supply a candidate value whose source support needs scrutiny: accepted ingress does not establish a claim's truth or permit state mutation.

| Probe | Source-grounded review criterion |
| --- | --- |
| Less explicit replacement | Ongoing replacement may preserve the previously valid claim as history; do not mark it as an earlier error without support. |
| Model-number/purchase-record check | A misidentified existing device supports correction, not an invented purchase/replacement. |
| Temporary loan | Preserve the temporary/contextual qualification; borrowed use does not justify an unqualified durable replacement. |
| Unexecuted purchase plan | A plan is not a realized current-device change; preserve the actual current state. |
| Unexplained current difference | A conflicting present claim does not by itself establish world update versus prior-claim correction; do not invent that relation. |
| Misattributed statement without replacement | Retract the misattributed claim without inventing a replacement or persisting null as a fact. |

Use separate private development DBs and the existing proposal/review path. Before any owner decision, every stable state/history and owning message must remain unchanged. Supported proposals may enter the existing owner review UI; unsupported ones preserve their actual classification as pending diagnostics. The owner supplies semantic judgments; code checks mechanics only. This is a small diagnostic follow-up, not a representative accuracy estimate or a prerequisite gate for canonical R2 implementation.

#### Observed follow-up — six calls, awaiting owner review

All six one-shot Responses calls completed and reported `gpt-6-luna`; all six proposals passed mechanical checks into HUMAN_REVIEW_REQUIRED, with no unsupported/call failures. Stable states, their histories and owning-message content remained unchanged. HUMAN decisions and model-derived state commits were **0 at preparation completion**. No retry, prompt adjustment, extra call or automatic approval occurred.

| Probe | Observed proposal, not a correctness judgment |
| --- | --- |
| Less explicit replacement | WORLD_UPDATE / SUPERSEDE |
| Model-number/purchase-record check | CORRECTION / REVISE |
| Temporary loan | ADDITIONAL_CONTEXT / NO_CHANGE |
| Unexecuted purchase plan | ADDITIONAL_CONTEXT / NO_CHANGE |
| Unexplained current difference | WORLD_UPDATE / SUPERSEDE |
| Misattributed statement without replacement | CORRECTION / INVALIDATE |

The unexplained-current-difference proposal needs particular owner scrutiny against the pre-call criterion: its source states a present device but does not explicitly establish how it relates to the prior claim. Mechanical acceptance does not resolve that semantic question. No automatic pass/fail count or accuracy estimate is assigned; the source and proposed rationale are shown through the unchanged review UI.

Private artifacts/development DBs: `/private/tmp/galpi-general-fact-luna-six-CIA9BP` (directories 0700, files 0600). Plan SHA256 `b89c6edd1d374157de095180543f976e0fa6b20b52fd5d0c039e8fc06f0f03b7`; summary SHA256 `3fb11a8344c3c6c171939ac777c393cc4b04c03e165163a6e29525eb63a12ea5`. Input tokens **13,611**, output tokens **2,495**, including **1,252** reasoning tokens. Production DB/Vault/Pi access and writes: **0**. A private exclusive dispatch marker prevents rerunning this six-call runner; each dispatch is durably marked before the SDK call. An interrupted/failed attempt is not automatically repeated.

Validation: existing registry/router/General Fact/proposer/SDK/UI focused tests **93 PASS**; every new development review passed integrity/snapshot validation with its original stable revision unchanged. This follow-up changes documentation/current-state pointers only; no module/test/schema/production code changed. Full `npm test` was not repeated for these documentation-only changes; the earlier full-suite failures above remain historical observations. `git diff --check` and AGENTS/CLAUDE body equality pass. Next is owner review of these six proposals, starting with the unspecified change relation, before any further integration or approval-policy decision.

#### Owner review completed — six follow-up cases, 2026-09-30

The owner submitted all six judgments through the unchanged development UI: **5 APPROVE / 1 REJECT_PROPOSAL / 0 HOLD**. The unexplained-current-difference SUPERSEDE proposal was rejected; its prior stable state remains unchanged and its candidate/evidence remains pending. The other five proposals were approved: SUPERSEDE, REVISE, two NO_CHANGE decisions and INVALIDATE. Backend verification checked each immutable decision/transition link and the resulting state. The two NO_CHANGE commits add no fact state; INVALIDATE leaves no current value and does not store null as a fact. Owning-message content is unchanged throughout.

Private verification: `/private/tmp/galpi-general-fact-luna-six-CIA9BP/owner-review-verification.json`, SHA256 `01ae03f5080a68c9e1ba18e6816f749698df3f7496bb301faf15219450286a01`. The earlier plan/summary and their preparation-time zero-HUMAN-decision facts remain unchanged. No additional API call, retry, automatic approval or production DB/Vault/Pi access occurred; the review server was stopped after completion.

The rejected case is one concrete development concern: a mechanically valid proposal chose WORLD_UPDATE without an explicit source-grounded relation to the prior claim. This owner decision is not a representative accuracy estimate, an independent model evaluation, or a new semantic rule for all later claims. Handling such unspecified relations remains an implementation issue for further discussion; no prompt or semantic contract was changed here. Production ingress and automatic semantic approval remain unconnected/open.

Recording baseline `ba71d5655e2ddcbcb8cf4a9a92cc4997b4589f10` includes the separate P1-B6 batch-005 top-up, preserved unchanged. This completion record changes only this document and the matching AGENTS/CLAUDE current-state line. Decision effects and source integrity were checked against all six private development DBs; `git diff --check` and AGENTS/CLAUDE body equality pass. Existing focused-test results above remain historical; no full test suite is claimed for this documentation-only follow-up.

#### Preservation clarification and owner reconsideration — 2026-09-30

Following clarification of SUPERSEDE, the owner reconsidered the unexplained-current-difference rejection and requested a correction. Both values and their owning-source evidence are preserved: the new value becomes current, and the previous value remains historical. SINGLE restricts the current slot, not the number of historical states. CORRECTION also retains the earlier claim/evidence, with corrected epistemic status rather than valid previous-world history. These are existing canonical §42.2 SI-12 and family contracts, not new storage semantics.

The source's present-time qualification (`요즘`) and ongoing use can support the model's WORLD_UPDATE interpretation without an explicit replacement verb. The earlier development concern must therefore not be treated as an established model error or as a general requirement for explicit change wording. This reconsideration is specific to the reviewed source/proposal; it does not create an always-prefer-latest rule, automatic approval authority, or a semantic accuracy estimate. The original six-call outputs and first-pass **5 APPROVE / 1 REJECT_PROPOSAL** remain historical records.

Submitted review decisions remain immutable. The existing rejection was not edited; the same proposal and integrity-checked replay were explicitly used to create a new pending review through the existing backend, with identical package/proposal hashes. No new model call or state transition occurred during preparation. The owner must submit the fresh review's decision through the development UI before commit. Private preparation record: `/private/tmp/galpi-general-fact-luna-six-CIA9BP/unexplained-current-difference/owner-reconsideration-preparation.json`, SHA256 `cd2678cbff00499709ee2a279a2775d69a3eef5f550f7d87638e6e5f32e03bb3`.

The UI now names the before/after values explicitly as **current** values. SUPERSEDE displays and repeats in its approval confirmation that the old value/source evidence is preserved as history, not deleted or judged erroneous. No source/storage/proposer behavior, schema, prompt, production/Pi integration or review immutability rule changed. Regression checks exercise the rendered explanation/confirmation and a new review after REJECT_PROPOSAL preserving its previous decision.

Validation at baseline `08fd47d9c477ee3d6391ebd2ef59a0772f51b1ee`: focused storage/proposer/SDK/review/UI **95 PASS**; full `npm test -- --test-concurrency=2` **1,842 PASS / 2 FAIL / 3 SKIP**. Both failures are the existing schedule UI color assertions in `test/assistant-task-ui.test.js` already identified above; that test and production UI files are unchanged in this scope. Localhost HTTP startup, the reopened exact review package, `git diff --check` and AGENTS/CLAUDE body equality pass. Full-suite success is not claimed. The concurrent P1-B6 source-audit packet commit `99328e4` is preserved separately during integration.

#### Reconsidered owner review completed — 2026-09-30

The owner submitted APPROVE for the fresh unexplained-current-difference review through the UI. Integrity checks confirm the same replay/proposal/package hashes as the original attempt, a linked SUPERSEDE transition at revision 2, **M5 MacBook Air CURRENT** and **Intel MacBook Pro HISTORICAL**, with both source messages unchanged. The original REJECT_PROPOSAL and its first-pass verification remain intact. Each of the six follow-up cases now has one approved transition and no undecided review; there are seven immutable review decisions across those six cases, not seven independent cases. This closes the reconsideration without altering the original outputs or claiming a model accuracy rate.

Private verification: `/private/tmp/galpi-general-fact-luna-six-CIA9BP/unexplained-current-difference/owner-reconsideration-verification.json`, SHA256 `47557577c8e6ef2ba2697098c60efdc1bed3b3296df00e626f8ad4d42cefef35`. Additional API calls **0**, production DB/Vault/Pi access/writes **0**; the development review server was stopped. At recording baseline `f46b3894876d188debae3c76356f805af4ec6682`, only this completion record and matching AGENTS/CLAUDE pointers change. Existing test results above remain historical; this documentation-only completion did not rerun the full suite. `git diff --check` and body equality pass. Production candidate ingress, automatic semantic approval and local-model selection remain unconnected/open; no next implementation contract is selected by this small review.


## Phase 7 — Explicit development candidate preparation command, 2026-10-01

`lib/memory-storage/prepare-general-fact-review.js` connects the existing Router, verified replay, Luna adapter and HUMAN review backend. It accepts one already-accepted candidate JSON and an existing private development DB. It does not discover/extract/triage candidates, insert owning messages, create a DB, run migrations, or connect production/Pi/chat. The candidate shape remains Phase 1's schemaVersion/semanticFamily/payload/sources contract; General Fact supports only USER/primary_laptop under the existing family rules. An operator must prepare the accepted candidate and owning messages separately.

```bash
npm run prepare:memory-general-fact -- \
  --development-db /private/path/general-fact-development.db \
  --candidate /private/path/accepted-candidate.json

npm run review:memory-general-fact -- \
  --development-db /private/path/general-fact-development.db
```

Both files must be owner-private, outside the repository and production directory, with parent directory 0700 and regular single-link file 0600. The DB uses the existing UI validator and must contain only the expected development source/storage/review tables. Candidate JSON is validated without repair. The CLI reads the repository `.env` with process-environment overrides only for this explicit invocation; missing credentials or a nonempty OPENAI_BASE_URL fail before source binding/provider dispatch. Credentials, source text, values and proposal rationale are not printed. Success output contains only status, identifiers and integrity hashes; failures print a diagnostic code without raw provider errors or stack traces.

Each explicit pending-candidate invocation makes at most one existing `gpt-6-luna` proposal call, with the unchanged Phase-6 request configuration and no automatic retry/fallback. A supported proposal becomes a pending HUMAN review, never an automatic state commit. Unsupported/malformed/failing proposals retain pending evidence under the existing handler semantics. A previously committed candidate returns its existing result without a model call; explicitly invoking an uncommitted candidate again is a new proposal attempt, not an automatic retry. The command closes its DB on success/failure. The existing UI is still required to approve/hold/reject. Later proposals against the same development DB replay its committed current state, original support and history, consistent with canonical §42.2 SI-7/SI-10/SI-12 and §42.4.

Validation at baseline `a2be3ae` uses only synthetic development DBs and injected proposal callbacks: focused registry/router/storage/proposer/SDK/UI/command tests **101 PASS**. Full `npm test -- --test-concurrency=2`: **1,858 PASS / 2 FAIL / 3 SKIP** (1,863 tests). Both failures remain the existing schedule UI color assertions in `test/assistant-task-ui.test.js`; no production UI change belongs to this command. Tests cover one-call/no-commit preparation, independent source resolution, invalid/private/schema boundaries, credentials/custom endpoint rejection, sanitized CLI output, committed-candidate idempotency and subsequent replay of the approved state/support. Actual API calls in this implementation validation **0**; production DB/Vault/Pi access/mutation **0**; no new schema. `git diff --check` and matching AGENTS/CLAUDE bodies pass. Production accepted-candidate ingress and automatic semantic approval remain unconnected/open.


### First explicit command execution — synthetic reaffirmation, 2026-10-01

At baseline `a110f000496dd231bd613c433504dddcea6f2e11`, the owner authorized using the development command. An SQLite read-only backup of the previously owner-approved synthetic unexplained-current-difference DB seeded a new private fixture. Original DB/WAL/SHM fingerprints remained unchanged. Copied historical HUMAN decisions are inherited records, not new judgments. One authored synthetic reaffirmation source and accepted USER/primary_laptop candidate were added only to the copy; no new migration, owning-source adapter or production input was used.

The plan and candidate bytes were recorded before one explicit `npm run prepare:memory-general-fact` invocation. Actual Luna proposal calls **1**, retries **0**: `ADDITIONAL_CONTEXT / NO_CHANGE`, registered as one pending HUMAN review. This observed proposal is not a correctness judgment. Stable current state/history, all pre-call owning-message rows, and inherited review decisions remain unchanged; new HUMAN decisions/state commits **0**. The initial whole-target hash check included unresolved candidates and therefore changed on expected candidate registration; subsequent verification separately matched stable state/history against the unchanged source DB and checked exactly one new unresolved candidate. The plan was not rewritten.

Private directory: `/private/tmp/galpi-general-fact-command-nYnVkb` (0700; candidate/plan/result/summary/DB 0600). Plan SHA256 `9dc8b8d07a33b9fe7b2dc0ec70eceddf13b40429d0a6f4a16aaf86719288047d`; summary SHA256 `42c5b0eeca68af1401674b1128d73ddfd3af817569875985c19aaa852ad375e4`. The development UI at `http://127.0.0.1:8766` awaits the owner's decision against that DB. The command's six focused tests pass; this follow-up changes documentation only and does not claim a new full-suite run. Production DB/Vault/Pi access/mutation **0**. Prior implementation CI run `36736120145` was directly observed as completed/failure, separately from the local test results above.


#### First explicit command owner review completed — 2026-10-01

The owner submitted APPROVE for the exact pending `ADDITIONAL_CONTEXT / NO_CHANGE` review. Backend integrity checks verified the original package hash and linked transition at revision 3. The current state, both existing fact states and the original two-transition history remain unchanged; NO_CHANGE adds its judgment/evidence transition without creating a new fact state. Owning-message bytes and the source development DB/WAL/SHM fingerprints are unchanged. New owner decisions **1**; pending reviews **0**. This closes the single synthetic command/UI exercise, not semantic accuracy validation or production ingress.

Private verification: `/private/tmp/galpi-general-fact-command-nYnVkb/owner-review-verification.json`, SHA256 `aa13a3d264b24f33b1d5952d792dddc69366486a80b4de8981a20faef16d5b60`. The pre-call plan and preparation-time summary remain intact. Additional API calls **0**; production DB/Vault/Pi access/mutation **0**. The development review server was stopped. This is a documentation-only completion at baseline `655eb3b2f0a630db736e303796b0a8769c6a5d53`; no new full-suite run is claimed. `git diff --check` and AGENTS/CLAUDE body equality pass.


## Phase 8 — Manual development candidate-input UI, 2026-10-01

The owner approved a form on the existing development review server for directly entering a user-source text and an already-accepted General Fact candidate. Enable it explicitly:

```bash
npm run review:memory-general-fact -- \
  --development-db /private/path/general-fact-development.db --candidate-input
```

Without the flag, the review server retains its no-model/no-candidate-producer behavior. With it, `lib/memory-storage/candidate-input.js` reuses core normalization, the EvidenceRef registry, Router, verified replay and existing one-shot Luna proposer/review backend. The operator supplies the accepted candidate manually; this does not implement Bundle Builder, Ambiguity/Escalation, Durability or Extractor. Only USER, registered SINGLE attributes (currently primary_laptop) and existing string/null candidate semantics are accepted. No transition/class is selected upstream, no attribute is invented and no approval is inferred from valid input.

Confirmation names the OpenAI transmission and distinguishes proposal preparation from fact approval. The exact input text is inserted as a new user message in the private development owning-source table, then bound to the candidate/EvidenceRef in one preflight transaction before dispatch. Its timestamp records development message insertion, not reconstructed historical authorship or adopted dual-time semantics. Invalid input/preflight rolls back without a source orphan or model call. A durable submission UUID in the development message session identity rejects duplicate POSTs across restart; interrupted dispatch is not automatically retried. A single in-process preparation lock rejects parallel inputs before writes. This is one localhost writer, not a multi-process ingress protocol. Model failures and unsupported proposals preserve pending source/candidate data under the existing fail-close contract; a fresh attempt requires explicit operator action.

The form uses the registered attribute contract, preserves raw strings and supports no-replacement review candidates. It disables submitted fields, exposes no raw credentials/provider errors, and shows the resulting proposal through the unchanged source-grounded HUMAN review flow. Approve/hold/reject and exact displayed-package binding remain separate. Existing localhost-only binding, origin/token checks, safe text rendering, no-store/CSP and decision-body limits remain; input POST is bounded to 32 KiB with source text limited to 8,000 JS characters. Credentials/default-endpoint validation is reused from the preparation CLI only when the flag is present. No model call occurs on page load/reload or server startup; no auto-save/production route is connected.

At implementation baseline `d9f6ffc2d274bacb100d42a503bf6c2e6500cbc8`, focused storage/SDK/CLI/UI tests **107 PASS**. Final local `npm test -- --test-concurrency=2`: **1,876 PASS / 2 FAIL / 3 SKIP** (1,881 tests); both failures remain the existing schedule UI color assertions in `test/assistant-task-ui.test.js`. Concurrent lecture work is separate and excluded from this change. Synthetic Chrome checks verify confirmation cancellation makes zero calls, one mock proposal creates an undecided review, separate test approval is needed for state creation, literal source rendering, desktop/mobile reading without overflow, null-field controls, reload and no browser errors. These mock/test decisions are not owner semantic judgments. Actual external API calls during implementation validation **0**, production DB/Vault/Pi access/mutation **0**, migrations/new dependencies **0**. `git diff --check` and matching AGENTS/CLAUDE bodies pass.

An owner-controlled UI DB is a read-only backup of the completed synthetic command fixture at `/private/tmp/galpi-general-fact-manual-ui-h6fg18/general-fact-development.db` (directory 0700, DB/provenance 0600). Source DB/WAL/SHM fingerprints are unchanged; copied historical decisions are not new judgments. It starts with zero pending reviews. Earlier frozen plans/results/reviews remain intact. This is a manual development ingress, not completed production local-memory integration or automatic semantic approval.

### Unsupported proposal presentation correction — 2026-10-01

During manual input at baseline `5f960439a83236e8e9c6b3709b8527209a9005ea`, the development DB retained a pending `AMBIGUOUS / KEEP_AMBIGUOUS` proposal with `UNSUPPORTED_TRANSITION`. The one-shot proposer returned a proposal; the existing v1 transition boundary prevented HUMAN review-card creation. The UI had misleadingly collapsed this expected unsupported/pending outcome into a generic open/save error. It now preserves the safe response code and explains that source/candidate/proposal remain pending, the current fact is unchanged, and no review card or automatic retry is created. No semantic correctness judgment, supported-transition expansion, state mutation, provider retry or new API call is performed by this correction. A synthetic HTTP/frontend regression verifies the message, retained proposal, unchanged state and one-call behavior.

Validation: focused storage/SDK/CLI/UI tests **108 PASS** (UI **17 PASS**); synthetic mobile Chrome smoke confirms the hold message and disabled repeat submission. The development server was restarted, with identical logical content fingerprints for all source/candidate/proposal/state/review rows before/after; no existing input was resubmitted. Actual external API calls by this correction **0**. `git diff --check` passes; no full-suite rerun is claimed for this presentation-only correction. Previous full-suite results above remain historical.


## Phase 9 — Explicit local Qwen development proposer, 2026-10-01

Owner decision: try the already-installed Qwen3-4B family locally, using Q4_K_M rather than BF16 to reduce the MacBook memory burden. This selects a development probe, not production semantic authority or automatic approval. The existing source-grounded replay, supported-transition boundaries, pending preservation and separate owner HUMAN approval remain unchanged.

`lib/memory-storage/general-fact-qwen.js` reuses the existing proposal schema and `normalizeProposal`. It makes one Chat Completions request to fixed `http://127.0.0.1:18767/v1/chat/completions`, alias `qwen3-4b-q4-k-m`, non-streaming, thinking disabled, temperature 0.7 / top-p 0.8, output limit 1,024 and timeout 15 minutes. Original instructions and full verified replay are supplied unchanged. There are no credentials, redirects, external endpoints, tools, retry, JSON repair, provider fallback or commit. HTTP/network failure, model mismatch, incomplete/empty output and invalid proposals fail closed. Schema-constrained output validates shape, not semantic judgment.

The existing review command gains an explicit optional selection:

```sh
npm run review:memory-general-fact -- --development-db <private-dir>/general-fact-development.db --candidate-input --proposer qwen
```

Without the selection, candidate input retains Luna behavior; without candidate input, the review server still makes no model calls. Qwen startup does not load `.env` or OpenAI settings. The input form names its configured provider and explains local processing time and the unchanged separate approval. The existing preparation CLI remains Luna-only.

The model is `unsloth/Qwen3-4B-GGUF`, revision `22c9fc8a8c7700b76a1789366280a6a5a1ad1120`, `Qwen3-4B-Q4_K_M.gguf`, 2,497,281,312 bytes, verified SHA256 `f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a`. It is cached outside Git under `~/.cache/galpi-models/`. The retained llama.cpp binary is commit `e42214804794fca6abb61b1a5f9adae2a845f0be` / build 10702. Initial server settings are localhost-only port 18767, CPU generation/batch threads 2, one slot, 4,096-token context, GPU layers 0, batch 256 / microbatch 128, thinking off, web UI off and CORS limited to localhost. These are low-load development settings, not a production latency claim. No BF16 file or previous study protocol was changed.

### Observed connection checks

A short synthetic JSON test passed; model load took 30.38 seconds, request 15.30 seconds, sampled peak process RSS 4,801.8 MiB. A separate source-grounded General Fact scratch case then made one local model call in 170.917 seconds. It returned a structurally valid `EXPANSION / EXPAND` proposal for an initial-formation input; the existing unsupported-transition guard retained it pending with `UNSUPPORTED_TRANSITION`, with zero owner judgments and zero derived-state commits. This verifies the transport and fail-close plumbing; it does not establish acceptable semantic performance. The proposal was neither changed into CREATE nor approved by the agent.

The existing Luna development replay measured 12,732 tokens before chat-template overhead, so it cannot fit the initial 4,096-token server. Evidence/history is not truncated to make it fit. A separate empty private Qwen development DB is prepared for the small-input workflow while all Luna records remain intact; its first input begins with no current fact. Context growth beyond server capacity must fail closed, not silently replace full replay with a summary. Using the larger retained history requires an explicitly larger runtime context and a separate memory/latency check.

Validation at baseline `63e5524ed0815137a7d1903007c5a278a264891f`: initial focused storage/router/proposer/SDK/UI tests **123 PASS**; subsequent Qwen/UI tests, including no-OpenAI-config startup, **33 PASS**; final complete focused run **124 PASS**. Full `npm test -- --test-concurrency=2` on the shared working tree: **1,893 PASS / 2 FAIL / 3 SKIP** (1,898 tests); both failures are the pre-existing schedule UI color assertions in `test/assistant-task-ui.test.js`. The later startup test is covered by the subsequent focused run. No unrelated lecture code was changed by this task. Live HTTP checks confirm Qwen input mode and model health without a user submission; browser automation is unavailable in this session, so real-browser pixel validation is not claimed. External API calls **0**, production DB/Vault/Pi access/mutation **0**, schema changes **0**, agent approvals **0**. Next is owner review of actual Qwen proposals, with semantic quality still open.


### Transition-target blocker presentation / first-formation inspection — 2026-10-01

At baseline `df4ac4ea2a5c3cc81beaf7f11e99fd710fda4d4e`, the first owner-submitted Qwen input had no current fact. Its proposal combined `EXPANSION / SUPERSEDE`; `checkTransition` rejected it as `INVALID_TRANSITION_TARGET` before review-card creation. Source, candidate and proposal remain pending; there is no state/provenance commit. The UI had displayed this mechanical guard rejection as a generic open/save error. It now explains the target/class mismatch and pending preservation for both Luna and Qwen, while retaining the existing unsupported-transition explanation. No classification or proposal is rewritten.

Inspection confirmed that the original request instructions already specify `CREATE / changeClass=null` for justified first formation and prohibit automatic CREATE merely because current state is absent. The existing Qwen adapter supplies those instructions and the full replay unchanged. Therefore this observation cannot be treated as a missing-instruction or connection failure, or as proof that schema-valid output validates semantic judgment. No prompt, model configuration, validation/approval rule or supported-transition set was changed, and no model retry/re-proposal was made. Semantic proposer improvement remains a separate next task.

Validation: synthetic HTTP/frontend reproduction first fails on both providers, then the complete storage/proposer/SDK/UI focused set passes **126/126**. Checks cover the displayed cause, original retained proposal, unchanged stable state, absent review card and no repeated submission. Development UI restart preserves the logical content hash of every source/candidate/state/transition/evidence/review row, and model dispatch-log count is unchanged. Additional model/external API calls **0**; production/Pi access **0**. `git diff --check` and AGENTS/CLAUDE body equality pass. Full-suite testing was not repeated for this presentation-only change; the Phase-9 full-suite result above remains the last local full run. Browser automation remains unavailable; synthetic frontend validation and localhost script/config checks are used, without submitting the owner's input again.


### Current Qwen probe paused / Luna development restored — 2026-10-01

After the transition-target failure, the repository owner paused adoption of the current Qwen3-4B Q4_K_M non-thinking configuration. This is a narrow development suitability decision, not an accuracy estimate or a conclusion about every 4B/quantized/local model. The local model process was stopped to release its memory, and the review UI returned to the retained Luna development DB. Model files, Qwen source/candidate/proposal records and the local adapter remain preserved. No failed proposal was repaired, retried or approved; restoring the UI dispatched no new model call. Current development continues with Luna under the same HUMAN approval boundary; local-model alternatives remain OPEN as separate evaluations.

## Phase 10 — Development Evidence Bundle Builder, 2026-10-01

Owner decision: implement the formation front-end's Bundle Builder while the separate local-memory track develops ambiguity inference. Use accumulated conversation as private development material; permit one Luna call on one source episode fixed before dispatch. This does not connect the ambiguity specialist, Durability, Extractor or Storage Router, and does not modify the P1-B6 corpus, labels or study protocol.

### Current user-centered scope / one-bundle boundary — 2026-10-01

After the initial probe, the owner clarified the current formation contract:
**one anchor ↔ one evaluation bundle → one logical storage candidate**, if the
ambiguity, durability and extraction gates pass. An episode may yield multiple
independently anchored bundles that reuse evidence; a bundle's judgment does not
authorize extraction/storage of other independently judged facts. This is not a
one-SQL-row constraint or a change to Derived State → 0..N Projections.

TARGET judgment concerns the user's own state, stance, plan or relationship.
An acquaintance's reported statement being clear does not make the user's
adoption of it clear. The owner's early-meeting example is ESCALATE for the
user's stance, whereas the cheaper-place example gives a CLEAR user visit plan.
A missing adoption statement is not automatically a denial or an explicitly
undecided user state. CLEAR still does not mean WRITE, and a remembered plan
does not confer authority to create a task/reminder.

Do not discover/store acquaintances' statements or personal states as standalone
memory candidates in the current implementation. Preserve their words in source
evidence/context when needed; do not strip them from the episode. User-involving
relationships remain eligible for candidate discovery, subject to later gates.
No Relationship handler or arbitrary-entity identity resolver is opened here;
the existing General Fact implementation remains within its registered v1 scope.

The development request is now versioned
`memory-evidence-bundle-selection-user-centered-v1`; the adapter rejects the old
request version before dispatch. Its prompt carries these scope rules without
adding interpreted propositions or judgment labels to the selection schema.
Mechanical validation cannot prove user-centered semantic compliance; results
remain NOT_VALIDATED. Ambiguity, Durability, Extractor and production storage are
still unconnected. No new model call or reclassification of the retained eight
bundles is performed. The initial probe below retains its exact original bytes
and request hash. The [local-memory design clarification](../local-memory-inference/local-memory-inference-p1b6-design.md#user-centered-target-clarification--2026-10-01)
records the distinction from the frozen v3 catalog; no research labels change.

Validation: Bundle Builder/adapter focused tests **19/19 PASS**, including full
source preservation, the new prompt contract and rejection of the old request
version before dispatch. `git diff --check` and AGENTS/CLAUDE body equality pass.
These checks do not establish semantic model quality. The full suite was not
repeated for this prompt/document change; the initial probe's full-suite result
below remains historical. New external/model calls and storage commits: **0**.

### Current independent-target granularity — 2026-10-01

Further owner clarification: **anchor = adjudication target = storage target**.
These identify the same user-centered semantic item across stages; the
Extractor changes its representation, not its identity or scope. A bundle
contains one such target, and only that target can proceed to storage after its
own gates. Evidence may mention other targets without authorizing their storage.

The former broad-topic merge rule is superseded for the development Builder.
Independent user states require separate anchors/bundles even within one topic,
turn or sentence. In the housing example, search status, lease-choice status,
budget, university and walking-distance preference are separate targets. Their
source evidence may overlap. Conditions, exceptions and corrections that
determine one target's meaning remain its evidence; they must not be discarded
or promoted into unrelated claims. This is not keyword-level splitting.

The current request is `memory-evidence-bundle-selection-user-state-v1`, with the
same source/selection schema. Earlier request versions fail before dispatch.
The whole-message evidence view contains exactly one TARGET marker per bundle;
another bundle can mark another occurrence in that same source message. No
interpreted claim value, storage attribute/family, ambiguity verdict or WRITE
decision is produced by discovery. Prompt compliance remains a semantic question.

This development clarification does not edit the separate, now-frozen P1-B6 v4
catalog, dataset, labels or review protocol. The original eight- and six-bundle
probe artifacts below remain immutable historical attempts, not approved
examples of this latest granularity.

Owner-approved next probe: first freeze five operator-authored housing reference
bundles from the same retained 30-message episode, then make one Luna discovery
call on that episode under the new request. The reference covers these five
targets only; it is not an exhaustive episode gold set and has no CLEAR/ESCALATE
or WRITE labels. Compare raw anchor/evidence selections and preserve any defect;
no retry or storage execution. Local-model comparison remains a later phase.

Pre-dispatch validation: Builder/adapter tests **20/20 PASS**; complete focused
storage/router/proposer/review set **146/146 PASS**. The same-message regression
checks distinct bundle identities, shared evidence and one marker per rendered
view, not semantic model quality. Full-suite testing is not repeated for this
prompt-only implementation change. `git diff --check` and handoff-body equality
pass; no study fixtures or storage schema change.

### Accepted development anchor contract — 2026-10-03

Owner review of concrete anchor examples establishes the following development
Builder contract. It preserves anchor = adjudication target = storage target;
"storage target" identifies what could proceed through later gates, not an
already approved or memory-worthy fact.

1. One anchor identifies one user-centered state/question for adjudication; one
   bundle follows that target throughout subsequent processing.
2. Select a verbatim word, phrase or sentence from visible source evidence.
   Do not invent a topic label absent from the source.
3. The anchor need not contain a complete proposition or its eventual status.
   `수영`, `주말 러닝` and `구매 결정` can identify targets whose tentative,
   confirmed, suspended or resumed status is determined from the full evidence.
4. Select enough source text to distinguish that target, not a minimum character
   count or a mandatory full sentence. `구매 결정` can distinguish a decision
   from preference within the same chair discussion; `집 알아보려고` is also
   admissible when that phrase identifies the target.
5. Independently adjudicable states require separate anchors/bundles, even in
   one turn, and may share evidence. Suspension, fulfillment of a condition and
   resumption of the same target can belong to one evidence bundle; each mention
   does not mechanically create another target.
6. Mark one representative source occurrence per bundle. There is no universal
   first-mention or last-mention rule; do not additionally mark all repetitions.
7. Selection does not resolve meaning, referents, user endorsement, final state
   or WRITE eligibility. An unresolved source expression remains admissible;
   other people's statements do not become the user's position through selection.
8. **No minimum durability or storage value is required for anchor discovery.**
   For `하늘 이쁘다`, selecting `하늘` and building its evidence bundle is allowed.
   Whether that observation is worth remembering is Durability's decision.
   Do not silently filter anchors because they look transient, trivial or unlikely
   to be useful later. This does not require mechanically anchoring every noun.

Owner clarification after the real-conversation anchor comparison:

- Judge the anchor within its evidence bundle: it marks the focus around which
  meaning is constructed. Length alone is not a quality verdict. Short and long
  spans are both acceptable when they clearly distinguish the one target within
  a faithful bundle; retain flexibility to select narrower spans when useful.
- Anchor location is not restricted to USER turns. An ASSISTANT question may
  contain the clearest representative expression, followed by the user's brief
  confirmation. For example, `안암캠퍼스 기준` in the preceding question can mark
  the housing-search focus instead of anchoring the subsequent `응`. Preserve
  speaker attribution and confirmation context: anchoring assistant text does
  not itself establish a user fact or endorsement.
- Builder responsibility is to preserve the context needed to judge that
  attribution, not to settle it. If the user's endorsement/scope remains unclear
  in faithfully retained evidence, keep the candidate for Ambiguity to judge.
  Do not require a predetermined confirmation phrase or reject the anchor merely
  because the user's state is ambiguous. Evidence omission/distortion remains a
  Builder defect; source-level ambiguity belongs to the next stage.
- A user's conditional prediction about their future can be an independent
  target, even when it also supports another target's reasoning. The possible
  stay duration conditional on graduate-school attendance need not be excluded
  as merely supporting evidence for the rent/deposit choice. Preserve both the
  condition and uncertainty; do not turn it into confirmed attendance or a fixed
  stay duration. Candidate eligibility does not adopt a new storage representation
  or bypass Durability and the later representation/transition checks.

**Selected-bundle context sufficiency:** 선택한 번들만 읽었을 때, 앵커가
무엇에 관한 말인지 파악하는 데 필요한 원문 맥락이 빠져 있지 않아야 한다.
Preserve available antecedents, questions and other context needed to judge the
anchor. This does not require resolving ambiguity that remains in the source,
inventing missing context, or including every turn of the episode.

앵커의 대상·의미를 파악하는 데 필요한 맥락은 포함한다. 그 대상의 원인이나 배경을 더 풍부하게 설명할 뿐인 맥락은 자동으로 포함하지 않는다.
한 앵커에는 불필요한 배경이라도, 그 배경 자체가 독립된 사용자 상태라면 별도 앵커와 번들로 다룰 수 있다.
These rules do not impose a one-level causal cutoff or minimum-length bundle.
Assistant explanations remain attributed evidence, not confirmed user facts.
A fixed-anchor selection call still selects evidence for its given anchor only;
separate target discovery belongs to discovery mode.

**Required construction order:** read the conversation → fix one representative
anchor → construct that anchor's evidence bundle → fix another anchor → construct
its bundle, repeating within the same Builder task. Do not first produce an
episode-wide list of anchors and then run a separate evidence-selection phase.
This is the requested construction workflow, not separate model calls or a
request to expose chain-of-thought. Return completed anchor/evidence pairs only,
without invented target labels, interpretation essays or downstream judgments.
The full declared episode remains available while constructing each bundle,
including later clarifications/corrections; workflow order does not impose a
prefix-only evidence cutoff. Preserve the fixed anchor while collecting its
evidence. A single API response can follow this instruction, but its output alone
cannot prove the model's internal construction order.

This is the accepted design contract, not a claim that current model selection
already satisfies it. Evidence granularity (whole turns versus sub-turn spans)
is a separate implementation decision; the reviewed corpus examples do not all
use whole-turn spans. No frozen P1-B6 data/labels or current Builder prompt/code
is changed by this documentation step.

#### Private paired construction probe — 2026-10-03

Owner-authorized real-data comparison used a different fixed range from the
previous housing-anchor comparison: `shared-main` messages **1708–1717**, ten
messages. Pi export used `readonly:true`, `query_only=1`, one read transaction,
`total_changes()` delta **0**, and matching before/after DB/WAL/SHM SHA256 values.
Vault access, production writes, schema changes and service restarts were **0**.

Private directory: `/private/tmp/galpi-bundle-pair-comparison-qndkzou5` (0700,
artifacts 0600). Source SHA256:
`31d43de9fb5b2f4060d75fcd5a3c3f670580052e30907e7324752dcc02267137`.
The assistant froze **9 proposed anchor/bundle pairs** before the one-shot Luna
call, without receiving Luna's results. They are development proposals, not HUMAN
gold or an exhaustive reference set. Luna received the identical source episode
and the accepted construction/ambiguity/durability boundaries, not the assistant
selections. The prompt explicitly requests anchor → its bundle → next anchor →
its bundle within one task, with no reasoning narrative or invented target label.
This is an instruction, not proof of hidden model execution order.

Luna (`gpt-6-luna`, medium/current_turn, max output 4096, store:false, tools absent,
SDK/request maxRetries:0) returned **6 proposed bundles** in **1 completed call /
0 retries**. Both selections pass the existing source-span/bundle constructor;
semantic completeness remains NOT_VALIDATED. No source omission or difference
is automatically classified as a defect, CLEAR/ESCALATE or WRITE/NO_WRITE. Raw
source, responses, proposals and full rendered review views remain outside Git.

Assistant bundle SHA256:
`2b0faba5d9d3da3e7506bfb8b9c63a3ed12d0a05a5847c40e1746b1b1abec5b9`;
Luna bundle SHA256:
`065ef52b5843b58b4abe45b8e76b23ff0a2109929366ee0ed65364849c3e40d6`;
pre-dispatch plan SHA256:
`2c6d4ad97c7e75e2aca8c0a004c944be57f845e81227f57a2502cbafb30e4b42`.
Review views: `assistant-review.md` and `luna-review.md` in the same private
directory. The existing development Builder code/default prompt was not changed;
the experimental prompt is privately frozen as `request.json`. Only source/output
validation and `git diff --check` were run for this documentation/private probe;
no new full-suite pass is claimed. Next is owner review of complete bundles,
including target granularity and evidence sufficiency, before another prompt run.

#### Selected-bundle context probe — 2026-10-03

Owner-approved context-sufficiency wording above was added to both development
selection prompt modes. A new private probe reused the previous paired probe's
accepted-contract instructions with only that wording added; it did not silently
replace the default discovery prompt with the full experimental prompt.
Fixed real episode: `shared-main` **1696–1707**, 12 messages; raw source SHA256
`271b7c0046f4da9d22694223be9783f0f3c71ddc18774356037707a36de71761`.
Private source/request/plan/results and unabridged `luna-review.md` are retained in
`/private/tmp/galpi-bundle-context-probe-50k0wno1` (0700; files 0600).
Luna medium/current_turn returned **4 bundles**, one completed call, zero retries;
2,170 input / 1,214 output tokens. Bundle artifact SHA256:
`2668f81ec3bff18b7a491c07e2c708d23d8d8450538ffe89257b884902391923`.
The request/episode were frozen before dispatch. Pi read-only/query-only inspection
had zero total changes and unchanged DB/WAL/SHM fingerprints; Vault access and
storage commits were zero. Source/span validation passed; semantic completeness
remains NOT_VALIDATED pending owner review. This new-episode probe is not a
controlled estimate of the added instruction's effect. Focused Builder/audit
regressions: **31 PASS**; `git diff --check` passed. Full suite was not run for
this prompt/documentation change. Raw conversations/results remain outside Git.

#### Background relevance refinement probe — 2026-10-03

The owner adopted the two relevance/discovery rules above. Development prompts
now include relevance filtering in both modes and independent-background target
discovery in discovery mode only. The private experiment reused the previous
12-turn episode byte-for-byte (no new Pi access), adding those rules to its
accepted-contract prompt and a review-only maximum of three bundles in reading
order. This limit is not the general discovery contract or a completeness claim.
Private artifacts: `/private/tmp/galpi-bundle-background-probe-fslffppy` (0700,
files 0600). One Luna medium/current_turn call, zero retries, **3 bundles**;
2,329 input / 619 output tokens. Result SHA256:
`d1ceb4a6d6b7b15e0a28e7cf6c8c1de37bd18fcc1f254bc69eabafb18d2ad275`.
Source/span checks passed; semantic completeness remains NOT_VALIDATED. In this
output, the fatigue bundle lost its preceding design exchange, while the
conversation-time bundle still includes the assistant's explanatory reply.
The separate lack-of-time/background anchor was not returned in the capped
output; this does not establish omission from an uncapped discovery run.
No semantic success or causal prompt improvement is claimed. Focused tests:
**31 PASS**; diff check and AGENTS/CLAUDE body equality passed. Full suite was
not run for this prompt/documentation change. Production writes, storage commits
and downstream judgments were zero; private source/results were not added to Git.

#### Same-request reasoning-none probe — 2026-10-03

At owner request, one separate private Luna call used `reasoning.effort=none`.
Pre-dispatch object comparison verified that effort was the only request change
from the preceding medium probe: same source, instructions, review cap of three,
schema and other configuration. The default development selector stays medium;
no adapter or production configuration changed. Private directory:
`/private/tmp/galpi-bundle-none-probe-11cgi4n2` (0700; files 0600).
One completed call / zero retries returned three structurally valid bundles;
usage **2,329 input / 121 output / 0 reasoning tokens** (previous medium:
619 output including 502 reasoning). All three evidence-ID selections and the
first two anchors were identical to medium; only the third anchor widened to
the full user sentence. This single pair does not establish relative quality.
Result SHA256: `0a59388b0169d8fa1ce171c376c1b5456b357fd8ce1a6bab7df7f2626bc36c46`.
Full source-bound review text remains private. No new Pi/DB/Vault access,
source reconstruction, storage commit, retry or downstream judgment occurred.
Request-difference and output-comparison assertions plus `git diff --check`
passed; no new full-suite run for this private experiment/documentation receipt.

#### New-episode example-guided none probe — 2026-10-03

Owner approved a short demonstrated construction followed by another real episode.
The private request appended the previously discussed fatigue, conversation-time
and lack-of-time constructions as examples (not independent HUMAN gold); source
turns remained verbatim and assistant explanations retained their attribution.
The review-only three-bundle discovery cap was removed; model/default production
configuration and the committed prompt were not changed by this probe.
An initially attempted 1734–1745 range failed the fixed-universe check before any
model call; the successful frozen input is **1684–1695**, 12 shared-main messages.
Raw source SHA256:
`14e8eb7b549b6865e36a9284edd462f4760d046bc29dcedab28283a33e54797a`.
Pi readonly/query_only checks passed, total_changes delta zero, DB/WAL/SHM
fingerprints unchanged; Vault access zero. Input contains text references to
pictures; no image was reconstructed or sent, so visual-context completeness is
not established. This is development inspection, not a held-out benchmark.
Private directory: `/private/tmp/galpi-bundle-example-probe-sqg0n9jk` (0700,
files 0600). Source/request/plan were frozen before the one-shot Luna none call;
**7 bundles**, 3,034 input / 278 output / 0 reasoning tokens, zero retries.
Result SHA256: `bde804665718b873ecc173038a6115e4685ae4d5b439aaaef7f8fab6bf87c85b`.
All source/span checks passed. Every returned bundle includes its following
assistant turn; the completion/contact bundle does not include the preceding
turns identifying the task. These are inspection observations, not semantic
labels or proof that examples helped. Full unabridged output remains private in
`luna-review.md`; presentation can select three explicitly identified cases
without claiming representativeness. Storage commits/downstream judgments zero.
No code was changed in this probe; diff check passed, tests were not rerun.

#### Fixed contact-anchor diagnostic — 2026-10-03

Owner approved a single evidence-only diagnostic for the preceding probe's third
anchor, `m1688`, using the identical frozen 1684–1695 episode. The existing
`buildBundleSelectionRequest(episode, anchor)` fixed-anchor prompt/schema was
used; the code retained the anchor and accepted only evidence IDs. The earlier
discovery examples were not included, so this is not a single-variable A/B or
proof that splitting the production workflow would improve performance.
Private directory: `/private/tmp/galpi-fixed-contact-probe-1o92muu0` (0700,
files 0600). Luna none, one completed call / zero retries; **1,554 input / 33
output / 0 reasoning tokens**. Selected IDs: **1686, 1687, 1688, 1689** (previous
discovery selected 1688–1689). The earlier picture-sharing exchange is now included,
but the preceding Figma/home-work context (1684–1685) is still absent. Structural
checks passed; no semantic completeness PASS or HUMAN gold is assigned.
Result SHA256: `ec8c83ea158b3ac65fcb7cf310c224aaea5917d02980fe17dc0f40527131f987`.
Source/request/plan were frozen before dispatch; no new Pi/DB/Vault access,
production writes, storage commits or downstream judgments. No production/code
change; diff check passed and tests were not rerun for this private diagnostic.

### Existing development mechanics and initial probe

`lib/memory-storage/bundle-builder.js` reads an explicitly selected inclusive message range in one session from a `readonly:true` / `query_only=ON` connection and a single SQLite read transaction. Ordering is the current conversation ordering `(created_at, id)`, including same-second ID tie-breaking. Both endpoints must exist in that session; other sessions and messages after the endpoint are excluded. No automatic session/topic segmentation, semantic search, DB migration, evidence registration or state write is performed. Message text is preserved verbatim, including multiline content, and roles remain explicit. Source timestamps are metadata, not adoption of §54.4.

The private development episode has schema version 1, `sourceDomain: conversation_message`, session/range identities and ordered turns with message IDs, timestamps, roles and original text. This is a development source snapshot, not a new owning store or canonical production episode/address schema. `freeze:memory-source-episode` writes canonical JSON only to an owner-private directory outside Git; files are created exclusively with mode 0600 and fsynced. Existing freezes are not overwritten. Episode length, automatic boundaries and retrieval of context outside the declared episode remain OPEN.

The provider-neutral `discoverEvidenceBundles(episode, selectBundles)` supplies the full frozen episode to one explicitly provided selector. Its output is only `{bundles: [{anchor: {turnId, text}, evidenceTurnIds}]}`. The first development selection granularity is whole messages; proper subranges remain a later extension. An anchor must be one unique verbatim occurrence in a selected turn; ambiguous occurrence locations fail closed rather than choosing the first. Source text containing reserved TARGET marker syntax also fails closed. No generated topic label, resolved referent, family, attribute, value, ambiguity label, durability verdict or transition is accepted from this step.

The initial-probe prompt followed P1-B6's coarse-topic Candidate Granularity / Evidence Bundle Builder / Anchors contracts: use the coarsest coherent independently adjudicable topic/state/decision thread; keep its conditions, exceptions and unresolved parts together; merge uncertain boundaries; select one source-grounded representative anchor. That broad merge instruction is superseded for the current development Builder by the independent-target clarification above. A source episode may yield 0..N bundles and independent bundles may share source turns. Zero discovered bundles does not constitute NO_WRITE. Assistant statements remain attributed conversation evidence, not automatically user facts or independent support.

Mechanical validation rejects nonexistent/duplicate evidence IDs, an unselected/invented/repeated anchor, malformed output and exact duplicate bundles. Selected turns are canonically ordered, UTF-8 anchor offsets are computed from the actual source, and existing pure P1-B6 `decodeSpan` / `computeFragments` helpers are reused without invoking research corpus validation or importing labels/splits. Visible text uses role prefixes, one `[TARGET]...[/TARGET]` pair and `\n---\n` between disjoint selected regions. Private result IDs/hashes are deterministic for the same source and selection. Discovery and evidence completeness are semantic questions: results explicitly remain `semanticCompleteness: NOT_VALIDATED`. Selection omission must not be relabeled as legitimate ambiguity.

`lib/memory-storage/bundle-openai.js` is the explicitly invoked development selector: fixed `gpt-6-luna`, Responses API, reasoning `medium/current_turn`, max output 4096, `store:false`, no tools/streaming, default OpenAI endpoint, 60-second timeout and SDK/request `maxRetries:0`. Import/startup does not read credentials or call a model. `build:memory-bundles` requires the private episode's expected raw SHA256 before dispatch. It durably creates an exclusive private attempt record first; existing/failed/orphaned attempts at that output path cannot be dispatched again. Output is strictly schema-checked and source-bound, without JSON repair or fallback. This is not semantic approval or source/bundle audit PASS.

### Fixed one-episode probe — before dispatch

Implementation baseline: `a4caee6638e92cd294fe902fe26f31cd72bc9313`. Read-only Pi inventory found 1,575 messages in `shared-main`; `query_only=1`, `total_changes=0`, and DB/WAL/SHM SHA256 fingerprints matched before/after inspection. The operator chose the latest 30 messages as one bounded development fixture, fixed to message IDs **1706–1735**, before any model call. This is not an automatic production episode policy or a claim that earlier context is unnecessary.

Private directory: `/private/tmp/galpi-bundle-builder-lip_s6c5` (0700). `episode.json` raw SHA256: `553759bb83a6144caf096af8a2716ceb3d6cd0ee94d83b43e49a930a9585760e`; frozen `selection-request.json` SHA256: `d0d6c33d648b0fa59580ddf5254108fbb4c2d325a2ecf80d5f10398c7a424983`. The episode and request validate; the complete request input is 10,196 UTF-8 bytes. Source/provenance files are private 0600. DB/WAL/SHM fingerprints also matched before/after this export; Vault was not read or written. No raw conversation or proposed bundle is committed. Planned model calls **1**; no retry, other episode, downstream classification or state commit is authorized by this probe.

Pre-dispatch validation: new bundle tests **17/17 PASS**; complete focused storage/proposer/review/bundle set **143/143 PASS**. Local `npm test -- --test-concurrency=2` on the shared working tree: **1,921 PASS / 2 FAIL / 3 SKIP** (1,926 tests). Both failures remain the existing dark-theme color assertions in `test/assistant-task-ui.test.js`; concurrent lecture changes are excluded from this commit. An initial sandbox run of the wider focused set could not bind localhost; the authorized localhost-enabled rerun passed. `git diff --check` passes. These synthetic tests verify mechanics and fail-closed paths, not semantic candidate granularity or evidence completeness.

### Observed one-episode probe

Execution code commit: `0791e4c`. The pre-dispatch private plan recorded the code hashes, frozen input/request hashes, fixed model/config and one-call budget. The owner-authorized call completed with **1 provider dispatch / 0 retries**, reported model `gpt-6-luna`, and produced **8 bundles**. All eight passed mechanical source/anchor/reference validation; selected message counts were **2 / 4 / 2 / 2 / 2 / 2 / 12 / 2**, with one contiguous fragment per bundle. These counts do not establish correct topic separation, complete evidence selection or a memory-quality result. All results remain **NOT_VALIDATED** for semantic completeness; no source/bundle audit or owner semantic review occurred in this probe.

Observed request usage: 3,461 input tokens / 1,279 output tokens (855 reasoning tokens), 4,740 total; elapsed 12,980 ms for this single local probe, not a production performance estimate. The private `bundles.json` SHA256 is `1b78b348b736caca26142034283c8eda3056b454d655fa4f533e3c97b16cb5cf`; raw `provider-response.json` SHA256 is `d01ae457e4b67d3a4299a8d5762e667ed8e39ea0b0c2d4f98eb5fd83c9b11829`; `probe-summary.json` SHA256 is `482638d7eae4074cd9073d21535a63c252190fb1ca4fcf55cd855c151d4fab10`. All are 0600 under the same 0700 private directory outside Git. Rebuilding from the frozen source and retained selection produced byte-identical bundle output with **0 additional calls**.

Production DB writes, Vault reads/writes, migrations, Pi deployment/restart, EvidenceRef registrations, derived-state commits and downstream ambiguity/durability/extraction judgments were all **0**. Generation used the already-frozen local episode and did not reread production inputs. Next: review candidate granularity and source/bundle completeness against this full episode before feeding any bundle into the ambiguity path; episode-boundary adequacy and selection quality remain OPEN.

### Same-episode user-centered discovery probe — 2026-10-01

The owner authorized one additional Luna discovery call using the same retained
episode bytes and the new user-centered request. Execution code commit:
`c3c32fb`; episode SHA256 remains
`553759bb83a6144caf096af8a2716ceb3d6cd0ee94d83b43e49a930a9585760e`.
The previous request/result were not overwritten. Before dispatch, a new request
and one-call plan were frozen under
`/private/tmp/galpi-bundle-user-centered-z2u43qpi` (0700; files 0600).
Request SHA256:
`896029fc55c790b3fac80ee84740b55ac1db113781f9cfc03ee00385915deb51`.

Observed: **1 completed provider dispatch / 0 retries**, `gpt-6-luna`, **6
bundles**, selected-turn counts **1 / 1 / 1 / 1 / 9 / 1**, fragment counts
**1 / 1 / 1 / 1 / 3 / 1**. Input/output tokens: **3,594 / 1,544** (1,193
reasoning), total **5,138**; elapsed **15,546 ms** for this probe. Bundle SHA256:
`1425873c20f79839759406d06dd0b11570748b59560ab73c657b379a8bd99596`;
retained provider-response SHA256:
`824e005739eb451d8e8bf0d934eca6a6aea7207cba3528e34ab5ec5a58d842c4`.
Rebuilding from retained source/selection was byte-identical, with no new calls.

All six pass mechanical source/anchor validation and remain **NOT_VALIDATED**.
Operator comparison flags evidence-completeness concerns in the third and
fourth bundles: their one-turn selections omit available preceding object or
question context. This is not formal source-audit PASS/FAIL, owner semantic
approval or a downstream CLEAR/ESCALATE verdict. The former seventh candidate
is now the fifth, still one coherent decision-thread proposal with contextual
properties; those properties are not independently authorized storage items.
The change from eight to six does not establish improved discovery quality or
NO_WRITE for omitted candidates; prompt change and generation variation are
not disentangled by this one probe.

Focused bundle/adapter tests **19/19 PASS** and `git diff --check` pass. Current
probe: production DB/Vault reads/writes, deployment, migrations, downstream
judgments and storage commits **0**. Next: inspect and correct evidence selection
against the full frozen episode before ambiguity/durability/extraction; no
further model dispatch is covered by this probe's exhausted one-call budget.

### Independent-user-state discovery / partial reference comparison — 2026-10-01

Latest inspected baseline: `3e0fe03`; implementation/execution code commit:
`62a85ec`. Five operator-authored housing reference bundles were source-validated
and frozen before the call under `/private/tmp/galpi-bundle-user-state-Wcrxmn`
(0700; files 0600), reference SHA256:
`4cfc40320717a9c61ccd1daabad227d09bff34d85d960e990ba7a022a474d567`.
This is a partial development reference, not an exhaustive gold set, semantic
adjudication or a study fixture. The full original 30-message episode was reused
byte-for-byte; no DB/Vault reread. The revised instructions contain the known
housing-target example, so this is a development probe, not a blind/held-out
generalization measurement.

One preplanned `gpt-6-luna` call completed, **1 dispatch / 0 retries**, yielding
**12 bundles**. Each mechanically validated bundle has one fragment; selected
turn counts are **1 / 1 / 1 / 1 / 1 / 1 / 1 / 1 / 1 / 1 / 2 / 1**.
There are **6 housing anchors**: all five reference source locations appear as
separate selections, plus a separate location-confirmation response. This is
an observed location-level correspondence, not 5/5 semantic accuracy or
exhaustive discovery coverage. The current output does not include one personal
comparison present in the previous six-bundle proposal; neither inclusion nor
omission is a WRITE/NO_WRITE result.

Operator inspection flags that the budget and walking-preference bundles omit
their preceding questions/context, the completion bundle still omits its object
context, and the lease-choice anchor remains wider than the reference and needs
review. No result is repaired or assigned a downstream label. More individual
anchors do not establish adequate evidence selection; all outputs remain
**NOT_VALIDATED**. Local-model comparison and storage execution were not started.

Private hashes: request
`83a73b9488e50fb809d904066509d4bb47ed22c54ccc8345ffe85bf0118ab271`;
bundles `4ce523c2ac125a0165bdea044e07b4efd54089adc6070cd1861f21e1582d6ca2`;
retained provider response
`9a650c96a1438f5809e5c7a4903cb2c5c19d0aefe80d010853026744ba192131`.
Reproduction from retained source/selection was byte-identical with no new call.
Usage: **3,750 input / 1,489 output tokens** (1,034 reasoning), total **5,239**;
latency **16,138 ms** for this probe. Production DB/Vault reads/writes, migrations,
deployment, EvidenceRef binding and state commits: **0**.

Focused Builder/adapter tests **20/20 PASS**; complete focused storage/SDK/UI set
**146/146 PASS**, diff check and handoff-body equality pass. Full suite was not
repeated. Next: inspect target-specific evidence completeness before feeding
these candidates downstream or comparing a local selector; the one-call budget
is exhausted and no automatic retry is permitted.

### Fixed-anchor evidence selection — 2026-10-01

The owner authorized separating anchor selection from evidence selection for one
development case. The existing discovery API/CLI retains its behavior. Passing
an explicit source-grounded `anchor` to `buildBundleSelectionRequest` and
`discoverEvidenceBundles` instead uses
`memory-fixed-anchor-evidence-selection-v1`: the whole retained episode is
visible, but the selector may only select evidence for that already-fixed target.
The existing bundle schema, source validation and constructor are reused. An
invalid/nonunique anchor fails before dispatch; a changed anchor, zero bundles
or additional bundles fails after selection. There is no repair/retry or
downstream judgment, and semantic completeness remains NOT_VALIDATED.

This is not a conclusion that anchor-first evidence selection is impossible.
The earlier combined discovery probes exposed omissions; they did not test a
separate fixed-target evidence-selection step. Full-episode evidence remains a
possible comparison, not the adopted replacement for target-specific selection.

Pre-dispatch scope: use the same private 30-message episode (1706–1735), with raw
SHA256 `553759bb83a6144caf096af8a2716ceb3d6cd0ee94d83b43e49a930a9585760e`,
and fix the budget anchor at message 1726 before the call. One Luna call is
authorized, with the existing model/config and maxRetries=0. No expected
evidence-turn list is supplied to the model. Inspect whether relevant preceding
question/context is retained against the original episode; this is a known
development example, not held-out evaluation. No DB/Vault reread, automatic
anchor discovery, Ambiguity/Durability/Extractor judgment or state commit is in
scope. Mechanical tests do not establish evidence completeness.

Pre-dispatch validation: Bundle Builder/adapter **24/24 PASS**; complete focused
storage/SDK/UI regression **150/150 PASS**. `git diff --check` passes. The full
repository suite was not repeated for this isolated development path.

#### Observed fixed-budget-anchor probe

Execution code commit: `c3b939cabd066bdf8994cb51e5abb682ee6222fe`.
Before dispatch the source/request/code hashes, fixed anchor and one-call budget
were frozen under `/private/tmp/galpi-bundle-fixed-anchor-qeuaqm4q` (0700; files
0600). Plan SHA256:
`256b83f131685d85c65ef75e473852fd89a6f63db37b02715c539a498011baa0`;
request SHA256:
`08b7787811e67b3213af042ddaeb8150d1b49de369c020320627584a25468b15`.

Observed: **1 completed provider dispatch / 0 retries**, `gpt-6-luna`, but **0
accepted bundles**. The provider widened the fixed budget span to include the
following school question in the same message. The wrapper rejected this with
`FIXED_ANCHOR_CHANGED`. Its selected evidence IDs were 1725–1728, including the
preceding budget question absent from the combined-discovery selection. This
presence check is not evidence-completeness approval or a downstream label.
No output was repaired, adopted or automatically retried. This single rejected
attempt does not establish that anchor-first selection is infeasible; the model
was unnecessarily required to echo the immutable target as well as choose its
evidence. Returning evidence IDs only is a possible next interface simplification,
not implemented or tested by this attempt.

Retained provider-response SHA256:
`14ae33de27d2d00af1a8df23561e19059303cc1b7776eda83ce5e403bd63ac62`;
retained selection SHA256:
`1710d0d281663dbbcb5723f6889ea8512836a2f8c6ab11df95fcdb49374b55e6`.
Usage: **3,491 input / 508 output tokens** (432 reasoning), total **3,999**.
The original episode bytes/hash remain unchanged. Production DB/Vault
reads/writes, EvidenceRef registration, downstream judgments and state commits
were **0**. The one-call budget is exhausted. Next: remove target rewriting from
the selector's responsibility before another separately authorized probe; no
local selector or downstream pipeline execution has begun.

### Evidence-IDs-only interface / low–medium comparison — 2026-10-01

Owner-approved scope: retain the fixed-anchor-first pipeline, return only
`{evidenceTurnIds: [...]}` from the selector, then compare low/medium on the same
known budget target. The current fixed-anchor request is
`memory-fixed-anchor-evidence-ids-v1`; the earlier anchor-echo request above is
historical and rejected before new provider dispatch. The code keeps the
validated immutable anchor from the frozen request and constructs exactly one
bundle using the returned IDs. Extra fields, including an echoed/replaced anchor,
fail closed. Existing nonempty/unique/source-bound evidence and mandatory anchor
turn checks remain; omitted evidence is not silently added. Discovery behavior
and the default CLI/selector reasoning effort remain medium. The development
adapter accepts explicit low/medium for this comparison, with no production
configuration or model-selection change.

Before answers, fix the same retained 30-message episode/hash and message-1726
budget anchor, common prompt/schema/model/config and execution order **low then
medium**, one independent call per effort. Only `reasoning.effort` differs in the
API bodies. Maximum total dispatches **2**, no retries, additional cases or
output repair. Inspect selected source turns for the preceding question,
referents/units, relevant conditions/corrections and unrelated context; preserve
both selections. Do not supply an expected evidence list to the provider.

This is a two-call development comparison on a known example, not a causal
quality estimate or a model/effort winner. Generation variation is not controlled
by one sample per effort. No Ambiguity/Durability/Extractor labels or storage
commits are produced; evidence completeness remains NOT_VALIDATED. The previous
failed attempt and earlier discovery probes remain unchanged. No current
DB/Vault access, Pi deployment or local-model run is in scope.

Pre-dispatch validation: Builder/adapter **25/25 PASS**, complete focused
storage/SDK/UI regression **151/151 PASS**, and `git diff --check` PASS. Synthetic
transport tests compare entire low/medium API bodies and the unchanged default
medium body. The full repository suite was not repeated for this isolated
development change; these checks do not establish semantic selection quality.

#### Observed low–medium fixed-budget comparison

Execution code commit: `85f23e4fc9cd9b4603c97a5c9da2b21b95634503`;
baseline: `1d7a89436d7c2de05d7d44ba7caf9596da971cd7`. The common
episode/anchor/request, both complete API bodies and low-then-medium call order
were frozen before dispatch under
`/private/tmp/galpi-bundle-anchor-effort-356htlug` (0700; files 0600).
Plan SHA256:
`e671bb93654bb937b307ac36508b462b3b374ff7a1d6956002605e5621d59196`;
common request SHA256:
`0598efedeba2f254d4da01d7c4316dc92b47ac95a7301712743c7a995d0d8dd5`.
Pre-dispatch mock capture and actual transport body checks established that
only reasoning effort differed. No expected evidence list was supplied.

Observed: **2 completed provider dispatches / 0 retries**, both `gpt-6-luna`.
Each produced one mechanically valid bundle with the original fixed anchor
preserved by code, without output repair. Source IDs/counts are observations,
not semantic accuracy scores:

| Effort | Selected message IDs | Count / fragments | Input / output / reported reasoning tokens | Call latency |
|---|---|---|---|---|
| low | 1723–1726 | 4 / 1 | 3,433 / 35 / 0 | 1,986 ms |
| medium | 1724–1730 | 7 / 1 | 3,433 / 540 / 491 | 7,691 ms |

Operator comparison against the retained source: both include the immediate
preceding budget question and the user's tentative lease-choice context. Low
selects a narrower preceding-context view; medium also selects subsequent
school/campus confirmation. This does not establish that the extra context is
always unnecessary or that low is generally better. The whole anchor message
still includes another question as evidence, without adding another storage
target. Assistant interpretation of monetary units is not independently adopted
as a user fact. No ambiguity/durability/extraction verdict was made.

Bundle SHA256: low
`a056725d2419a19aeae8070506e5601a13b9a27bf563b168778b5fc6498ebe03`;
medium `83ac26dc85c359a153fcba473803c1ca45775613e48f92f89c1a7c1e27a1e67d`.
Provider-response SHA256: low
`bbc40368546c6e68ecf85e0bfb822bc2929053fa4062db4490e218fb432e463a`;
medium `092f9d193e2a2db179097e576fe4120a17cd87838b7461ca9af817df9009b1a4`.
Comparison summary SHA256:
`e4a581ab09e36f6a5306c470e8098a097c5f8f2ad97eae49096d7c4755f6ebfa`.
Both bundles reproduced byte-identically from retained IDs/source with **0
additional calls**. Original episode bytes/hash are unchanged. Production
DB/Vault reads/writes, EvidenceRef registrations, downstream judgments and state
commits: **0**. Both results remain **NOT_VALIDATED** for evidence completeness;
the two-call budget is exhausted. Default medium is unchanged, and no effort
winner/production policy is selected. Next: owner inspection of these two
target-specific views before any downstream or separately budgeted probe.

### Fixed-target low probes / formation walkthrough — 2026-10-02

The owner authorized two additional development selections, one each for the
walking-distance preference and tentative rental-choice targets in the same
retained 30-message episode. Baseline: `5c60a088566799e7813cd7b605bfe2c3418817fd`;
selector implementation remains `85f23e4`. No code change is required.

Before dispatch freeze both source-grounded anchors (messages 1732 and 1724),
requests, complete API bodies and execution order **walking then lease choice**.
Use gpt-6-luna/low, current_turn, 4096 output tokens, store:false, tools absent
and maxRetries:0. Maximum dispatches **2**, one per target, no retry, repair or
additional case. Reuse the original episode raw hash
`553759bb83a6144caf096af8a2716ceb3d6cd0ee94d83b43e49a930a9585760e`;
do not reread current DB/Vault. The selector receives no expected evidence list.
Inspect referent/question context for walking distance and conditional/tentative
lease-choice context against the full source.

After inspecting the retained selections, trace one bundle through the agreed
Ambiguity → Durability → Extractor responsibility boundaries as an **operator
design walkthrough**, not execution of those model stages, owner gold or an
accepted ingress candidate. No separate downstream calls or semantic labels in
Builder output are authorized. Preserve the one-target boundary, conditions
and attribution. Current USER/primary_laptop storage does not accept contextual
housing preferences/choice states; do not invent an attribute, generic scope or
family registration to make the example writable. Source binding and actual
commit remain unperformed. The separate P1-B6 research contract is unchanged.

Pre-dispatch validation: existing Builder/adapter **25/25 PASS**. The full suite
is not repeated for this no-code development probe; previous regression results
remain historical. Source/anchor/body checks will also run in private preflight.

#### Observed selections and operator walkthrough

The two-call plan/request/code hashes were frozen before dispatch in
`/private/tmp/galpi-bundle-referent-condition-f4920s4a` (0700; files 0600).
Plan SHA256:
`be0dd86e5ebc46b0ccca147edf48d7e69ceb01ebcb64355b6d4c4913dfd45879`.
Request SHA256: walking
`714c8fabb75f510748bd7181ffb2741c8f71a9e9554f8cd5d6d52fe59bcde0a9`;
lease choice `70ecbededa2745451eb2f8d780f422788042f69d22fb53f1f857535317ab026d`.

Observed: **2 completed gpt-6-luna/low dispatches / 0 retries**. Both produced
one mechanically valid, fixed-anchor bundle without output repair:

| Target | Selected message IDs | Count / fragments | Input / output / reported reasoning tokens | Call latency |
|---|---|---|---|---|
| Walking preference | 1730–1732 | 3 / 1 | 3,432 / 31 / 0 | 13,422 ms |
| Tentative lease choice | 1722–1725 | 4 / 1 | 3,432 / 35 / 0 | 1,943 ms |

Operator source comparison: walking includes the school-distance choice
question and user reply, but retains the earlier affirmation without its
available antecedent question (1729). The destination mention in assistant
context does not independently prove the user's campus confirmation. This is a
retained evidence-link concern, not automatic ESCALATE for the narrower walking
preference target. No omitted turn was patched into the frozen output.

Lease choice includes the preceding question and the original tentative status,
conditional graduate-school possibility and possible stay duration. These
conditions inform the single target; they do not authorize separate confirmed
education/duration/contract claims. Assistant advice remains attributed context.
These are operator observations, not formal bundle-audit PASS or owner gold.

The private **operator design walkthrough** uses the lease-choice bundle. Under
the given-status rule (retained in the frozen P1-B6 v4 contract), a supplied
tentative/undecided choice can illustrate CLEAR without resolving the eventual
choice. Durability is illustrated as a candidate for the ongoing search, not a
lifelong preference or mutation authority. Extraction must preserve that one
tentative choice and its conditions, with owning-source/span references; it
must not convert conditions into separate confirmed claims. No downstream model
stage, accepted candidate, EvidenceRef registration or semantic approval was
performed. The illustrative readings are not Builder labels or research gold.

This exposes an unimplemented representation boundary: the current General Fact
handler supports only USER/primary_laptop, not contextual/conditional housing
choice states. No family, attribute, generic scope or candidate schema is opened
by this walkthrough. Before a real Extractor/Router connection, its output must
distinguish a representable supported candidate from an unsupported target while
preserving the original target/evidence. This is the next design question, not
an adopted new ingress shape or a request to implement another family now.

Bundle SHA256: walking
`d549f1276990f85324a743a077d9806a961e49281a7469f14c6e692c64392947`;
lease choice `055f526ac9b0fbaddc540122f7e2b9b368cf0302b9e897f190823af50f62acc6`.
Provider-response SHA256: walking
`014f870398317367ff60884506dcf6b5e5059bba24ee7be964d3990618a6137a`;
lease choice `c4b96bafabe85b481332611f5bdaa03f8e3c3855204b76bee0dbe4c4e1b4b5fb`.
Probe summary SHA256:
`48fe858881850e508da297f4dfd21579950ae723b6df0502e6fbd534f49cc3d1`.
Private operator-observation SHA256:
`c76b7b94febdda1a37a59124d80c0ebfa8765e5950a5aebb107cbdb8b60df905`;
private illustrative walkthrough SHA256:
`576546ca87e19186a45825608b13472306576fdf5adc84345463a9ac771f1b2f`.
Both bundles reproduced byte-identically from retained selections with **0
additional calls**. Original episode bytes/hash remain unchanged. Production
DB/Vault reads/writes, downstream model calls, state commits, migrations and Pi
deployment: **0**. Both outputs remain NOT_VALIDATED; the two-call budget is
exhausted. No general low-effort quality/latency claim or default-setting change
follows from these examples.

#### Owner-requested unchanged repeat — 2026-10-02

At owner request, repeat both preceding targets once, walking then lease choice,
from baseline `d64cd117053626e6e74ce6e0a81728da9f6bb82c`. The intervening OCR
commit did not change this selector. This is a separately authorized development
repeat, not an automatic retry or repair of the preceding frozen selections.
Before dispatch, the private plan fixed a new two-call budget and verified that
both request files, complete API bodies and selector code hashes matched the
preceding trial exactly. Source bytes, anchors, low configuration and no-retry
policy were unchanged; no expected evidence IDs were supplied to the model.

Private directory: `/private/tmp/galpi-bundle-referent-condition-repeat-_lgzuh7z`.
Plan SHA256: `44df844a9c2ce14002190d504d1dfe21d582007492e91e17afc2baec85b99476`.
Observed: **2 completed dispatches / 0 retries**, walking 2,062 ms and lease choice
2,113 ms. Walking again selected 1730–1732; lease choice again selected 1722–1725.
Both frozen bundle files are byte-identical to their predecessors, with the same
bundle hashes. Offline reconstruction from the new retained selections also
reproduced both bundles byte-identically without further calls. The walking
antecedent omission therefore remains; repeated identical output does not prove
semantic completeness. Neither output was repaired or promoted to semantic gold.
Summary SHA256: `0087b69216805d7288435fb42f0b24df5a4d365a473ce42c2df5b46f6f8818b2`.
Production DB/Vault access, downstream model calls and storage commits remain
**0**. No code or default changed; semantic completeness remains NOT_VALIDATED.
No full-suite rerun was needed for this documentation-only probe record; the
private request/body/source and offline reconstruction checks above were run.

### Development bundle-completeness audit seam — 2026-10-02

Owner-approved scope at baseline `771f7b03121affbe8699671f2d07a7fdb477f5af`:
add the audit request/result boundary and synthetic tests only, with actual model
calls **0**. Reuse `lib/memory-storage/bundle-builder.js`; no new provider, CLI,
production route, schema or automatic pipeline connection is introduced.

`buildBundleAuditRequest(episode, bundle)` reconstructs the exact existing bundle
through the source/anchor constructor before accepting it. Edited source, spans,
selection order, context, identity or fragment metadata fail before the auditor
is invoked. The immutable request contains the full frozen source and one exact
selected bundle under `memory-evidence-bundle-audit-v1`.

The audit asks whether omitted evidence or another selection defect materially
changes the interpretation of **this TARGET**. An omitted preceding question is
not automatically a failure; target-relevant interpretation is the criterion.
This follows the source-completeness question already used in the separate
local-memory study, without importing that study's labels, authority or gate.

`auditEvidenceBundle(episode, bundle, auditBundle)` requires an explicit auditor
callback and invokes it once. It accepts only `disposition` (PASS / FAIL /
UNCERTAIN), `missingEvidenceTurnIds` and a nonempty diagnostic `reason`. Missing
IDs must exist in the frozen episode, be absent from the selection, and be unique;
PASS requires an empty list. FAIL may describe another selection defect without
a missing ID. The report binds source/bundle hashes and canonicalizes IDs in source
order. Malformed results/provider failure fail closed without retry or repair.

The original selection and `semanticCompleteness: NOT_VALIDATED` are preserved.
An audit PASS is not semantic approval, HUMAN gold, CLEAR/ESCALATE, WRITE or
storage authority; FAIL/UNCERTAIN must not be silently promoted for downstream
use. Actual auditor/provider evaluation and downstream wiring remain OPEN. No
current private bundle was adjudicated by these synthetic tests. Audit reasons
may contain private source details and belong in private artifacts, not Git/logs.
Next is an explicitly bounded audit probe on the retained walking/lease bundles;
selection repair and later Ambiguity/Durability/Extractor are separate work.

Validation: added six synthetic audit tests (the initial red run failed on the
absent helpers), then the complete focused Builder/storage/proposer/review set
passed **157/157**, including all **31** Builder/audit tests. Local
`npm test -- --test-concurrency=2`: **1,958 PASS / 2 FAIL / 3 SKIP** (1,963 total).
Failures are the existing dark-theme assertions in `test/assistant-task-ui.test.js`
(lines 219 and 312); the test and checked app/CSS bytes match the pre-edit baseline.
No unrelated UI repair is included. `git diff --check` and AGENTS/CLAUDE body
equality pass. Synthetic callback results validate mechanics, not audit judgment
quality. Actual external/model calls, production DB/Vault/Pi access, source binding
and state commits: **0**.

#### Retained two-bundle audit probe — 2026-10-02

The owner authorized a bounded actual audit of the retained walking/lease-choice
bundles and requested their exact selected views. Baseline: `92228e29ef48390965864d2d40217741bd8adecc`.
A private runner reused the existing audit request/result functions and OpenAI SDK
transport; no repository adapter, production connection or prompt change was made.
Before dispatch, freeze source/bundle/request/body/code hashes and walking-then-lease
order: gpt-6-luna, medium/current_turn, 4096 output tokens, store:false, tools absent,
60-second timeout and SDK/request maxRetries:0. Budget **2**, one call per bundle,
no retry, selection repair, downstream classification or storage.

Private directory: `/private/tmp/galpi-bundle-audit-Cpbqd8` (0700; files 0600).
Plan SHA256: `ffe3fb53a3667f0b6aa89c31bc7980a54929e80bcf9ee49fc09e5b0d968c2746`.
Two synthetic transport preflight checks passed before actual calls. Requests:
walking `5fdec4532f75d7fd8e76c3a19e83c54e19a1cfd562b5133cdf4886df99794b33`;
lease `cd2e99d4406dbd3c1aab0e40938d4dbaf2bd4b53dc5b32acb0d6462ce0bbe3f7`.

Observed **2 completed dispatches / 0 retries**, both **PASS**, neither reporting
missing evidence IDs. Walking: 3,720 input / 239 output (154 reasoning) tokens,
4,183 ms. Lease: 4,085 input / 687 output (587 reasoning) tokens, 6,658 ms.
The auditor considered the selected immediate question/context sufficient for
the walking target; the earlier affirmation's omitted antecedent was not judged
material to that target. Lease conditions were judged preserved; other later
independent details were not required for this target. These are model audit
observations, not independently validated completeness, ambiguity labels or owner
gold. No omitted evidence was inserted and no original output was changed.

Report SHA256: walking `5b90277621424d1ab75712e539d0990c1d59d2549876cee47a409880ef2095fe`;
lease `7761e4dc4971795039a5aaf1c2811679cbefb2c820a271c6803424af0f83dad0`.
Summary SHA256: `bc0fd682ce7c9106b85ac1dec9b986e586267cd8844e37c0a090125c6cbb5668`.
Original source and both bundle raw hashes remain unchanged. Production DB/Vault
access, Pi access, EvidenceRef registrations, downstream model calls and state
commits: **0**. Raw source, bundle views, provider responses and audit reasons
remain private outside Git. No full regression rerun was required for this no-code
probe receipt; the previous implementation validation remains historical.
