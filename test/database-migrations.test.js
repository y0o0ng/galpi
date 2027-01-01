'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { sha256 } = require('../lib/content-hash');
const {
  LATEST_SCHEMA_VERSION,
  migrations,
  runDatabaseMigrations,
} = require('../lib/database-migrations');
const { createTopicChunkStore } = require('../lib/topic-chunk-store');

function createLegacyDatabase() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      model TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE notes (
      id INTEGER PRIMARY KEY,
      filename TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      note_type TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      codex_status TEXT NOT NULL DEFAULT 'pending'
    );
    CREATE TABLE auto_save_decisions (
      id INTEGER PRIMARY KEY,
      decision TEXT NOT NULL,
      action TEXT
    );
    CREATE TABLE note_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chunk_id TEXT UNIQUE NOT NULL,
      note_filename TEXT NOT NULL,
      note_title TEXT NOT NULL,
      chunk_type TEXT NOT NULL,
      content TEXT NOT NULL,
      source_session TEXT,
      source_user_message INTEGER,
      source_assistant_message INTEGER,
      embedding TEXT,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    );
    CREATE TABLE assistant_retrieval_shadow_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      mode TEXT NOT NULL,
      notes_json TEXT NOT NULL,
      chunks_json TEXT NOT NULL,
      context_chars INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    );
  `);
  return db;
}

function migrateThrough(db, lastVersion) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL DEFAULT (strftime('%s','now')))");
  const insertVersion = db.prepare('INSERT INTO schema_version (version, name) VALUES (?, ?)');
  for (const migration of migrations.filter(item => item.version <= lastVersion)) {
    if (migration.ownsTransaction) {
      migration.up(db);
      insertVersion.run(migration.version, migration.name);
    } else {
      db.transaction(() => {
        migration.up(db);
        insertVersion.run(migration.version, migration.name);
      })();
    }
  }
}

test('general_fact migrations upgrade schema 30 once and enforce transition/provenance constraints', () => {
  const db = createLegacyDatabase();
  try {
    migrateThrough(db, 30);
    db.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (1, ?, ?, ?, 100)')
      .run('session', 'user', 'owning source');
    const before = db.prepare('SELECT * FROM messages').all();
    const result = runDatabaseMigrations(db);
    assert.deepEqual(result.applied.slice(0, 2), [
      { version: 31, name: 'memory_general_fact_storage' },
      { version: 32, name: 'memory_general_fact_reviews' },
    ]);
    assert.deepEqual(runDatabaseMigrations(db).applied, []);
    assert.deepEqual(db.prepare('SELECT * FROM messages').all(), before);
    db.pragma('foreign_keys = ON');
    const insertCandidate = db.prepare(`INSERT INTO memory_general_fact_candidates
      (candidate_id, subject, attribute_key, candidate_json, evidence_ids_json)
      VALUES (?, 'USER', 'primary_laptop', '{}', '[]')`);
    for (const id of ['c1', 'c2', 'c3']) insertCandidate.run(id);
    const insertState = db.prepare('INSERT INTO memory_general_fact_states (state_id, candidate_id, value) VALUES (?, ?, ?)');
    insertState.run('s1', 'c1', 'First');
    insertState.run('s2', 'c2', 'Second');
    assert.throws(() => insertState.run('duplicate', 'c1', 'Other'), /UNIQUE/);
    assert.throws(() => insertState.run('null', 'c3', null), /NOT NULL/);
    const insert = db.prepare(`INSERT INTO memory_general_fact_transitions
      (transition_id, subject, attribute_key, revision, candidate_id, previous_state_id,
       next_state_id, transition, change_class, replay_sha256)
      VALUES (?, 'USER', 'primary_laptop', ?, ?, ?, ?, ?, ?, ?)`);
    const sha = 'a'.repeat(64);
    insert.run('t1', 1, 'c1', null, 's1', 'CREATE', null, sha);
    assert.throws(() => insert.run('t2', 1, 'c2', 's1', 's2', 'SUPERSEDE', 'WORLD_UPDATE', sha), /UNIQUE/);
    assert.throws(() => insert.run('t2', 2, 'c2', 's1', 's2', 'SUPERSEDE', null, sha), /CHECK/);
    assert.throws(() => insert.run('t2', 2, 'c2', 's1', 's2', 'REVISE', 'WORLD_UPDATE', sha), /CHECK/);
    assert.throws(() => insert.run('t2', 2, 'c2', 's1', null, 'NO_CHANGE', 'ADDITIONAL_CONTEXT', sha), /CHECK/);
    assert.throws(() => db.prepare('INSERT INTO memory_general_fact_transition_evidence VALUES (?, ?)')
      .run('t1', 'missing'), /FOREIGN KEY/);
  } finally { db.close(); }
});

test('review migration upgrades schema 31 once and constrains complete decision records', () => {
  const db = createLegacyDatabase();
  try {
    migrateThrough(db, 31);
    assert.deepEqual(runDatabaseMigrations(db).applied.slice(0, 1), [{ version: 32, name: 'memory_general_fact_reviews' }]);
    assert.deepEqual(runDatabaseMigrations(db).applied, []);
    db.pragma('foreign_keys = ON');
    db.prepare(`INSERT INTO memory_general_fact_candidates
      (candidate_id, subject, attribute_key, candidate_json, evidence_ids_json)
      VALUES ('c', 'USER', 'primary_laptop', '{}', '[]')`).run();
    const insert = db.prepare(`INSERT INTO memory_general_fact_reviews
      (review_id, candidate_id, replay_sha256, proposal_json, proposal_sha256, package_sha256)
      VALUES (?, ?, ?, '{}', ?, ?)`);
    const sha = 'a'.repeat(64);
    insert.run('r', 'c', sha, sha, sha);
    assert.throws(() => insert.run('r', 'c', sha, sha, sha), /UNIQUE/);
    assert.throws(() => insert.run('bad', 'missing', sha, sha, sha), /FOREIGN KEY/);
    assert.throws(() => db.prepare(`UPDATE memory_general_fact_reviews
      SET decision = 'APPROVE', decision_reason = '', decided_at = 100 WHERE review_id = 'r'`).run(), /CHECK/);
    assert.throws(() => db.prepare(`UPDATE memory_general_fact_reviews
      SET decision = 'HOLD', decided_at = 100 WHERE review_id = 'r'`).run(), /CHECK/);
    db.prepare(`UPDATE memory_general_fact_reviews
      SET decision = 'HOLD', decision_reason = '', decided_at = 100 WHERE review_id = 'r'`).run();
    assert.equal(db.prepare('SELECT decision FROM memory_general_fact_reviews').get().decision, 'HOLD');
  } finally { db.close(); }
});

test('database migrations upgrade a legacy DB sequentially and remain idempotent', () => {
  const db = createLegacyDatabase();
  db.prepare(`
    INSERT INTO notes (id, filename, title, note_type, archived)
    VALUES (1, 'topic.md', 'Topic', 'topic', 0)
  `).run();
  db.prepare(`
    INSERT INTO note_chunks (
      chunk_id, note_filename, note_title, chunk_type, content
    ) VALUES (?, ?, ?, ?, ?)
  `).run('qa-legacy', 'topic.md', 'Topic', 'topic_qa', 'Q: 질문  \r\nA: 답변');

  const first = runDatabaseMigrations(db);
  assert.equal(first.currentVersion, LATEST_SCHEMA_VERSION);
  // 레거시 DB는 1부터 최신까지 빠짐없이 순서대로 올라와야 한다. 번호를 손으로
  // 적어두면 마이그레이션이 붙을 때마다 이 줄이 낡아서 진짜 계약을 가린다.
  assert.deepEqual(
    first.applied.map(item => item.version),
    Array.from({ length: LATEST_SCHEMA_VERSION }, (unused, index) => index + 1),
  );
  assert.deepEqual(
    db.prepare('SELECT version FROM schema_version ORDER BY version').all(),
    Array.from({ length: LATEST_SCHEMA_VERSION }, (unused, index) => ({ version: index + 1 })),
  );

  const chunk = db.prepare(`
    SELECT content_sha256 AS contentSha256, index_status AS indexStatus
    FROM note_chunks
    WHERE chunk_id = 'qa-legacy'
  `).get();
  assert.equal(chunk.contentSha256, sha256('Q: 질문\nA: 답변'));
  assert.equal(chunk.indexStatus, 'ready');
  assert.ok(
    db.prepare('PRAGMA table_info(assistant_retrieval_shadow_runs)')
      .all()
      .some(column => column.name === 'query_sha256'),
  );
  assert.ok(
    db.prepare('PRAGMA table_info(assistant_retrieval_shadow_runs)')
      .all()
      .some(column => column.name === 'active_notes_json'),
  );
  db.prepare(`
    INSERT INTO assistant_retrieval_shadow_runs (
      mode, notes_json, chunks_json, active_notes_json
    ) VALUES ('chat:gpt-single-v1:a2', '[]', '[]', '[]')
  `).run();
  assert.deepEqual(
    db.prepare(`
      SELECT active_notes_json AS activeNotesJson
      FROM assistant_retrieval_shadow_runs
      ORDER BY id ASC
    `).all(),
    [{ activeNotesJson: '[]' }],
  );
  assert.deepEqual(
    db.prepare(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table' AND name = 'research_memory_inference_observations'
    `).get(),
    { name: 'research_memory_inference_observations' },
  );
  db.prepare(`
    INSERT INTO research_memory_inference_observations (
      observation_id, workload_type, occurred_at,
      opportunity, hard_gated, local_eligible, executed,
      source_event_sha256, ledger_schema_version, instrumentation_version,
      guard_scope, reason_code
    ) VALUES (?, 'ambiguity_escalation', 1, 1, 0, 1, 0, ?, 1,
      'xion-local-memory-inference-p0-v1', 'none', 'none')
  `).run('a'.repeat(64), 'b'.repeat(64));
  assert.throws(() => db.prepare(`
    INSERT INTO research_memory_inference_observations (
      observation_id, workload_type, occurred_at,
      opportunity, hard_gated, local_eligible, executed,
      source_event_sha256, ledger_schema_version, instrumentation_version,
      guard_scope, reason_code
    ) VALUES (?, 'retrieval_routing', 1, 1, 0, 1, 0, ?, 1,
      'xion-local-memory-inference-p0-v1', 'none', 'none')
  `).run('c'.repeat(64), 'd'.repeat(64)), /CHECK/);
  assert.deepEqual(
    db.prepare(`
      SELECT content_sha256 AS contentSha256, indexed_sha256 AS indexedSha256,
             index_status AS indexStatus, ai_readable AS aiReadable,
             owner_agent AS ownerAgent
      FROM notes
      WHERE filename = 'topic.md'
    `).get(),
    {
      contentSha256: null,
      indexedSha256: null,
      indexStatus: 'pending',
      aiReadable: 1,
      ownerAgent: null,
    },
  );
  assert.deepEqual(
    db.prepare(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table' AND name IN ('app_settings', 'model_catalog_cache')
      ORDER BY name
    `).all(),
    [
      { name: 'app_settings' },
      { name: 'model_catalog_cache' },
    ],
  );
  assert.deepEqual(
    db.prepare('PRAGMA table_info(messages)').all()
      .filter(column => [
        'model_selection',
        'model_catalog_generation',
        'runtime_generation',
        'reasoning_effort',
      ].includes(column.name))
      .map(column => column.name),
    [
      'model_selection',
      'model_catalog_generation',
      'runtime_generation',
      'reasoning_effort',
    ],
  );
  assert.deepEqual(
    db.prepare('PRAGMA table_info(codex_jobs)').all()
      .filter(column => [
        'model_selection',
        'model_id',
        'model_catalog_generation',
      ].includes(column.name))
      .map(column => column.name),
    [
      'model_selection',
      'model_id',
      'model_catalog_generation',
    ],
  );
  assert.deepEqual(
    db.prepare(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table' AND name IN (
        'assistant_tasks', 'assistant_task_events', 'assistant_reminders',
        'assistant_push_subscriptions', 'assistant_push_deliveries',
        'assistant_schedule_note_projections', 'assistant_shortcut_credentials',
        'voice_shortcut_receipts'
      )
      ORDER BY name
    `).all(),
    [
      { name: 'assistant_push_deliveries' },
      { name: 'assistant_push_subscriptions' },
      { name: 'assistant_reminders' },
      { name: 'assistant_schedule_note_projections' },
      { name: 'assistant_shortcut_credentials' },
      { name: 'assistant_task_events' },
      { name: 'assistant_tasks' },
      { name: 'voice_shortcut_receipts' },
    ],
  );

  const second = runDatabaseMigrations(db);
  assert.deepEqual(second, { currentVersion: LATEST_SCHEMA_VERSION, applied: [] });
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM schema_version').get().count,
    LATEST_SCHEMA_VERSION,
  );
  db.close();
});

test('schema v25 preserves historical shortcut replay behavior and constrains can_continue', () => {
  const db = createLegacyDatabase();
  migrateThrough(db, 24);
  const subscriptionId = Number(db.prepare(`
    INSERT INTO assistant_push_subscriptions (endpoint, p256dh, auth, status)
    VALUES ('https://web.push.apple.com/historical-shortcut', 'key', 'auth', 'active')
  `).run().lastInsertRowid);
  const credentialId = Number(db.prepare(`
    INSERT INTO assistant_shortcut_credentials (
      subscription_id, token_sha256, token_prefix, status, created_at
    ) VALUES (?, ?, 'prefix12', 'active', 100)
  `).run(subscriptionId, 'a'.repeat(64)).lastInsertRowid);
  db.prepare(`
    INSERT INTO voice_shortcut_receipts (
      credential_id, request_id, request_sha256, status,
      conversation_id, attempt_count, created_at, updated_at
    ) VALUES (?, '00000000-0000-4000-8000-000000000025', ?, 'pending', 'historical-conversation', 1, 100, 100)
  `).run(credentialId, 'b'.repeat(64));
  const tablesBefore = db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
  `).all();

  const result = runDatabaseMigrations(db);
  assert.deepEqual(result.applied, [
    { version: 25, name: 'voice_shortcut_conversation_control' },
    { version: 26, name: 'retrieval_query_resolution_trace' },
    { version: 27, name: 'independent_ddays' },
    { version: 28, name: 'lecture_notes_capture' },
    { version: 29, name: 'memory_evidence_refs' },
    { version: 30, name: 'lecture_sessions_capture' },
    { version: 31, name: 'memory_general_fact_storage' },
    { version: 32, name: 'memory_general_fact_reviews' },
    { version: 33, name: 'lecture_session_markers' },
    { version: 34, name: 'lecture_trash' },
    { version: 35, name: 'lecture_handwriting_samples' },
    { version: 36, name: 'lecture_sticky_qa' },
    { version: 37, name: 'reels_candidates' },
    { version: 38, name: 'reels_run_retries' },
    { version: 39, name: 'reels_episodes' },
    { version: 40, name: 'reels_episode_revisions' },
    { version: 41, name: 'reels_uploads' },
    { version: 42, name: 'reels_candidate_everyday_door' },
    { version: 43, name: 'card_news_pipeline' },
    { version: 44, name: 'mail_reply_attempts' },
    { version: 45, name: 'mail_client_cache' },
    { version: 46, name: 'mail_client_action_receipts' },
    { version: 47, name: 'mail_client_compose_receipts' },
    { version: 48, name: 'mail_workspace_smart' },
    { version: 49, name: 'mail_client_contacts' },
    { version: 50, name: 'ledger_imports' },
    { version: 51, name: 'ledger_month_sources' },
    { version: 52, name: 'ledger_economic_type' },
    { version: 53, name: 'ledger_mail_history' },
    { version: 54, name: 'ledger_asset_snapshots' },
    { version: 55, name: 'ledger_managed_assets' },
    { version: 56, name: 'ledger_account_inclusion' },
    { version: 57, name: 'ledger_snapshot_absences' },
    { version: 58, name: 'ledger_decisions' },
    { version: 59, name: 'ledger_notifications' },
    { version: 60, name: 'ledger_notification_decisions' },
    { version: 61, name: 'ledger_budget_events' },
    { version: 62, name: 'ledger_recurring_events' },
    { version: 63, name: 'ledger_recurring_decisions' },
    { version: 64, name: 'ledger_goals' },
    { version: 65, name: 'ledger_refreshes' },
    { version: 66, name: 'ledger_mail_reads' },
    { version: 67, name: 'ledger_mail_read_activation' },
  ]);
  assert.equal(result.currentVersion, LATEST_SCHEMA_VERSION);
  assert.deepEqual(
    db.prepare(`SELECT can_continue AS canContinue FROM voice_shortcut_receipts`).get(),
    { canContinue: 0 },
  );
  db.prepare('UPDATE voice_shortcut_receipts SET can_continue = 1').run();
  assert.equal(
    db.prepare('SELECT can_continue AS canContinue FROM voice_shortcut_receipts').get().canContinue,
    1,
  );
  assert.throws(
    () => db.prepare('UPDATE voice_shortcut_receipts SET can_continue = 2').run(),
    /CHECK/,
  );
  assert.deepEqual(
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN (
      'ledger_imports', 'ledger_source_rows',
      'ledger_accounts', 'ledger_account_aliases', 'ledger_month_sources',
      'ledger_mail_history', 'ledger_mail_scans', 'ledger_mail_read_activation',
      'ledger_asset_snapshots', 'ledger_asset_issues',
      'ledger_managed_assets', 'ledger_asset_records', 'ledger_asset_rules',
      'ledger_snapshot_links', 'ledger_snapshot_absences', 'ledger_decisions',
      'ledger_notification_credentials', 'ledger_notifications', 'ledger_notification_decisions', 'ledger_budget_events', 'ledger_recurring_events', 'ledger_recurring_decisions', 'ledger_goal_events', 'ledger_goal_inputs', 'ledger_refreshes',
      'ddays', 'mail_reply_attempts', 'mail_client_cache', 'mail_client_messages',
      'mail_client_action_receipts', 'mail_client_read_overrides',
      'mail_client_compose_receipts', 'mail_client_contacts', 'mail_workspace_sources', 'mail_workspace_analysis_jobs', 'mail_workspace_calendar_events',
      'memory_evidence_refs', 'memory_general_fact_candidates', 'memory_general_fact_states',
      'memory_general_fact_transitions', 'memory_general_fact_transition_evidence', 'memory_general_fact_reviews'
    ) AND name NOT LIKE 'lecture_%' AND name NOT LIKE 'reels_%' AND name NOT LIKE 'cards_%' ORDER BY name`).all(),
    tablesBefore,
  );
  assert.deepEqual(
    db.prepare('PRAGMA table_info(voice_shortcut_receipts)').all()
      .filter(column => column.name === 'can_continue')
      .map(column => ({ name: column.name, notnull: column.notnull, default: column.dflt_value })),
    [{ name: 'can_continue', notnull: 1, default: '0' }],
  );
  db.close();
});

test('schema v23 keeps historical active-note telemetry unknown instead of backfilling empty', () => {
  const db = createLegacyDatabase();
  db.prepare(`
    INSERT INTO assistant_retrieval_shadow_runs (
      mode, notes_json, chunks_json
    ) VALUES ('chat:gpt-single-v1:a2', '[]', '[]')
  `).run();

  runDatabaseMigrations(db);

  assert.equal(
    db.prepare(`
      SELECT active_notes_json AS activeNotesJson
      FROM assistant_retrieval_shadow_runs
    `).get().activeNotesJson,
    null,
  );
  db.close();
});

test('schema v26 leaves historical rows without a resolution outcome', () => {
  const db = createLegacyDatabase();
  migrateThrough(db, 25);
  db.prepare(`
    INSERT INTO assistant_retrieval_shadow_runs (
      mode, query_sha256, notes_json, chunks_json
    ) VALUES ('chat:gpt-single-v1:a2', ?, '[]', '[]')
  `).run(sha256('과거 질문'));

  runDatabaseMigrations(db);

  // NULL은 해석 단계가 없었다는 뜻이다. `pass`로 소급 해석하지 않는다.
  assert.deepEqual(
    db.prepare(`
      SELECT query_sha256 AS querySha256, resolution_outcome AS resolutionOutcome,
             retrieval_query_sha256 AS retrievalQuerySha256
      FROM assistant_retrieval_shadow_runs
    `).get(),
    {
      querySha256: sha256('과거 질문'),
      resolutionOutcome: null,
      retrievalQuerySha256: null,
    },
  );
  db.close();
});

test('schema v10 enforces one receipt per realtime turn and one per final response', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);

  const insert = db.prepare(`
    INSERT INTO realtime_turn_receipts (session_id, input_item_id, final_response_id)
    VALUES (?, ?, ?)
  `);
  insert.run('voice-1', 'item_1', 'resp_1');
  insert.run('voice-1', 'item_2', null);
  // 같은 session의 다른 턴은 허용하되 같은 턴의 중복 receipt는 막는다.
  assert.throws(() => insert.run('voice-1', 'item_1', null), /UNIQUE/);
  // 값이 있을 때만 response ID가 유일해야 하므로 NULL은 여러 개 들어간다.
  insert.run('voice-2', 'item_1', null);
  assert.throws(() => insert.run('voice-2', 'item_9', 'resp_1'), /UNIQUE/);

  const setStatus = db.prepare(
    'UPDATE realtime_turn_receipts SET status = ? WHERE session_id = ? AND input_item_id = ?',
  );
  assert.throws(() => setStatus.run('bogus', 'voice-1', 'item_1'), /CHECK/);
  setStatus.run('finalized', 'voice-1', 'item_1');

  const receipt = db.prepare(
    'SELECT status FROM realtime_turn_receipts WHERE session_id = ? AND input_item_id = ?',
  ).get('voice-1', 'item_2');
  assert.equal(receipt.status, 'correction_pending');
  db.close();
});

test('schema v11 scopes shortcut credentials and request receipts', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);
  const subscriptionId = db.prepare(`
    INSERT INTO assistant_push_subscriptions (endpoint, p256dh, auth, status)
    VALUES ('https://web.push.apple.com/device', 'p256dh', 'auth', 'active')
  `).run().lastInsertRowid;
  const credentialId = db.prepare(`
    INSERT INTO assistant_shortcut_credentials (
      subscription_id, token_sha256, token_prefix, status
    ) VALUES (?, ?, 'prefix12', 'active')
  `).run(subscriptionId, 'a'.repeat(64)).lastInsertRowid;
  db.prepare(`
    INSERT INTO voice_shortcut_receipts (
      credential_id, request_id, request_sha256, conversation_id
    ) VALUES (?, '00000000-0000-4000-8000-000000000001', ?, ?)
  `).run(credentialId, 'b'.repeat(64), 'c'.repeat(22));

  assert.throws(() => db.prepare(`
    INSERT INTO assistant_shortcut_credentials (
      subscription_id, token_sha256, token_prefix, status
    ) VALUES (?, ?, 'other123', 'active')
  `).run(subscriptionId, 'c'.repeat(64)), /UNIQUE/);
  assert.throws(() => db.prepare(`
    UPDATE voice_shortcut_receipts SET status = 'completed'
  `).run(), /CHECK/);
  assert.throws(() => db.prepare(`
    INSERT INTO voice_shortcut_receipts (
      credential_id, request_id, request_sha256, conversation_id
    ) VALUES (?, '00000000-0000-4000-8000-000000000001', ?, ?)
  `).run(credentialId, 'b'.repeat(64), 'd'.repeat(22)), /UNIQUE/);
  db.close();
});

test('schema v12 stores temporary attachment blobs separately from user uploads', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);
  const blobId = db.prepare(`
    INSERT INTO attachment_blobs (
      sha256, stored_name, stored_path, mime_type, size_bytes
    ) VALUES (?, 'att_test.txt', '/data/attachments/tmp/att_test.txt', 'text/plain', 4)
  `).run('a'.repeat(64)).lastInsertRowid;
  db.prepare(`
    INSERT INTO attachments (id, blob_id, original_name, kind)
    VALUES ('att_0123456789abcdef0123456789abcdef', ?, 'note.txt', 'text')
  `).run(blobId);

  assert.deepEqual(db.prepare(`
    SELECT a.lifecycle_status AS lifecycleStatus, a.scope,
           b.storage_scope AS storageScope, b.status
    FROM attachments a
    JOIN attachment_blobs b ON b.id = a.blob_id
  `).get(), {
    lifecycleStatus: 'uploaded_unattached',
    scope: 'temporary',
    storageScope: 'temporary',
    status: 'ready',
  });
  assert.throws(() => db.prepare(`
    UPDATE attachments SET lifecycle_status = 'unknown'
  `).run(), /CHECK/);
  assert.throws(() => db.prepare(`
    INSERT INTO attachment_blobs (
      sha256, stored_name, stored_path, mime_type, size_bytes
    ) VALUES (?, 'att_empty.txt', '/data/attachments/tmp/att_empty.txt', 'text/plain', 0)
  `).run('b'.repeat(64)), /CHECK/);
  db.close();
});

test('schema v13 links attachments to one replay-snapshotted user message', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);
  const messageId = db.prepare(`
    INSERT INTO messages (session_id, role, content, created_at)
    VALUES ('attachment-session', 'user', '첨부 질문', 1)
  `).run().lastInsertRowid;
  const blobId = db.prepare(`
    INSERT INTO attachment_blobs (
      sha256, stored_name, stored_path, mime_type, size_bytes
    ) VALUES (?, 'att_link.txt', '/data/attachments/tmp/att_link.txt', 'text/plain', 4)
  `).run('c'.repeat(64)).lastInsertRowid;
  db.prepare(`
    INSERT INTO attachments (id, blob_id, original_name, kind)
    VALUES ('att_abcdef0123456789abcdef0123456789', ?, 'link.txt', 'text')
  `).run(blobId);
  db.prepare(`
    INSERT INTO message_attachments (
      message_id, attachment_id, position, origin_user_turn_index, replay_window_turns
    ) VALUES (?, 'att_abcdef0123456789abcdef0123456789', 0, 1, 10)
  `).run(messageId);

  assert.deepEqual(db.prepare(`
    SELECT origin_user_turn_index AS originTurn, replay_window_turns AS replayTurns
    FROM message_attachments
  `).get(), { originTurn: 1, replayTurns: 10 });
  assert.throws(() => db.prepare(`
    UPDATE message_attachments SET replay_window_turns = 0
  `).run(), /CHECK/);
  db.close();
});

test('schema v14 stores one bounded parsed document and ordered chunks per attachment', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);
  const blobId = db.prepare(`
    INSERT INTO attachment_blobs (
      sha256, stored_name, stored_path, mime_type, size_bytes
    ) VALUES (?, 'att_doc.md', '/data/attachments/tmp/att_doc.md', 'text/markdown', 12)
  `).run('d'.repeat(64)).lastInsertRowid;
  const attachmentId = 'att_1234567890abcdef1234567890abcdef';
  db.prepare(`
    INSERT INTO attachments (id, blob_id, original_name, kind)
    VALUES (?, ?, '문서.md', 'markdown')
  `).run(attachmentId, blobId);
  db.prepare(`
    INSERT INTO attachment_documents (
      attachment_id, content_sha256, parser_version, parse_status,
      line_count, char_count, chunk_count, parsed_at
    ) VALUES (?, ?, 'attachment-document-v1:test', 'ready', 2, 12, 1, 1)
  `).run(attachmentId, 'd'.repeat(64));
  db.prepare(`
    INSERT INTO attachment_chunks (
      chunk_id, attachment_id, chunk_index, heading,
      line_start, line_end, content, content_sha256
    ) VALUES ('atch_1234567890abcdef1234567890abcdef', ?, 0, '제목', 2, 2, '본문', ?)
  `).run(attachmentId, 'e'.repeat(64));

  assert.deepEqual(db.prepare(`
    SELECT parse_status AS status, line_count AS lineCount,
           char_count AS charCount, chunk_count AS chunkCount
    FROM attachment_documents
  `).get(), { status: 'ready', lineCount: 2, charCount: 12, chunkCount: 1 });
  assert.throws(() => db.prepare(`
    UPDATE attachment_documents SET parse_status = 'ready', chunk_count = 0
  `).run(), /CHECK/);
  assert.throws(() => db.prepare(`
    UPDATE attachment_chunks SET chunk_index = -1
  `).run(), /CHECK/);
  db.close();
});

test('schema v15 links one promoted attachment to one Attachment note', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);
  const blobId = db.prepare(`
    INSERT INTO attachment_blobs (
      sha256, stored_name, stored_path, mime_type, size_bytes, storage_scope
    ) VALUES (?, 'library.txt', '/vault/_attachments/library.txt', 'text/plain', 4, 'library')
  `).run('f'.repeat(64)).lastInsertRowid;
  const attachmentId = 'att_abcdefabcdefabcdefabcdefabcdefab';
  db.prepare(`
    INSERT INTO attachments (
      id, blob_id, original_name, kind, session_id, scope, lifecycle_status
    ) VALUES (?, ?, '자료.txt', 'text', 'shared-main', 'library', 'library')
  `).run(attachmentId, blobId);
  db.prepare(`
    INSERT INTO notes (id, filename, title, note_type, archived)
    VALUES (1, 'attachment.md', '자료', 'attachment', 0)
  `).run();
  db.prepare(`
    INSERT INTO attachment_library_items (attachment_id, note_filename)
    VALUES (?, 'attachment.md')
  `).run(attachmentId);

  assert.deepEqual(db.prepare(`
    SELECT attachment_id AS attachmentId, note_filename AS noteFilename
    FROM attachment_library_items
  `).get(), { attachmentId, noteFilename: 'attachment.md' });
  assert.throws(() => db.prepare(`
    INSERT INTO attachment_library_items (attachment_id, note_filename)
    VALUES ('att_11111111111111111111111111111111', 'attachment.md')
  `).run(), /FOREIGN KEY|UNIQUE/);
  db.close();
});

test('schema v17 holds a recurrence master and links occurrences to plain task rows', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);
  const insertSeries = db.prepare(`
    INSERT INTO assistant_task_series (
      client_request_id, create_payload_sha256, title,
      freq, by_weekday, by_monthday, start_date, time_kind, time_of_day
    ) VALUES (?, ?, ?, ?, ?, ?, '2026-08-10', ?, ?)
  `);
  const seriesId = insertSeries.run(
    'series-req-1', 'a'.repeat(64), '운동', 'weekly', '1,3,5', null, 'datetime', '19:30:00'
  ).lastInsertRowid;

  // 규칙마다 쓰는 필드가 다르다. 섞어 쓰면 적재가 거부된다.
  assert.throws(() => insertSeries.run(
    'series-req-2', 'b'.repeat(64), '잘못', 'weekly', null, 15, 'date', null
  ), /CHECK/);
  assert.throws(() => insertSeries.run(
    'series-req-3', 'c'.repeat(64), '잘못', 'monthly', '1,3', 15, 'date', null
  ), /CHECK/);
  assert.throws(() => insertSeries.run(
    'series-req-4', 'd'.repeat(64), '잘못', 'daily', null, null, 'datetime', null
  ), /CHECK/);
  assert.throws(() => insertSeries.run(
    'series-req-5', '0'.repeat(64), '잘못', 'monthly', null, null, 'date', null
  ), /CHECK/);

  const insertTask = db.prepare(`
    INSERT INTO assistant_tasks (
      client_request_id, create_payload_sha256, title,
      due_kind, due_at, series_id, occurrence_date
    ) VALUES (?, ?, '운동', 'datetime', 1786000000, ?, ?)
  `);
  insertTask.run(`series:${seriesId}:2026-08-10`, 'e'.repeat(64), seriesId, '2026-08-10');

  // 회차는 (series_id, occurrence_date)가 UNIQUE라 materializer가 몇 번 돌아도 늘지 않는다.
  assert.throws(() => insertTask.run(
    `series:${seriesId}:2026-08-10-dup`, 'f'.repeat(64), seriesId, '2026-08-10'
  ), /UNIQUE/);

  assert.deepEqual(db.prepare(`
    SELECT series_id AS seriesId, occurrence_date AS occurrenceDate, overridden
    FROM assistant_tasks WHERE series_id IS NOT NULL
  `).all(), [{ seriesId: Number(seriesId), occurrenceDate: '2026-08-10', overridden: 0 }]);

  // 단발 일정은 세 열이 비어 있고 부분 UNIQUE 인덱스가 걸리지 않는다.
  const insertSingle = db.prepare(`
    INSERT INTO assistant_tasks (client_request_id, create_payload_sha256, title)
    VALUES (?, ?, '단발')
  `);
  insertSingle.run('single-1', '1'.repeat(64));
  insertSingle.run('single-2', '2'.repeat(64));
  assert.deepEqual(db.prepare(`
    SELECT COUNT(*) AS count FROM assistant_tasks
    WHERE series_id IS NULL AND occurrence_date IS NULL AND overridden = 0
  `).get(), { count: 2 });

  db.close();
});

test('topic chunk store hashes new content, excludes source_missing, and restores ready on upsert', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);
  const store = createTopicChunkStore(db);
  db.prepare(`
    INSERT INTO notes (id, filename, title, note_type, archived)
    VALUES (1, 'topic.md', 'Topic', 'topic', 0)
  `).run();

  store.upsert({
    chunkId: 'qa-current',
    noteFilename: 'topic.md',
    noteTitle: 'Topic',
    chunkType: 'topic_qa',
    content: 'Q: 첫 질문\nA: 첫 답변',
    sourceSession: 'session-1',
    sourceUserMessage: 1,
    sourceAssistantMessage: 2,
  });
  let chunk = db.prepare(`
    SELECT content_sha256 AS contentSha256, index_status AS indexStatus
    FROM note_chunks
    WHERE chunk_id = 'qa-current'
  `).get();
  assert.equal(chunk.contentSha256, sha256('Q: 첫 질문\nA: 첫 답변'));
  assert.equal(chunk.indexStatus, 'ready');
  assert.deepEqual(store.listReadyByNote('topic.md').map(item => item.chunkId), ['qa-current']);
  db.prepare("UPDATE notes SET title = 'Current Topic' WHERE filename = 'topic.md'").run();
  assert.deepEqual(
    store.listReadyByNote('topic.md').map(item => ({ chunkId: item.chunkId, noteTitle: item.noteTitle })),
    [{ chunkId: 'qa-current', noteTitle: 'Current Topic' }],
  );
  assert.deepEqual(
    store.listAllReady().map(item => ({ chunkId: item.chunkId, noteTitle: item.noteTitle })),
    [{ chunkId: 'qa-current', noteTitle: 'Current Topic' }],
  );

  db.prepare("UPDATE notes SET codex_status = 'running' WHERE filename = 'topic.md'").run();
  assert.deepEqual(store.listReadyByNote('topic.md'), []);
  assert.deepEqual(store.listAllReady(), []);
  db.prepare("UPDATE notes SET codex_status = 'recovery_required' WHERE filename = 'topic.md'").run();
  assert.equal(store.updateEmbedding('qa-current', '[9,9]').changes, 0);
  assert.equal(
    db.prepare("SELECT embedding FROM note_chunks WHERE chunk_id = 'qa-current'").get().embedding,
    null,
  );
  assert.deepEqual(store.listReadyByNote('topic.md'), []);
  assert.deepEqual(store.listAllReady(), []);
  db.prepare("UPDATE notes SET codex_status = 'pending' WHERE filename = 'topic.md'").run();

  db.prepare("UPDATE notes SET archived = 1 WHERE filename = 'topic.md'").run();
  assert.deepEqual(store.listReadyByNote('topic.md'), []);
  assert.deepEqual(store.listAllReady(), []);
  db.prepare("UPDATE notes SET archived = 0 WHERE filename = 'topic.md'").run();

  db.prepare("UPDATE notes SET ai_readable = 0 WHERE filename = 'topic.md'").run();
  assert.equal(store.updateEmbedding('qa-current', '[9,9]').changes, 0);
  assert.deepEqual(store.listReadyByNote('topic.md'), []);
  assert.deepEqual(store.listAllReady(), []);
  db.prepare("UPDATE notes SET ai_readable = 1 WHERE filename = 'topic.md'").run();

  store.updateEmbedding('qa-current', '[1,0]');
  db.prepare(`
    UPDATE note_chunks
    SET index_status = 'source_missing'
    WHERE chunk_id = 'qa-current'
  `).run();
  assert.deepEqual(store.listReadyByNote('topic.md'), []);
  assert.deepEqual(store.listAllReady(), []);

  store.upsert({
    chunkId: 'qa-current',
    noteFilename: 'topic.md',
    noteTitle: 'Topic',
    chunkType: 'topic_qa',
    content: 'Q: 첫 질문\nA: 첫 답변',
  });
  assert.deepEqual(
    db.prepare(`
      SELECT index_status AS indexStatus, embedding
      FROM note_chunks
      WHERE chunk_id = 'qa-current'
    `).get(),
    { indexStatus: 'ready', embedding: '[1,0]' },
  );
  db.prepare(`
    UPDATE note_chunks
    SET index_status = 'source_missing'
    WHERE chunk_id = 'qa-current'
  `).run();

  store.upsert({
    chunkId: 'qa-current',
    noteFilename: 'topic.md',
    noteTitle: 'Topic Updated',
    chunkType: 'topic_qa',
    content: 'Q: 새 질문\nA: 새 답변',
  });
  chunk = db.prepare(`
    SELECT note_title AS noteTitle, content_sha256 AS contentSha256,
           index_status AS indexStatus, embedding
    FROM note_chunks
    WHERE chunk_id = 'qa-current'
  `).get();
  assert.deepEqual(chunk, {
    noteTitle: 'Topic Updated',
    contentSha256: sha256('Q: 새 질문\nA: 새 답변'),
    indexStatus: 'ready',
    embedding: null,
  });
  db.close();
});

test('schema v19 makes identity the only dedup key and keeps locators separate', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);

  const accountId = db.prepare(`
    INSERT INTO mail_accounts (provider, address) VALUES ('naver', 'me@naver.com')
  `).run().lastInsertRowid;

  // 켜짐/꺼짐의 정본은 status 하나다. enabled 열이 따로 생기면 안 된다.
  const accountColumns = db.prepare('PRAGMA table_info(mail_accounts)').all().map(c => c.name);
  assert.equal(accountColumns.includes('enabled'), false);

  const insertMessage = db.prepare(`
    INSERT INTO mail_messages (
      account_id, identity_kind, identity_key,
      imap_uid_validity, imap_uid, received_at
    ) VALUES (?, ?, ?, ?, ?, 1786949400)
  `);
  insertMessage.run(accountId, 'rfc_message_id', '<a@example.com>', '0', 101);

  // 같은 메일을 다시 만나면 UID가 달라도 identity로 막힌다. 네이버는 UIDVALIDITY가
  // 늘 '0'이라 재번호를 감지할 수 없으므로 이 제약이 유일한 방어선이다.
  assert.throws(
    () => insertMessage.run(accountId, 'rfc_message_id', '<a@example.com>', '0', 55001),
    /UNIQUE/,
  );

  // 반대로 UID가 같아도 identity가 다르면 별개 메일이다. UID는 dedup 키가 아니다.
  insertMessage.run(accountId, 'fingerprint', 'f'.repeat(64), '0', 101);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_messages').get().n, 2);

  const messageColumns = db.prepare('PRAGMA table_info(mail_messages)').all().map(c => c.name);

  // 기한은 종류마다 채우는 열이 다르다. 날짜만 있는데 시각을 만들어내면 거부된다.
  // provider 열이 없다. 계정이 이미 정하고 있어서 여기에 또 두면 네이버 계정에
  // gmail 메시지가 들어간 행을 DB가 막을 수 없다.
  assert.equal(messageColumns.includes('provider'), false);

  const insertDeadline = db.prepare(`
    INSERT INTO mail_messages (
      account_id, identity_kind, identity_key, received_at,
      deadline_kind, deadline_date, deadline_at
    ) VALUES (?, 'gmail_message', ?, 1786949400, ?, ?, ?)
  `);
  insertDeadline.run(accountId, 'g1', 'date', '2026-08-19', null);
  assert.throws(() => insertDeadline.run(accountId, 'g2', 'date', '2026-08-19', 1786949400), /CHECK/);
  assert.throws(() => insertDeadline.run(accountId, 'g3', 'none', '2026-08-19', null), /CHECK/);
  assert.throws(() => insertDeadline.run(accountId, 'g4', 'datetime', '2026-08-19', 1786949400), /CHECK/);

  // analyzing인데 lease가 없으면 회수할 수 없는 좌초 행이 된다. 그 조합을 막는다.
  const messageId = db.prepare('SELECT id FROM mail_messages LIMIT 1').get().id;
  assert.throws(
    () => db.prepare('UPDATE mail_messages SET analysis_state = ? WHERE id = ?').run('analyzing', messageId),
    /CHECK/,
  );
  db.prepare(`
    UPDATE mail_messages SET analysis_state = 'analyzing', analysis_lease_until = 1786949460 WHERE id = ?
  `).run(messageId);

  // 메시지 행에는 전달 상태 열이 없다. 기기별 상태는 mail_push_deliveries가 든다.
  assert.equal(messageColumns.includes('push_status'), false);
  assert.equal(messageColumns.includes('next_push_attempt_at'), false);

  // snooze 재알림은 notify_seq로 갈린다. 같은 회차만 중복이 막힌다.
  const subscriptionId = db.prepare(`
    INSERT INTO assistant_push_subscriptions (endpoint, p256dh, auth)
    VALUES ('https://web.push.apple.com/x', 'p', 'a')
  `).run().lastInsertRowid;
  // expires_at은 created_at(= 삽입 시각) 이후여야 한다는 CHECK가 있으므로 현재 시각에서
  // 잡는다. 고정 epoch을 쓰면 그 시각을 지나는 순간 이 테스트가 영구히 깨진다.
  const expiresAt = Math.floor(Date.now() / 1000) + 86_400;
  // 대상 이름은 v20이 message로 바꿨다. 여기서 보는 것은 회차별 유일성이다.
  const insertDelivery = db.prepare(`
    INSERT INTO mail_push_deliveries (
      target_kind, target_id, notify_seq, subscription_id, next_attempt_at, expires_at
    ) VALUES ('message', 1, ?, ?, 1786949400, ?)
  `);
  insertDelivery.run(1, subscriptionId, expiresAt);
  assert.throws(() => insertDelivery.run(1, subscriptionId, expiresAt), /UNIQUE/);
  insertDelivery.run(2, subscriptionId, expiresAt);

  // 그 CHECK 자체도 잠근다. 이미 지난 만료 시각은 처음부터 들어가지 못한다.
  assert.throws(
    () => insertDelivery.run(3, subscriptionId, Math.floor(Date.now() / 1000) - 60),
    /CHECK/,
  );

  db.close();
});

test('schema v20 moves individual push targets from attention to the mail itself', () => {
  const db = createLegacyDatabase();
  runDatabaseMigrations(db);

  // 대상은 이제 메일이다. attention은 값으로 남아 있지 않다.
  assert.throws(
    () => db.prepare(`
      INSERT INTO mail_push_deliveries (target_kind, target_id, subscription_id, next_attempt_at, expires_at)
      VALUES ('attention', 1, 1, 0, 0)
    `).run(),
    /CHECK|FOREIGN KEY/,
  );

  const accountId = db.prepare(`
    INSERT INTO mail_accounts (provider, address) VALUES ('naver', 'me@naver.com')
  `).run().lastInsertRowid;
  const messageId = db.prepare(`
    INSERT INTO mail_messages (account_id, identity_kind, identity_key, received_at)
    VALUES (?, 'rfc_message_id', '<a@example.com>', 1786949400)
  `).run(accountId).lastInsertRowid;
  const subscriptionId = db.prepare(`
    INSERT INTO assistant_push_subscriptions (endpoint, p256dh, auth)
    VALUES ('https://web.push.apple.com/x', 'p', 'a')
  `).run().lastInsertRowid;
  const expiresAt = Math.floor(Date.now() / 1000) + 86_400;

  // Attention이 없어도 메일 자체를 대상으로 알릴 수 있다. 이것이 v20의 목적이다 —
  // notification_mode와 Attention은 서로 다른 축이고 한쪽이 다른 쪽을 강제하지 않는다.
  db.prepare(`
    INSERT INTO mail_push_deliveries (target_kind, target_id, notify_seq, subscription_id, next_attempt_at, expires_at)
    VALUES ('message', ?, 1, ?, 0, ?)
  `).run(messageId, subscriptionId, expiresAt);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_attention').get().n, 0);

  // 회차별 유일성은 그대로다. snooze 재알림이 이 값으로 갈린다.
  assert.throws(() => db.prepare(`
    INSERT INTO mail_push_deliveries (target_kind, target_id, notify_seq, subscription_id, next_attempt_at, expires_at)
    VALUES ('message', ?, 1, ?, 0, ?)
  `).run(messageId, subscriptionId, expiresAt), /UNIQUE/);
  db.prepare(`
    INSERT INTO mail_push_deliveries (target_kind, target_id, notify_seq, subscription_id, next_attempt_at, expires_at)
    VALUES ('message', ?, 2, ?, 0, ?)
  `).run(messageId, subscriptionId, expiresAt);
  db.close();
});

test('the v20 rebuild keeps what it can read and drops only what it cannot', () => {
  // v19까지 올린 뒤 옛 모양의 delivery를 넣고 v20을 적용한다. 세 갈래를 값으로 잠근다 —
  // 해석 가능한 attention은 전부 보존, orphan attention은 폐기, batch는 그대로.
  const db = createLegacyDatabase();
  const upto19 = migrations.filter(m => m.version <= 19);
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL DEFAULT (strftime('%s','now')))");
  for (const migration of upto19) {
    db.transaction(() => {
      migration.up(db);
      db.prepare('INSERT INTO schema_version (version, name) VALUES (?, ?)').run(migration.version, migration.name);
    })();
  }

  const accountId = db.prepare("INSERT INTO mail_accounts (provider, address) VALUES ('naver', 'me@naver.com')").run().lastInsertRowid;
  const messageId = db.prepare(`
    INSERT INTO mail_messages (account_id, identity_kind, identity_key, received_at)
    VALUES (?, 'rfc_message_id', '<a@example.com>', 1786949400)
  `).run(accountId).lastInsertRowid;
  const attentionId = db.prepare('INSERT INTO mail_attention (mail_message_id) VALUES (?)').run(messageId).lastInsertRowid;
  const batchId = db.prepare('INSERT INTO mail_notification_batches (opened_at, due_at) VALUES (1, 2)').run().lastInsertRowid;
  const subscriptionId = db.prepare(`
    INSERT INTO assistant_push_subscriptions (endpoint, p256dh, auth) VALUES ('https://web.push.apple.com/x', 'p', 'a')
  `).run().lastInsertRowid;
  const expiresAt = Math.floor(Date.now() / 1000) + 86_400;
  const insert = db.prepare(`
    INSERT INTO mail_push_deliveries (target_kind, target_id, notify_seq, subscription_id, status, next_attempt_at, expires_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `);
  insert.run('attention', attentionId, 1, subscriptionId, 'accepted', expiresAt);
  // 참조할 Attention이 없는 delivery. 이것만 버린다.
  insert.run('attention', 9999, 1, subscriptionId, 'accepted', expiresAt);
  insert.run('batch', batchId, 1, subscriptionId, 'pending', expiresAt);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_push_deliveries').get().n, 3);

  runDatabaseMigrations(db);

  const rows = db.prepare('SELECT target_kind AS kind, target_id AS id, status FROM mail_push_deliveries ORDER BY target_kind, target_id').all();
  assert.deepEqual(rows, [
    { kind: 'batch', id: batchId, status: 'pending' },
    // attention → message로 변환됐다. 버린 것은 mail_attention이 아니라 해석할 수
    // 없는 전달 기록 하나뿐이다.
    { kind: 'message', id: messageId, status: 'accepted' },
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_attention').get().n, 1);
  assert.equal(db.prepare('SELECT MAX(version) AS v FROM schema_version').get().v, LATEST_SCHEMA_VERSION);
  db.close();
});

test('schema v21 widens the provider check without cutting the children loose', () => {
  // `mail_accounts`는 메시지·커서·선호가 참조하는 **부모 표**다. v20에서 재작성한
  // delivery는 자식이 없는 잎이었지만 이것은 다르다. 재작성이 자식을 끊으면 메일
  // 전체가 고아가 되므로, 데이터가 그대로 붙어 있는지를 값으로 잠근다.
  const db = createLegacyDatabase();
  const upto20 = migrations.filter(m => m.version <= 20);
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL DEFAULT (strftime('%s','now')))");
  for (const migration of upto20) {
    db.transaction(() => {
      migration.up(db);
      db.prepare('INSERT INTO schema_version (version, name) VALUES (?, ?)').run(migration.version, migration.name);
    })();
  }

  const accountId = db.prepare(`
    INSERT INTO mail_accounts (provider, address, status, next_sync_at, last_sync_at, last_error_code)
    VALUES ('naver', 'me@naver.com', 'auth_required', 111, 222, 'MAIL_AUTH_FAILED')
  `).run().lastInsertRowid;
  const messageId = db.prepare(`
    INSERT INTO mail_messages (account_id, identity_kind, identity_key, received_at, subject)
    VALUES (?, 'rfc_message_id', '<keep@example.com>', 1786949400, '남아 있어야 하는 메일')
  `).run(accountId).lastInsertRowid;
  db.prepare('INSERT INTO mail_sync_state (account_id, imap_last_uid) VALUES (?, 16613)').run(accountId);
  db.prepare(`
    INSERT INTO mail_preferences (account_id, preference_type, target, action)
    VALUES (?, 'sender', 'news@example.com', 'suppress_notification')
  `).run(accountId);

  runDatabaseMigrations(db);

  assert.equal(db.prepare('SELECT MAX(version) AS v FROM schema_version').get().v, LATEST_SCHEMA_VERSION);
  // 부모 행이 값 그대로 살아 있다.
  assert.deepEqual(db.prepare(`
    SELECT id, provider, address, status, next_sync_at AS nextSyncAt,
           last_sync_at AS lastSyncAt, last_error_code AS lastErrorCode
    FROM mail_accounts
  `).all(), [{
    id: accountId, provider: 'naver', address: 'me@naver.com', status: 'auth_required',
    nextSyncAt: 111, lastSyncAt: 222, lastErrorCode: 'MAIL_AUTH_FAILED',
  }]);
  // 자식이 여전히 그 부모를 가리킨다.
  assert.equal(db.prepare('SELECT account_id AS id FROM mail_messages WHERE id = ?').get(messageId).id, accountId);
  assert.equal(db.prepare('SELECT imap_last_uid AS uid FROM mail_sync_state WHERE account_id = ?').get(accountId).uid, 16613);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_preferences WHERE account_id = ?').get(accountId).n, 1);
  assert.equal(db.pragma('foreign_key_check').length, 0);

  // 세 번째 provider가 들어간다. 그것이 이 마이그레이션의 목적이다.
  db.prepare("INSERT INTO mail_accounts (provider, address) VALUES ('works', 'me@korea.ac.kr')").run();
  // 모르는 값은 여전히 막힌다. CHECK를 없앤 것이 아니라 넓힌 것이다.
  assert.throws(
    () => db.prepare("INSERT INTO mail_accounts (provider, address) VALUES ('outlook', 'me@outlook.com')").run(),
    /CHECK/,
  );
  // provider당 하나라는 규칙도 그대로다.
  assert.throws(
    () => db.prepare("INSERT INTO mail_accounts (provider, address) VALUES ('works', 'other@korea.ac.kr')").run(),
    /UNIQUE/,
  );
  db.close();
});

test('schema v29 adds the narrow EvidenceRef address registry from v28', () => {
  const db = createLegacyDatabase();
  migrateThrough(db, 28);
  assert.deepEqual(runDatabaseMigrations(db).applied.slice(0, 1),
    [{ version: 29, name: 'memory_evidence_refs' }]);
  assert.deepEqual(runDatabaseMigrations(db).applied, []);
  const insert = db.prepare(`
    INSERT INTO memory_evidence_refs
      (evidence_id, source_domain, source_key, locator, source_version, content_sha256)
    VALUES (?, 'conversation_message', '1', '', '', ?)
  `);
  insert.run('ev1_a', 'a'.repeat(64));
  assert.throws(() => insert.run('ev1_b', 'a'.repeat(64)), /UNIQUE/);
  assert.throws(() => insert.run('ev1_c', 'short'), /CHECK/);
  assert.throws(() => insert.run('ev1_c', 'G'.repeat(64)), /CHECK/);
  assert.throws(() => db.prepare(`
    INSERT INTO memory_evidence_refs
      (evidence_id, source_domain, source_key, locator, source_version, content_sha256)
    VALUES ('ev1_d', 'conversation_message', '1', NULL, '', ?)
  `).run('a'.repeat(64)), /NOT NULL/);
  db.close();
});

test('schema v42 adds the reels candidate everyday_door column and keeps existing rows blank', () => {
  const db = createLegacyDatabase();
  migrateThrough(db, 41);
  db.prepare(`
    INSERT INTO reels_candidates (batch_id, position, title, source_url, published_at, collected_at, why, concept, bridge,
      template, hook_paradox, hook_term, hook_subtitle, risk, created_at)
    VALUES ('2026-10-03', 1, 't', 'https://e.com', '2026-10-01', 1, 'w', 'c', 'b', '단계', 'p', 'h', 's', 'r', 1)
  `).run();
  assert.deepEqual(runDatabaseMigrations(db).applied, [
    { version: 42, name: 'reels_candidate_everyday_door' },
    { version: 43, name: 'card_news_pipeline' },
    { version: 44, name: 'mail_reply_attempts' },
    { version: 45, name: 'mail_client_cache' },
    { version: 46, name: 'mail_client_action_receipts' },
    { version: 47, name: 'mail_client_compose_receipts' },
    { version: 48, name: 'mail_workspace_smart' },
    { version: 49, name: 'mail_client_contacts' },
    { version: 50, name: 'ledger_imports' },
    { version: 51, name: 'ledger_month_sources' },
    { version: 52, name: 'ledger_economic_type' },
    { version: 53, name: 'ledger_mail_history' },
    { version: 54, name: 'ledger_asset_snapshots' },
    { version: 55, name: 'ledger_managed_assets' },
    { version: 56, name: 'ledger_account_inclusion' },
    { version: 57, name: 'ledger_snapshot_absences' },
    { version: 58, name: 'ledger_decisions' },
    { version: 59, name: 'ledger_notifications' },
    { version: 60, name: 'ledger_notification_decisions' },
    { version: 61, name: 'ledger_budget_events' },
    { version: 62, name: 'ledger_recurring_events' },
    { version: 63, name: 'ledger_recurring_decisions' },
    { version: 64, name: 'ledger_goals' },
    { version: 65, name: 'ledger_refreshes' },
    { version: 66, name: 'ledger_mail_reads' },
    { version: 67, name: 'ledger_mail_read_activation' },
  ]);
  assert.deepEqual(runDatabaseMigrations(db).applied, []);
  assert.deepEqual(
    db.prepare('SELECT everyday_door AS a FROM reels_candidates').get(),
    { a: '' },
  );
  db.prepare("UPDATE reels_candidates SET everyday_door = '오래 안 쓴 앱이 버벅여요'").run();
  assert.equal(db.prepare('SELECT everyday_door AS q FROM reels_candidates').get().q, '오래 안 쓴 앱이 버벅여요');
  db.close();
});

test('schema v47 preserves existing mail receipts and reserves a draft version once', () => {
  const db = createLegacyDatabase();
  migrateThrough(db, 46);
  db.exec(`
    INSERT INTO mail_reply_attempts (request_id, request_sha256, mail_message_id, account_id, state)
      VALUES ('reply', 'legacy-reply-hash', 1, 1, 'sent');
    INSERT INTO mail_client_action_receipts (request_id, message_id, request_sha256, state, provider_code)
      VALUES ('action', 1, 'legacy-action-hash', 'confirmed', 'MAIL_CLIENT_WRITE_CONFIRMED');
  `);
  assert.deepEqual(runDatabaseMigrations(db).applied, [
    { version: 47, name: 'mail_client_compose_receipts' },
    { version: 48, name: 'mail_workspace_smart' },
    { version: 49, name: 'mail_client_contacts' },
    { version: 50, name: 'ledger_imports' },
    { version: 51, name: 'ledger_month_sources' },
    { version: 52, name: 'ledger_economic_type' },
    { version: 53, name: 'ledger_mail_history' },
    { version: 54, name: 'ledger_asset_snapshots' },
    { version: 55, name: 'ledger_managed_assets' },
    { version: 56, name: 'ledger_account_inclusion' },
    { version: 57, name: 'ledger_snapshot_absences' },
    { version: 58, name: 'ledger_decisions' },
    { version: 59, name: 'ledger_notifications' },
    { version: 60, name: 'ledger_notification_decisions' },
    { version: 61, name: 'ledger_budget_events' },
    { version: 62, name: 'ledger_recurring_events' },
    { version: 63, name: 'ledger_recurring_decisions' },
    { version: 64, name: 'ledger_goals' },
    { version: 65, name: 'ledger_refreshes' },
    { version: 66, name: 'ledger_mail_reads' },
    { version: 67, name: 'ledger_mail_read_activation' },
  ]);
  assert.equal(db.prepare('SELECT state FROM mail_reply_attempts').get().state, 'sent');
  assert.equal(db.prepare('SELECT state FROM mail_client_action_receipts').get().state, 'confirmed');
  const reserve = db.prepare(`
    INSERT INTO mail_client_compose_receipts
      (request_id, account_id, operation, request_sha256, draft_id, draft_version, state)
    VALUES (?, 1, 'send', 'hash', 'draft', 'version', ?)
  `);
  reserve.run('attempt-1', 'unknown');
  assert.throws(() => reserve.run('attempt-2', 'pending'), /UNIQUE/);
  assert.deepEqual(runDatabaseMigrations(db).applied, []);
  db.close();
});

test('schema v48 adds an empty smart queue while preserving old receipts and task data', () => {
  const db = createLegacyDatabase();
  migrateThrough(db, 47);
  db.exec(`
    INSERT INTO mail_client_compose_receipts
      (request_id, account_id, operation, request_sha256, draft_id, draft_version, state)
      VALUES ('prior-compose', 1, 'send', 'hash', 'existing-draft', 'prior-version', 'sent');
  `);
  const priorTasks = db.prepare('SELECT * FROM assistant_tasks').all();
  assert.deepEqual(runDatabaseMigrations(db).applied, [
    { version: 48, name: 'mail_workspace_smart' }, { version: 49, name: 'mail_client_contacts' },
    { version: 50, name: 'ledger_imports' },
    { version: 51, name: 'ledger_month_sources' },
    { version: 52, name: 'ledger_economic_type' },
    { version: 53, name: 'ledger_mail_history' },
    { version: 54, name: 'ledger_asset_snapshots' },
    { version: 55, name: 'ledger_managed_assets' },
    { version: 56, name: 'ledger_account_inclusion' },
    { version: 57, name: 'ledger_snapshot_absences' },
    { version: 58, name: 'ledger_decisions' },
    { version: 59, name: 'ledger_notifications' },
    { version: 60, name: 'ledger_notification_decisions' },
    { version: 61, name: 'ledger_budget_events' },
    { version: 62, name: 'ledger_recurring_events' },
    { version: 63, name: 'ledger_recurring_decisions' },
    { version: 64, name: 'ledger_goals' },
    { version: 65, name: 'ledger_refreshes' },
    { version: 66, name: 'ledger_mail_reads' },
    { version: 67, name: 'ledger_mail_read_activation' },
  ]);
  assert.equal(db.prepare('SELECT state FROM mail_client_compose_receipts WHERE request_id=?').get('prior-compose').state, 'sent');
  assert.deepEqual(db.prepare('SELECT * FROM assistant_tasks').all(), priorTasks);
  for (const table of ['mail_workspace_sources', 'mail_workspace_analysis_jobs', 'mail_workspace_calendar_events']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0);
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(runDatabaseMigrations(db).applied, []);
  db.close();
});
