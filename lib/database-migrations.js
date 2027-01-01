'use strict';

const { sha256 } = require('./content-hash');

const LATEST_SCHEMA_VERSION = 67;

function tableColumns(db, tableName) {
  return new Set(db.prepare(`PRAGMA table_info(${tableName})`).all().map(column => column.name));
}

function addColumnIfMissing(db, tableName, columnName, definition) {
  if (tableColumns(db, tableName).has(columnName)) return false;
  db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  return true;
}

const migrations = [
  {
    version: 1,
    name: 'legacy_optional_columns',
    up(db) {
      addColumnIfMissing(db, 'notes', 'embedding', 'TEXT');
      addColumnIfMissing(db, 'notes', 'paper_id', 'TEXT');
      addColumnIfMissing(db, 'messages', 'embedding', 'TEXT');
      addColumnIfMissing(
        db,
        'auto_save_decisions',
        'organize_queued',
        'INTEGER NOT NULL DEFAULT 0',
      );
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_active_paper_id
        ON notes(paper_id)
        WHERE paper_id IS NOT NULL AND archived = 0;

        CREATE INDEX IF NOT EXISTS idx_auto_save_decisions_queue
        ON auto_save_decisions(organize_queued, decision, action);
      `);
    },
  },
  {
    version: 2,
    name: 'topic_chunk_integrity',
    up(db) {
      addColumnIfMissing(db, 'note_chunks', 'content_sha256', 'TEXT');
      addColumnIfMissing(
        db,
        'note_chunks',
        'index_status',
        "TEXT NOT NULL DEFAULT 'ready' CHECK (index_status IN ('ready', 'source_missing'))",
      );

      const rows = db.prepare(`
        SELECT chunk_id AS chunkId, content
        FROM note_chunks
        WHERE content_sha256 IS NULL OR content_sha256 = ''
      `).all();
      const updateHash = db.prepare(`
        UPDATE note_chunks
        SET content_sha256 = ?
        WHERE chunk_id = ?
      `);
      for (const row of rows) updateHash.run(sha256(row.content), row.chunkId);

      db.exec(`
        UPDATE note_chunks
        SET index_status = 'ready'
        WHERE index_status IS NULL OR index_status = '';

        CREATE INDEX IF NOT EXISTS idx_note_chunks_index_status
        ON note_chunks(index_status, chunk_type, note_filename);
      `);
    },
  },
  {
    version: 3,
    name: 'retrieval_shadow_query_hash',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS assistant_retrieval_shadow_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT,
          mode TEXT NOT NULL,
          notes_json TEXT NOT NULL,
          chunks_json TEXT NOT NULL,
          context_chars INTEGER NOT NULL DEFAULT 0,
          latency_ms INTEGER NOT NULL DEFAULT 0,
          error TEXT,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        )
      `);
      addColumnIfMissing(db, 'assistant_retrieval_shadow_runs', 'query_sha256', 'TEXT');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_retrieval_shadow_query_hash
        ON assistant_retrieval_shadow_runs(query_sha256);
      `);
    },
  },
  {
    version: 4,
    name: 'note_index_integrity',
    up(db) {
      addColumnIfMissing(db, 'notes', 'content_sha256', 'TEXT');
      addColumnIfMissing(db, 'notes', 'indexed_sha256', 'TEXT');
      addColumnIfMissing(
        db,
        'notes',
        'index_status',
        "TEXT NOT NULL DEFAULT 'pending' CHECK (index_status IN ('pending', 'ready', 'error', 'missing'))",
      );
      db.exec(`
        UPDATE notes
        SET index_status = 'pending'
        WHERE index_status IS NULL OR index_status = '';

        CREATE INDEX IF NOT EXISTS idx_notes_index_status
        ON notes(index_status, archived, note_type);
      `);
    },
  },
  {
    version: 5,
    name: 'note_ai_read_access',
    up(db) {
      addColumnIfMissing(
        db,
        'notes',
        'ai_readable',
        'INTEGER NOT NULL DEFAULT 1 CHECK (ai_readable IN (0, 1))',
      );
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_notes_ai_access
        ON notes(ai_readable, archived, codex_status, note_type);
      `);
    },
  },
  {
    version: 6,
    name: 'assistant_task_core',
    up(db) {
      db.exec(`
        CREATE TABLE assistant_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_request_id TEXT NOT NULL UNIQUE,
          create_payload_sha256 TEXT NOT NULL
            CHECK (length(create_payload_sha256) = 64),
          title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
          detail TEXT NOT NULL DEFAULT '' CHECK (length(detail) <= 2000),
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'done', 'cancelled')),
          lifecycle TEXT NOT NULL DEFAULT 'active'
            CHECK (lifecycle IN ('active', 'closed', 'deleted')),
          deleted_from_lifecycle TEXT
            CHECK (deleted_from_lifecycle IN ('active', 'closed')),
          due_kind TEXT NOT NULL DEFAULT 'none'
            CHECK (due_kind IN ('none', 'date', 'datetime')),
          due_date TEXT,
          due_at INTEGER,
          timezone TEXT NOT NULL DEFAULT 'Asia/Seoul'
            CHECK (timezone = 'Asia/Seoul'),
          reminder_version INTEGER NOT NULL DEFAULT 1
            CHECK (reminder_version >= 1),
          version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          completed_at INTEGER,
          cancelled_at INTEGER,
          closed_at INTEGER,
          deleted_at INTEGER,
          CHECK (
            (due_kind = 'none' AND due_date IS NULL AND due_at IS NULL) OR
            (due_kind = 'date' AND due_date GLOB '????-??-??' AND due_at IS NULL) OR
            (due_kind = 'datetime' AND due_date IS NULL AND due_at IS NOT NULL)
          ),
          CHECK (
            (status = 'active' AND completed_at IS NULL AND cancelled_at IS NULL) OR
            (status = 'done' AND completed_at IS NOT NULL AND cancelled_at IS NULL) OR
            (status = 'cancelled' AND completed_at IS NULL AND cancelled_at IS NOT NULL)
          ),
          CHECK (
            (lifecycle = 'active' AND status = 'active' AND closed_at IS NULL
              AND deleted_at IS NULL AND deleted_from_lifecycle IS NULL) OR
            (lifecycle = 'closed' AND status IN ('done', 'cancelled') AND closed_at IS NOT NULL
              AND deleted_at IS NULL AND deleted_from_lifecycle IS NULL) OR
            (lifecycle = 'deleted' AND deleted_at IS NOT NULL
              AND deleted_from_lifecycle IN ('active', 'closed')
              AND ((deleted_from_lifecycle = 'active' AND closed_at IS NULL) OR
                   (deleted_from_lifecycle = 'closed' AND closed_at IS NOT NULL)))
          )
        );

        CREATE TABLE assistant_task_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER NOT NULL,
          event_type TEXT NOT NULL CHECK (event_type IN (
            'created', 'updated', 'completed', 'cancelled', 'reopened', 'deleted', 'restored'
          )),
          from_status TEXT CHECK (from_status IN ('active', 'done', 'cancelled')),
          to_status TEXT NOT NULL CHECK (to_status IN ('active', 'done', 'cancelled')),
          from_lifecycle TEXT CHECK (from_lifecycle IN ('active', 'closed', 'deleted')),
          to_lifecycle TEXT NOT NULL CHECK (to_lifecycle IN ('active', 'closed', 'deleted')),
          task_version INTEGER NOT NULL CHECK (task_version >= 1),
          actor_type TEXT NOT NULL DEFAULT 'user'
            CHECK (actor_type IN ('user', 'system')),
          occurred_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          FOREIGN KEY (task_id) REFERENCES assistant_tasks(id)
        );

        CREATE TABLE assistant_reminders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER NOT NULL,
          remind_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'fired', 'acknowledged', 'cancelled')),
          occurrence_key TEXT NOT NULL UNIQUE,
          snoozed_from_id INTEGER,
          snooze_request_key TEXT UNIQUE,
          fired_at INTEGER,
          acknowledged_at INTEGER,
          acknowledgement_action TEXT
            CHECK (acknowledgement_action IN ('seen', 'snoozed', 'completed')),
          cancellation_reason TEXT CHECK (cancellation_reason IN (
            'task_completed', 'task_cancelled', 'task_deleted', 'replaced', 'removed'
          )),
          cancelled_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          FOREIGN KEY (task_id) REFERENCES assistant_tasks(id),
          FOREIGN KEY (snoozed_from_id) REFERENCES assistant_reminders(id),
          CHECK (
            (snoozed_from_id IS NULL AND snooze_request_key IS NULL) OR
            (snoozed_from_id IS NOT NULL AND snooze_request_key IS NOT NULL)
          ),
          CHECK (
            (status = 'pending' AND fired_at IS NULL AND acknowledged_at IS NULL
              AND acknowledgement_action IS NULL AND cancellation_reason IS NULL
              AND cancelled_at IS NULL) OR
            (status = 'fired' AND fired_at IS NOT NULL AND acknowledged_at IS NULL
              AND acknowledgement_action IS NULL AND cancellation_reason IS NULL
              AND cancelled_at IS NULL) OR
            (status = 'acknowledged' AND fired_at IS NOT NULL AND acknowledged_at IS NOT NULL
              AND acknowledgement_action IS NOT NULL AND cancellation_reason IS NULL
              AND cancelled_at IS NULL) OR
            (status = 'cancelled' AND acknowledged_at IS NULL
              AND acknowledgement_action IS NULL AND cancellation_reason IS NOT NULL
              AND cancelled_at IS NOT NULL)
          )
        );

        CREATE INDEX idx_assistant_tasks_status_due_date
          ON assistant_tasks(status, due_date);
        CREATE INDEX idx_assistant_tasks_status_due_at
          ON assistant_tasks(status, due_at);
        CREATE INDEX idx_assistant_tasks_lifecycle_updated
          ON assistant_tasks(lifecycle, updated_at);
        CREATE INDEX idx_assistant_task_events_task_occurred
          ON assistant_task_events(task_id, occurred_at, id);
        CREATE INDEX idx_assistant_reminders_status_remind_at
          ON assistant_reminders(status, remind_at);
        CREATE INDEX idx_assistant_reminders_task_status
          ON assistant_reminders(task_id, status);
        CREATE UNIQUE INDEX idx_assistant_reminders_one_live_per_task
          ON assistant_reminders(task_id)
          WHERE status IN ('pending', 'fired');
      `);
    },
  },
  {
    version: 7,
    name: 'assistant_web_push',
    up(db) {
      db.exec(`
        CREATE TABLE assistant_push_subscriptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          endpoint TEXT NOT NULL UNIQUE CHECK (length(endpoint) BETWEEN 1 AND 2048),
          p256dh TEXT NOT NULL CHECK (length(p256dh) BETWEEN 1 AND 256),
          auth TEXT NOT NULL CHECK (length(auth) BETWEEN 1 AND 128),
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'expired', 'revoked')),
          device_label TEXT NOT NULL DEFAULT '' CHECK (length(device_label) <= 80),
          failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
          last_success_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );

        CREATE TABLE assistant_push_deliveries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reminder_id INTEGER NOT NULL,
          subscription_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'sending', 'retry', 'accepted', 'failed', 'expired', 'skipped'
            )),
          attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
          next_attempt_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          lease_until INTEGER,
          last_attempt_at INTEGER,
          last_http_status INTEGER,
          last_error_code TEXT CHECK (length(last_error_code) <= 80),
          accepted_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          FOREIGN KEY (reminder_id) REFERENCES assistant_reminders(id),
          FOREIGN KEY (subscription_id) REFERENCES assistant_push_subscriptions(id),
          UNIQUE (reminder_id, subscription_id),
          CHECK (expires_at >= created_at),
          CHECK (
            (status = 'sending' AND lease_until IS NOT NULL) OR
            (status != 'sending' AND lease_until IS NULL)
          )
        );

        CREATE INDEX idx_assistant_push_subscriptions_status
          ON assistant_push_subscriptions(status, updated_at);
        CREATE INDEX idx_assistant_push_deliveries_due
          ON assistant_push_deliveries(status, next_attempt_at);
        CREATE INDEX idx_assistant_push_deliveries_lease
          ON assistant_push_deliveries(status, lease_until);
        CREATE INDEX idx_assistant_push_deliveries_reminder
          ON assistant_push_deliveries(reminder_id, status);
      `);
    },
  },
  {
    version: 8,
    name: 'assistant_schedule_note_projection',
    up(db) {
      addColumnIfMissing(db, 'notes', 'owner_agent', 'TEXT');
      db.exec(`
        CREATE TABLE assistant_schedule_note_projections (
          month_key TEXT PRIMARY KEY
            CHECK (
              month_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND
              CAST(substr(month_key, 6, 2) AS INTEGER) BETWEEN 1 AND 12
            ),
          generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
          projected_generation INTEGER NOT NULL DEFAULT 0
            CHECK (projected_generation >= 0 AND projected_generation <= generation),
          content_sha256 TEXT CHECK (content_sha256 IS NULL OR length(content_sha256) = 64),
          last_error TEXT,
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          projected_at INTEGER
        );

        CREATE INDEX idx_notes_owner_agent
          ON notes(owner_agent, archived, ai_readable);
        CREATE INDEX idx_assistant_schedule_note_projection_pending
          ON assistant_schedule_note_projections(projected_generation, generation, updated_at);

        INSERT OR IGNORE INTO assistant_schedule_note_projections (month_key)
        SELECT DISTINCT CASE due_kind
          WHEN 'date' THEN substr(due_date, 1, 7)
          WHEN 'datetime' THEN strftime('%Y-%m', due_at, 'unixepoch', '+9 hours')
          ELSE strftime('%Y-%m', closed_at, 'unixepoch', '+9 hours')
        END
        FROM assistant_tasks
        WHERE lifecycle = 'closed' AND status IN ('done', 'cancelled');
      `);
    },
  },
  {
    version: 9,
    name: 'model_runtime_catalog',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS codex_jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          status TEXT NOT NULL DEFAULT 'pending',
          note_filenames_json TEXT NOT NULL,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          error TEXT,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          started_at INTEGER,
          finished_at INTEGER
        )
      `);
      addColumnIfMissing(db, 'messages', 'model_selection', 'TEXT');
      addColumnIfMissing(db, 'messages', 'model_catalog_generation', 'INTEGER');
      addColumnIfMissing(db, 'messages', 'runtime_generation', 'TEXT');
      addColumnIfMissing(db, 'messages', 'reasoning_effort', 'TEXT');
      addColumnIfMissing(db, 'codex_jobs', 'model_selection', 'TEXT');
      addColumnIfMissing(db, 'codex_jobs', 'model_id', 'TEXT');
      addColumnIfMissing(db, 'codex_jobs', 'model_catalog_generation', 'INTEGER');

      db.exec(`
        CREATE TABLE app_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );

        CREATE TABLE model_catalog_cache (
          surface TEXT PRIMARY KEY
            CHECK (surface IN ('openai_api', 'codex_subscription')),
          generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
          payload_json TEXT,
          payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version >= 1),
          last_attempt_at INTEGER,
          last_success_at INTEGER,
          last_error_code TEXT CHECK (
            last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 80
          ),
          last_error_at INTEGER
        );

        CREATE INDEX idx_messages_runtime_generation
          ON messages(runtime_generation, created_at);
        CREATE INDEX idx_codex_jobs_model
          ON codex_jobs(model_id, status, created_at);
      `);
    },
  },
  {
    version: 10,
    name: 'realtime_turn_receipts',
    up(db) {
      db.exec(`
        CREATE TABLE realtime_turn_receipts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL,
          input_item_id TEXT NOT NULL,
          final_response_id TEXT,
          audio_sha256 TEXT,
          status TEXT NOT NULL DEFAULT 'correction_pending'
            CHECK (status IN (
              'correction_pending', 'corrected', 'ready_to_finalize', 'finalized',
              'correction_failed', 'needs_review', 'discarded'
            )),
          corrected_transcript TEXT,
          transcript_origin TEXT CHECK (
            transcript_origin IS NULL
            OR transcript_origin IN ('stt_corrected', 'user_edited')
          ),
          transcription_model TEXT,
          assistant_transcript TEXT,
          assistant_status TEXT CHECK (
            assistant_status IS NULL
            OR assistant_status IN ('completed', 'cancelled', 'failed', 'incomplete')
          ),
          user_message_id INTEGER REFERENCES messages(id),
          assistant_message_id INTEGER REFERENCES messages(id),
          usage_json TEXT,
          error_code TEXT CHECK (
            error_code IS NULL OR length(error_code) BETWEEN 1 AND 80
          ),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          finalized_at INTEGER
        );

        CREATE UNIQUE INDEX idx_realtime_turn_receipts_item
          ON realtime_turn_receipts(session_id, input_item_id);
        CREATE UNIQUE INDEX idx_realtime_turn_receipts_response
          ON realtime_turn_receipts(final_response_id)
          WHERE final_response_id IS NOT NULL;
        CREATE INDEX idx_realtime_turn_receipts_status
          ON realtime_turn_receipts(status, created_at);
      `);
    },
  },
  {
    version: 11,
    name: 'voice_shortcut_access',
    up(db) {
      db.exec(`
        CREATE TABLE assistant_shortcut_credentials (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          subscription_id INTEGER NOT NULL UNIQUE,
          token_sha256 TEXT NOT NULL UNIQUE CHECK (length(token_sha256) = 64),
          token_prefix TEXT NOT NULL CHECK (length(token_prefix) BETWEEN 6 AND 12),
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'revoked')),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          last_used_at INTEGER,
          revoked_at INTEGER,
          FOREIGN KEY (subscription_id) REFERENCES assistant_push_subscriptions(id),
          CHECK (
            (status = 'active' AND revoked_at IS NULL) OR
            (status = 'revoked' AND revoked_at IS NOT NULL)
          )
        );

        CREATE TABLE voice_shortcut_receipts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          credential_id INTEGER NOT NULL,
          request_id TEXT NOT NULL CHECK (length(request_id) = 36),
          request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'completed')),
          conversation_id TEXT NOT NULL CHECK (length(conversation_id) BETWEEN 22 AND 64),
          attempt_count INTEGER NOT NULL DEFAULT 1
            CHECK (attempt_count BETWEEN 1 AND 3),
          user_message_id INTEGER REFERENCES messages(id),
          assistant_message_id INTEGER REFERENCES messages(id),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          completed_at INTEGER,
          FOREIGN KEY (credential_id) REFERENCES assistant_shortcut_credentials(id),
          UNIQUE (credential_id, request_id),
          CHECK (
            (status = 'pending' AND user_message_id IS NULL
              AND assistant_message_id IS NULL AND completed_at IS NULL) OR
            (status = 'completed' AND user_message_id IS NOT NULL
              AND assistant_message_id IS NOT NULL AND completed_at IS NOT NULL)
          )
        );

        CREATE INDEX idx_assistant_shortcut_credentials_status
          ON assistant_shortcut_credentials(status, subscription_id);
        CREATE INDEX idx_voice_shortcut_receipts_status
          ON voice_shortcut_receipts(status, updated_at);
      `);
    },
  },
  {
    version: 12,
    name: 'attachment_upload_foundation',
    up(db) {
      db.exec(`
        CREATE TABLE attachment_blobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
          stored_name TEXT NOT NULL UNIQUE CHECK (length(stored_name) BETWEEN 1 AND 180),
          stored_path TEXT NOT NULL UNIQUE CHECK (length(stored_path) BETWEEN 1 AND 1000),
          mime_type TEXT NOT NULL CHECK (length(mime_type) BETWEEN 1 AND 120),
          size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
          storage_scope TEXT NOT NULL DEFAULT 'temporary'
            CHECK (storage_scope IN ('temporary', 'library')),
          status TEXT NOT NULL DEFAULT 'ready'
            CHECK (status IN ('writing', 'ready', 'failed', 'deleted')),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );

        CREATE TABLE attachments (
          id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 20 AND 80),
          blob_id INTEGER NOT NULL REFERENCES attachment_blobs(id),
          original_name TEXT NOT NULL CHECK (length(original_name) BETWEEN 1 AND 255),
          kind TEXT NOT NULL CHECK (kind IN ('image', 'pdf', 'text', 'markdown')),
          session_id TEXT,
          scope TEXT NOT NULL DEFAULT 'temporary'
            CHECK (scope IN ('temporary', 'library')),
          lifecycle_status TEXT NOT NULL DEFAULT 'uploaded_unattached'
            CHECK (lifecycle_status IN (
              'uploading', 'uploaded_unattached', 'attached_temporary',
              'promoting', 'library', 'expired', 'failed', 'deleted'
            )),
          attached_at INTEGER,
          promoted_at INTEGER,
          expired_at INTEGER,
          deleted_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );

        CREATE INDEX idx_attachment_blobs_hash
          ON attachment_blobs(sha256, storage_scope, status);
        CREATE INDEX idx_attachments_lifecycle
          ON attachments(lifecycle_status, created_at);
        CREATE INDEX idx_attachments_blob
          ON attachments(blob_id, lifecycle_status);
      `);
    },
  },
  {
    version: 13,
    name: 'attachment_message_lifecycle',
    up(db) {
      db.exec(`
        CREATE TABLE message_attachments (
          message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          attachment_id TEXT NOT NULL REFERENCES attachments(id),
          position INTEGER NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 15),
          origin_user_turn_index INTEGER NOT NULL CHECK (origin_user_turn_index > 0),
          replay_window_turns INTEGER NOT NULL CHECK (replay_window_turns BETWEEN 1 AND 1000),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          PRIMARY KEY (message_id, attachment_id),
          UNIQUE (message_id, position)
        );

        CREATE INDEX idx_message_attachments_attachment
          ON message_attachments(attachment_id, origin_user_turn_index);
      `);
    },
  },
  {
    version: 14,
    name: 'attachment_document_index',
    up(db) {
      db.exec(`
        CREATE TABLE attachment_documents (
          attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
          content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
          parser_version TEXT NOT NULL CHECK (length(parser_version) BETWEEN 1 AND 120),
          parse_status TEXT NOT NULL DEFAULT 'parsing'
            CHECK (parse_status IN ('parsing', 'ready', 'failed', 'needs_ocr')),
          page_count INTEGER CHECK (page_count IS NULL OR page_count > 0),
          line_count INTEGER CHECK (line_count IS NULL OR line_count > 0),
          char_count INTEGER CHECK (char_count IS NULL OR char_count > 0),
          chunk_count INTEGER NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
          error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 80),
          error_message TEXT CHECK (error_message IS NULL OR length(error_message) <= 1000),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          parsed_at INTEGER,
          CHECK (
            (parse_status = 'ready' AND char_count IS NOT NULL AND chunk_count > 0
              AND error_code IS NULL AND error_message IS NULL AND parsed_at IS NOT NULL) OR
            (parse_status = 'parsing' AND error_code IS NULL AND error_message IS NULL
              AND parsed_at IS NULL) OR
            (parse_status IN ('failed', 'needs_ocr') AND error_code IS NOT NULL
              AND parsed_at IS NULL)
          )
        );

        CREATE TABLE attachment_chunks (
          chunk_id TEXT PRIMARY KEY CHECK (length(chunk_id) BETWEEN 20 AND 80),
          attachment_id TEXT NOT NULL REFERENCES attachment_documents(attachment_id) ON DELETE CASCADE,
          chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
          heading TEXT CHECK (heading IS NULL OR length(heading) <= 240),
          page_start INTEGER CHECK (page_start IS NULL OR page_start > 0),
          page_end INTEGER CHECK (page_end IS NULL OR page_end >= page_start),
          line_start INTEGER CHECK (line_start IS NULL OR line_start > 0),
          line_end INTEGER CHECK (line_end IS NULL OR line_end >= line_start),
          content TEXT NOT NULL CHECK (length(content) > 0),
          content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
          embedding TEXT,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          UNIQUE (attachment_id, chunk_index),
          CHECK ((page_start IS NULL) = (page_end IS NULL)),
          CHECK ((line_start IS NULL) = (line_end IS NULL))
        );

        CREATE INDEX idx_attachment_documents_status
          ON attachment_documents(parse_status, updated_at);
        CREATE INDEX idx_attachment_chunks_attachment
          ON attachment_chunks(attachment_id, chunk_index);
      `);
    },
  },
  {
    version: 15,
    name: 'attachment_library_links',
    up(db) {
      db.exec(`
        CREATE TABLE attachment_library_items (
          attachment_id TEXT PRIMARY KEY REFERENCES attachments(id),
          note_filename TEXT NOT NULL UNIQUE REFERENCES notes(filename),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );

        CREATE INDEX idx_attachment_library_note
          ON attachment_library_items(note_filename);
      `);
    },
  },
  {
    version: 16,
    name: 'assistant_reminder_origin',
    up(db) {
      // 기한이 있는데 알림을 안 걸면 기한이 지나도 조용히 `overdue`로 넘어가기만 했다.
      // 이제 기본 알림을 대신 잡아주므로, 사용자가 정한 알림과 구분할 열이 필요하다.
      // 구분이 없으면 UI가 사용자가 걸지도 않은 알림을 "설정됨"으로 보여준다.
      db.exec(`
        ALTER TABLE assistant_reminders
          ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'
          CHECK (origin IN ('user', 'auto'));
      `);

      // 이미 들어있는 일정에도 소급 적용한다. 기한이 아직 안 지났고 살아있는 알림이
      // 없는 활성 일정에만 붙인다. 이미 지난 시각으로는 만들지 않는다 —
      // 마이그레이션 직후에 지난 알림이 한꺼번에 터지는 것이 가장 나쁜 결과다.
      const now = Math.floor(Date.now() / 1000);
      const pending = db.prepare(`
        SELECT id, due_kind AS dueKind, due_date AS dueDate, due_at AS dueAt,
               reminder_version AS reminderVersion
        FROM assistant_tasks
        WHERE status = 'active' AND lifecycle = 'active' AND due_kind != 'none'
          AND NOT EXISTS (
            SELECT 1 FROM assistant_reminders r
            WHERE r.task_id = assistant_tasks.id AND r.status IN ('pending', 'fired')
          )
      `).all();
      const insert = db.prepare(`
        INSERT INTO assistant_reminders (
          task_id, remind_at, origin, occurrence_key, created_at, updated_at
        ) VALUES (@taskId, @remindAt, 'auto', @occurrenceKey, @now, @now)
      `);
      for (const task of pending) {
        let remindAt;
        if (task.dueKind === 'datetime') {
          remindAt = task.dueAt - 10 * 60;
        } else {
          const [year, month, day] = task.dueDate.split('-').map(Number);
          remindAt = Math.floor(Date.UTC(year, month - 1, day, 9 - 9, 0, 0) / 1000);
        }
        if (remindAt <= now) continue;
        insert.run({
          taskId: task.id,
          remindAt,
          occurrenceKey: `task:${task.id}:v${task.reminderVersion}:${remindAt}`,
          now,
        });
      }
    },
  },
  {
    version: 17,
    name: 'assistant_task_series',
    up(db) {
      // 반복 master는 새 표에 두고, 회차는 series_id를 가진 평범한 assistant_tasks
      // 행으로 만든다. 회차마다 task 행이 하나라 알림의 one_live_per_task UNIQUE가
      // 그대로 성립해서 assistant_reminders는 한 열도 바뀌지 않는다.
      db.exec(`
        CREATE TABLE assistant_task_series (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_request_id TEXT NOT NULL UNIQUE,
          create_payload_sha256 TEXT NOT NULL
            CHECK (length(create_payload_sha256) = 64),
          title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
          detail TEXT NOT NULL DEFAULT '' CHECK (length(detail) <= 2000),
          freq TEXT NOT NULL
            CHECK (freq IN ('daily', 'weekdays', 'weekly', 'monthly')),
          by_weekday TEXT,
          by_monthday INTEGER,
          start_date TEXT NOT NULL CHECK (start_date GLOB '????-??-??'),
          end_date TEXT CHECK (end_date IS NULL OR end_date GLOB '????-??-??'),
          time_kind TEXT NOT NULL CHECK (time_kind IN ('date', 'datetime')),
          time_of_day TEXT,
          reminder_lead_seconds INTEGER
            CHECK (reminder_lead_seconds IS NULL OR reminder_lead_seconds >= 0),
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'ended')),
          timezone TEXT NOT NULL DEFAULT 'Asia/Seoul'
            CHECK (timezone = 'Asia/Seoul'),
          version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
          materialized_through TEXT,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          ended_at INTEGER,
          -- SQLite는 CHECK 식이 NULL이면 통과시킨다. 그래서 규칙이 요구하는 열은
          -- 범위만 적지 말고 IS NOT NULL을 함께 적어야 빈 값이 새어들지 않는다.
          CHECK (
            (freq = 'weekly' AND by_weekday IS NOT NULL AND by_monthday IS NULL) OR
            (freq = 'monthly' AND by_weekday IS NULL AND by_monthday IS NOT NULL
              AND by_monthday BETWEEN 1 AND 31) OR
            (freq IN ('daily', 'weekdays')
              AND by_weekday IS NULL AND by_monthday IS NULL)
          ),
          CHECK (
            (time_kind = 'date' AND time_of_day IS NULL) OR
            (time_kind = 'datetime' AND time_of_day IS NOT NULL
              AND time_of_day GLOB '??:??:??')
          ),
          CHECK (end_date IS NULL OR end_date >= start_date),
          CHECK (
            (status = 'active' AND ended_at IS NULL) OR
            (status = 'ended' AND ended_at IS NOT NULL)
          )
        );

        CREATE INDEX idx_assistant_task_series_active
          ON assistant_task_series(status, materialized_through);
      `);

      // 기존 표는 재생성하지 않고 열만 붙인다. SQLite는 추가 열에 REFERENCES를
      // 허용하지만 기본값이 NULL이어야 하므로 series_id는 nullable이다.
      // 단발 일정은 세 열이 모두 지금 값 그대로 남는다.
      db.exec(`
        ALTER TABLE assistant_tasks
          ADD COLUMN series_id INTEGER REFERENCES assistant_task_series(id);
        ALTER TABLE assistant_tasks
          ADD COLUMN occurrence_date TEXT;
        ALTER TABLE assistant_tasks
          ADD COLUMN overridden INTEGER NOT NULL DEFAULT 0
          CHECK (overridden IN (0, 1));

        CREATE UNIQUE INDEX idx_assistant_tasks_series_occurrence
          ON assistant_tasks(series_id, occurrence_date)
          WHERE series_id IS NOT NULL;
      `);
    },
  },
  {
    version: 18,
    name: 'codex_note_last_error',
    up(db) {
      // 정리가 왜 멈췄는지 노트별로 남길 자리다. 지금까지 실패 사유는 job 하나에
      // 뭉친 문자열이라 어느 경고가 어느 노트 것인지 갈리지 않았고, 화면은
      // 사람이 할 수 있는 일이 없는 "수동 확인"만 보여줬다.
      //
      // 마지막 사유만 덮어쓰며 든다. 화면이 답해야 하는 것은 "지금 왜 멈췄나"이지
      // 과거 이력이 아니고, 재정리가 성공하면 비운다.
      db.exec('ALTER TABLE notes ADD COLUMN codex_last_error TEXT;');
    },
  },
  {
    version: 19,
    name: 'mail_agent',
    up(db) {
      // Mail Agent의 표를 한 번에 만든다. MAIL-1이 실제로 쓰는 것은 앞의 셋뿐이지만,
      // SQLite는 나중에 CHECK나 FOREIGN KEY를 붙이려면 표를 통째로 다시 만들어야 해서
      // 한 기능의 스키마를 단계별로 쪼개면 재작성 마이그레이션이 생긴다. 나머지 넷은
      // MAIL_AGENT_ENABLED 뒤에서 빈 채로 기다린다.
      //
      // 설계 단일 기준은 docs/xion-mail-agent-design-final.md 8절이다.
      db.exec(`
        CREATE TABLE mail_accounts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT NOT NULL CHECK (provider IN ('gmail', 'naver')),
          address TEXT NOT NULL CHECK (length(address) BETWEEN 1 AND 320),
          -- 켜짐/꺼짐의 정본은 이 열 하나다. enabled 열을 따로 두면 같은 사실이
          -- 두 곳에 생겨 한쪽만 바뀌는 순간 어느 쪽이 맞는지 알 수 없게 된다.
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'auth_required', 'error', 'disabled')),
          next_sync_at INTEGER NOT NULL DEFAULT 0,
          last_sync_at INTEGER,
          last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) <= 80),
          last_error_at INTEGER,
          -- 인증 실패를 매 polling마다 다시 알리지 않기 위한 자리다.
          auth_alert_sent_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          UNIQUE (provider, address)
        );

        CREATE INDEX idx_mail_accounts_due
          ON mail_accounts(status, next_sync_at);

        -- 자격증명이 provider당 한 세트라 같은 provider의 두 번째 계정은 결국 첫 계정의
        -- 사서함을 읽는다. v1 범위는 Gmail 1 + Naver 1이므로 DB에서 막는다. 다계정을
        -- 열려면 이 인덱스를 지우는 마이그레이션과 account-scoped credential이 함께 필요하다.
        CREATE UNIQUE INDEX idx_mail_accounts_one_per_provider
          ON mail_accounts(provider);

        CREATE TABLE mail_sync_state (
          account_id INTEGER PRIMARY KEY,
          gmail_history_id TEXT,
          imap_mailbox TEXT,
          -- 네이버는 UIDVALIDITY를 항상 '0'으로 준다(설계 6.2 실측). 그래서 이 값의
          -- 변화로 재번호를 감지할 수 없고, 리셋 신호는 uidNext 역행으로 잡는다.
          -- 그래도 저장은 한다 — 언젠가 0이 아닌 값이 오면 표준 판정이 살아난다.
          imap_uid_validity TEXT,
          imap_last_uid INTEGER CHECK (imap_last_uid IS NULL OR imap_last_uid >= 0),
          baseline_complete INTEGER NOT NULL DEFAULT 0
            CHECK (baseline_complete IN (0, 1)),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          FOREIGN KEY (account_id) REFERENCES mail_accounts(id)
        );

        CREATE TABLE mail_notification_batches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          state TEXT NOT NULL DEFAULT 'open'
            CHECK (state IN ('open', 'delivering', 'delivered', 'empty')),
          opened_at INTEGER NOT NULL,
          due_at INTEGER NOT NULL,
          delivered_at INTEGER,
          item_count INTEGER NOT NULL DEFAULT 0 CHECK (item_count >= 0),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          CHECK (
            (state = 'delivered' AND delivered_at IS NOT NULL) OR
            (state != 'delivered' AND delivered_at IS NULL)
          )
        );

        CREATE INDEX idx_mail_notification_batches_due
          ON mail_notification_batches(state, due_at);

        CREATE TABLE mail_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          -- provider 열을 두지 않는다. 계정이 이미 provider를 정하고 있어서 여기에
          -- 또 두면 같은 사실의 정본이 둘이 되고, 둘이 어긋난 행(네이버 계정에 gmail
          -- 메시지)을 DB가 막을 방법이 없다. mail_accounts.provider가 정본이고
          -- 필요하면 account_id로 조인해서 읽는다.
          account_id INTEGER NOT NULL,

          -- 중복 판정의 유일한 기준이다. IMAP UID는 여기 오지 않는다 —
          -- UIDVALIDITY가 바뀌면 UID는 전부 새 값이 되므로 identity가 될 수 없다.
          identity_kind TEXT NOT NULL
            CHECK (identity_kind IN ('gmail_message', 'rfc_message_id', 'fingerprint')),
          identity_key TEXT NOT NULL CHECK (length(identity_key) BETWEEN 1 AND 500),

          -- locator: 본문을 다시 읽어오기 위한 좌표. identity와 역할이 다르다.
          gmail_message_id TEXT,
          imap_uid_validity TEXT,
          imap_uid INTEGER,
          thread_id TEXT,

          sender_name TEXT,
          sender_address TEXT,
          subject TEXT,
          received_at INTEGER NOT NULL,
          has_attachments INTEGER NOT NULL DEFAULT 0 CHECK (has_attachments IN (0, 1)),
          -- baseline 구간에서 받은 과거 메일. dedup 기반선일 뿐 분석·알림으로 올리지 않는다.
          is_baseline INTEGER NOT NULL DEFAULT 0 CHECK (is_baseline IN (0, 1)),

          analysis_state TEXT NOT NULL DEFAULT 'pending'
            CHECK (analysis_state IN ('pending', 'analyzing', 'done', 'failed', 'skipped')),
          analysis_attempt_count INTEGER NOT NULL DEFAULT 0
            CHECK (analysis_attempt_count >= 0),
          analysis_next_attempt_at INTEGER NOT NULL DEFAULT 0,
          analysis_lease_until INTEGER,
          analysis_last_error TEXT
            CHECK (analysis_last_error IS NULL OR length(analysis_last_error) <= 200),
          analyzed_at INTEGER,
          analyzer_model TEXT,
          analyzer_prompt_version TEXT,

          category TEXT CHECK (category IS NULL OR category IN (
            'urgent', 'action_required', 'important', 'info', 'ignore'
          )),
          importance REAL CHECK (importance IS NULL OR (importance >= 0 AND importance <= 1)),
          summary TEXT,
          action_text TEXT,

          deadline_kind TEXT NOT NULL DEFAULT 'none'
            CHECK (deadline_kind IN ('none', 'date', 'datetime')),
          deadline_date TEXT,
          deadline_at INTEGER,

          notification_mode TEXT
            CHECK (notification_mode IS NULL OR notification_mode IN ('immediate', 'batch', 'silent')),
          decision_reason TEXT,
          decision_confidence REAL
            CHECK (decision_confidence IS NULL OR (decision_confidence >= 0 AND decision_confidence <= 1)),
          needs_attachment_analysis INTEGER NOT NULL DEFAULT 0
            CHECK (needs_attachment_analysis IN (0, 1)),

          -- 전달 자체의 정본은 mail_push_deliveries다. 여기는 라우팅 단계만 든다.
          notification_state TEXT NOT NULL DEFAULT 'pending'
            CHECK (notification_state IN ('pending', 'batched', 'enqueued', 'suppressed')),
          batch_id INTEGER,

          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),

          FOREIGN KEY (account_id) REFERENCES mail_accounts(id),
          FOREIGN KEY (batch_id) REFERENCES mail_notification_batches(id),
          UNIQUE (account_id, identity_key),
          CHECK (
            (analysis_state = 'analyzing' AND analysis_lease_until IS NOT NULL) OR
            (analysis_state != 'analyzing' AND analysis_lease_until IS NULL)
          ),
          -- 날짜만 적힌 기한에 임의의 23:59:59를 만들어내지 않기 위한 제약이다.
          CHECK (
            (deadline_kind = 'none' AND deadline_date IS NULL AND deadline_at IS NULL) OR
            (deadline_kind = 'date' AND deadline_date GLOB '????-??-??' AND deadline_at IS NULL) OR
            (deadline_kind = 'datetime' AND deadline_date IS NULL AND deadline_at IS NOT NULL)
          )
        );

        CREATE INDEX idx_mail_messages_account_received
          ON mail_messages(account_id, received_at DESC);
        CREATE INDEX idx_mail_messages_analysis_due
          ON mail_messages(analysis_state, analysis_next_attempt_at);
        CREATE INDEX idx_mail_messages_analysis_lease
          ON mail_messages(analysis_state, analysis_lease_until);
        CREATE INDEX idx_mail_messages_notification
          ON mail_messages(notification_state, batch_id);
        CREATE INDEX idx_mail_messages_thread
          ON mail_messages(account_id, thread_id, received_at DESC);

        CREATE TABLE mail_attention (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mail_message_id INTEGER NOT NULL UNIQUE,
          thread_ref TEXT,
          state TEXT NOT NULL DEFAULT 'open'
            CHECK (state IN ('open', 'snoozed', 'done')),
          reason_kind TEXT NOT NULL DEFAULT 'action_required'
            CHECK (reason_kind IN ('action_required', 'attachment_check', 'low_confidence')),
          -- snooze 재알림 회차. 과거 delivery와 새 delivery를 가르는 값이라
          -- mail_push_deliveries의 UNIQUE에 함께 들어간다.
          notify_seq INTEGER NOT NULL DEFAULT 1 CHECK (notify_seq >= 1),
          snoozed_until INTEGER,
          resolved_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          FOREIGN KEY (mail_message_id) REFERENCES mail_messages(id),
          CHECK (
            (state = 'open' AND resolved_at IS NULL) OR
            (state = 'snoozed' AND snoozed_until IS NOT NULL AND resolved_at IS NULL) OR
            (state = 'done' AND resolved_at IS NOT NULL)
          )
        );

        CREATE INDEX idx_mail_attention_state_snooze
          ON mail_attention(state, snoozed_until);
        CREATE INDEX idx_mail_attention_thread
          ON mail_attention(thread_ref, state);

        CREATE TABLE mail_preferences (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          -- NULL이면 모든 계정에 적용한다.
          account_id INTEGER,
          preference_type TEXT NOT NULL
            CHECK (preference_type IN ('sender', 'domain', 'category')),
          target TEXT NOT NULL CHECK (length(target) BETWEEN 1 AND 320),
          -- skip_analysis만 pre-LLM bypass다. 나머지 둘은 라우팅 단계에서만 듣는다.
          action TEXT NOT NULL
            CHECK (action IN ('suppress_notification', 'always_notify', 'skip_analysis')),
          weight REAL CHECK (weight IS NULL OR (weight >= -1 AND weight <= 1)),
          note TEXT,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          FOREIGN KEY (account_id) REFERENCES mail_accounts(id),
          UNIQUE (account_id, preference_type, target, action)
        );

        -- 기기별 전달 상태의 정본이다. 구독은 기존 assistant_push_subscriptions를
        -- 공유하고 표만 나눈다. 일정 쪽 표를 (kind, ref_id)로 일반화하지 않는 이유는
        -- 두 도메인의 eligibility 조인이 다르고 배포된 일정 Push 계약을 건드리기 때문이다.
        CREATE TABLE mail_push_deliveries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          target_kind TEXT NOT NULL CHECK (target_kind IN ('attention', 'batch')),
          target_id INTEGER NOT NULL,
          notify_seq INTEGER NOT NULL DEFAULT 1 CHECK (notify_seq >= 1),
          subscription_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'sending', 'retry', 'accepted', 'failed', 'expired', 'skipped'
            )),
          attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
          next_attempt_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          lease_until INTEGER,
          last_attempt_at INTEGER,
          last_http_status INTEGER,
          last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) <= 80),
          accepted_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          FOREIGN KEY (subscription_id) REFERENCES assistant_push_subscriptions(id),
          UNIQUE (target_kind, target_id, notify_seq, subscription_id),
          CHECK (expires_at >= created_at),
          CHECK (
            (status = 'sending' AND lease_until IS NOT NULL) OR
            (status != 'sending' AND lease_until IS NULL)
          )
        );

        CREATE INDEX idx_mail_push_deliveries_due
          ON mail_push_deliveries(status, next_attempt_at);
        CREATE INDEX idx_mail_push_deliveries_lease
          ON mail_push_deliveries(status, lease_until);
        CREATE INDEX idx_mail_push_deliveries_target
          ON mail_push_deliveries(target_kind, target_id, status);
      `);
    },
  },
  {
    version: 20,
    name: 'mail_push_message_target',
    up(db) {
      // 개별 Mail Push의 대상을 Attention에서 메일 자체로 옮긴다.
      //
      // 이유: `notification_mode`와 Attention은 서로 다른 축이다. 전자는 "알릴 가치가
      // 있는가"이고 후자는 "잊으면 안 되는 후속 행동이 있는가"다. 그런데 delivery가
      // Attention을 대상으로 잡고 있어서 한 축이 다른 축의 존재를 강제했다 —
      // `important/batch`인데 Attention이 없는 메일은 넣을 target_id가 없어 전달
      // 경로에 들어올 수조차 없었다. 그 조합은 예외가 아니라 정상이고 fixture
      // 기대값에도 둘(`subscription-renewal-notice`·`meeting-confirmed-datetime`),
      // 실제 메일에도 둘 있었다.
      //
      // SQLite는 CHECK를 ALTER로 바꿀 수 없어 표를 다시 만든다. 이 저장소의 첫 표
      // 재작성이다. 아래 전체가 runDatabaseMigrations의 db.transaction() 안에서
      // 돌므로 중간에 실패하면 반쪽짜리 스키마가 남지 않는다. `mail_push_deliveries`를
      // 참조하는 표가 없어서(자식 표다) foreign_keys를 끄지 않아도 안전하다.
      //
      // **무엇을 버리는가.** 버리는 것은 `mail_attention` 행이 아니라, 새 message
      // target으로 **해석할 수 없는 `mail_push_deliveries` 행**뿐이다. 기존
      // `attention` delivery는 `mail_attention.mail_message_id`를 통해 message
      // target으로 변환하고, 참조할 Attention이 없는 orphan delivery는 복사하지
      // 않는다. `mail_push_deliveries`는 기기별 전달 기록이며 메일·Attention의
      // 정본이 아니므로, 해석 불가능한 전달 기록 하나를 보존하려고 migration 전체를
      // 실패시키는 쪽이 더 나쁘다. `message`·`batch` delivery는 그대로 보존한다.
      db.exec(`
        CREATE TABLE mail_push_deliveries_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          -- attention → message. 대상은 이제 mail_messages.id다.
          target_kind TEXT NOT NULL CHECK (target_kind IN ('message', 'batch')),
          target_id INTEGER NOT NULL,
          notify_seq INTEGER NOT NULL DEFAULT 1 CHECK (notify_seq >= 1),
          subscription_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'sending', 'retry', 'accepted', 'failed', 'expired', 'skipped'
            )),
          attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
          next_attempt_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          lease_until INTEGER,
          last_attempt_at INTEGER,
          last_http_status INTEGER,
          last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) <= 80),
          accepted_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          FOREIGN KEY (subscription_id) REFERENCES assistant_push_subscriptions(id),
          UNIQUE (target_kind, target_id, notify_seq, subscription_id),
          CHECK (expires_at >= created_at),
          CHECK (
            (status = 'sending' AND lease_until IS NOT NULL) OR
            (status != 'sending' AND lease_until IS NULL)
          )
        );

        -- batch는 그대로. 대상 표가 바뀌지 않았다.
        INSERT INTO mail_push_deliveries_new (
          id, target_kind, target_id, notify_seq, subscription_id, status,
          attempt_count, next_attempt_at, expires_at, lease_until, last_attempt_at,
          last_http_status, last_error_code, accepted_at, created_at, updated_at
        )
        SELECT
          id, target_kind, target_id, notify_seq, subscription_id, status,
          attempt_count, next_attempt_at, expires_at, lease_until, last_attempt_at,
          last_http_status, last_error_code, accepted_at, created_at, updated_at
        FROM mail_push_deliveries
        WHERE target_kind = 'batch';

        -- attention은 INNER JOIN으로 해석 가능한 것만 옮긴다. join이 안 되는 행은
        -- 조용히 빠진다 — 그것이 위에서 말한 orphan delivery다.
        INSERT INTO mail_push_deliveries_new (
          id, target_kind, target_id, notify_seq, subscription_id, status,
          attempt_count, next_attempt_at, expires_at, lease_until, last_attempt_at,
          last_http_status, last_error_code, accepted_at, created_at, updated_at
        )
        SELECT
          d.id, 'message', a.mail_message_id, d.notify_seq, d.subscription_id, d.status,
          d.attempt_count, d.next_attempt_at, d.expires_at, d.lease_until, d.last_attempt_at,
          d.last_http_status, d.last_error_code, d.accepted_at, d.created_at, d.updated_at
        FROM mail_push_deliveries d
        JOIN mail_attention a ON a.id = d.target_id
        WHERE d.target_kind = 'attention';

        DROP TABLE mail_push_deliveries;
        ALTER TABLE mail_push_deliveries_new RENAME TO mail_push_deliveries;

        CREATE INDEX idx_mail_push_deliveries_due
          ON mail_push_deliveries(status, next_attempt_at);
        CREATE INDEX idx_mail_push_deliveries_lease
          ON mail_push_deliveries(status, lease_until);
        CREATE INDEX idx_mail_push_deliveries_target
          ON mail_push_deliveries(target_kind, target_id, status);
      `);
    },
  },
  {
    version: 21,
    name: 'mail_accounts_works_provider',
    // 아래 주석대로 pragma를 트랜잭션 밖에서 다뤄야 한다.
    ownsTransaction: true,
    up(db) {
      // 네이버 웍스 계정을 받기 위해 provider CHECK를 넓힌다. SQLite는 CHECK를
      // ALTER로 못 바꾸므로 표를 다시 만든다.
      //
      // **이번에는 부모 표다.** `mail_messages`·`mail_sync_state`·`mail_preferences`가
      // 이 표를 참조한다. v20에서 재작성한 delivery는 자식이 없는 잎이라 그냥 해도
      // 됐지만, 여기서는 DROP이 암묵적인 `DELETE FROM`을 돌려 자식이 전부 위반이 된다.
      //
      // `defer_foreign_keys`로는 못 넘긴다 — 그것은 위반 **개수**를 세는 방식이라
      // 새 표에 같은 id를 다시 넣어도 이미 센 위반이 지워지지 않는다(실측으로 확인).
      // 그래서 SQLite 문서의 절차를 그대로 쓴다: 트랜잭션 밖에서 FK를 끄고, 재작성을
      // 자체 트랜잭션으로 묶고, 커밋 전에 `foreign_key_check`로 직접 확인한다.
      //
      // 데이터는 하나도 버리지 않는다. 넓히는 변경이라 옮기지 못할 행이 없다.
      const current = db.prepare(`
        SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'mail_accounts'
      `).get()?.sql || '';
      // 자기 트랜잭션을 갖는 migration은 중간에 죽으면 다시 돈다. 이미 넓혀진 DB에서는
      // 아무 일도 하지 않아야 한다.
      if (current.includes("'works'")) return;

      const hadForeignKeys = db.pragma('foreign_keys', { simple: true }) === 1;
      db.pragma('foreign_keys = OFF');
      try {
        db.exec('BEGIN');
        db.exec(`
        CREATE TABLE mail_accounts_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          -- gmail · naver · works. 없앤 것이 아니라 하나 늘렸다.
          provider TEXT NOT NULL CHECK (provider IN ('gmail', 'naver', 'works')),
          address TEXT NOT NULL CHECK (length(address) BETWEEN 1 AND 320),
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'auth_required', 'error', 'disabled')),
          next_sync_at INTEGER NOT NULL DEFAULT 0,
          last_sync_at INTEGER,
          last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) <= 80),
          last_error_at INTEGER,
          auth_alert_sent_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          UNIQUE (provider, address)
        );

        INSERT INTO mail_accounts_new (
          id, provider, address, status, next_sync_at, last_sync_at,
          last_error_code, last_error_at, auth_alert_sent_at, created_at, updated_at
        )
        SELECT id, provider, address, status, next_sync_at, last_sync_at,
               last_error_code, last_error_at, auth_alert_sent_at, created_at, updated_at
        FROM mail_accounts;

        DROP TABLE mail_accounts;
        ALTER TABLE mail_accounts_new RENAME TO mail_accounts;

        CREATE INDEX idx_mail_accounts_due
          ON mail_accounts(status, next_sync_at);
        -- 자격증명이 provider당 한 세트라는 사실은 그대로다. 웍스가 늘었을 뿐
        -- 같은 provider의 두 번째 계정은 여전히 첫 계정의 사서함을 읽게 된다.
        CREATE UNIQUE INDEX idx_mail_accounts_one_per_provider
          ON mail_accounts(provider);
        `);
        const violations = db.pragma('foreign_key_check');
        if (violations.length) {
          throw new Error(`mail_accounts 재작성이 참조를 끊었습니다: ${JSON.stringify(violations)}`);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      } finally {
        if (hadForeignKeys) db.pragma('foreign_keys = ON');
      }
    },
  },
  {
    version: 22,
    name: 'news_agent',
    up(db) {
      // News Agent의 표를 한 번에 만든다. N4가 실제로 쓰는 것은 앞의 넷뿐이지만,
      // v19에서 배운 대로 한 기능의 스키마를 단계별로 쪼개면 나중에 CHECK나 FK를
      // 붙이려고 표를 다시 만드는 마이그레이션이 생긴다. 뒤의 둘은 v1.1까지
      // NEWS_AGENT_ENABLED 뒤에서 빈 채로 기다린다.
      //
      // **관심 자체는 여기 없다.** 관심 본문의 정본은 Markdown 노트이고
      // (`xion-news-context.md`), 이 표들이 드는 것은 worker 상태와 외부에서
      // 가져온 것뿐이다(설계 22.1). 그래서 `interest_id`에는 FK가 없다 —
      // 참조 대상이 DB에 없기 때문이고, 없다는 사실이 경계 그 자체다.
      //
      // 설계 단일 기준은 docs/xion-news-agent-design.md 8·11·12절이다.
      db.exec(`
        CREATE TABLE news_articles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          -- 같은 기사를 다시 만나면 반드시 같은 값이 나와야 한다. 재료는
          -- canonical_url 하나이고 계산은 lib/news/normalize.js 한 곳에서 한다.
          identity_key TEXT NOT NULL UNIQUE CHECK (length(identity_key) = 64),
          canonical_url TEXT NOT NULL,
          -- 사용자가 실제로 여는 주소. 추적 파라미터가 붙어 있어도 그대로 둔다.
          url TEXT NOT NULL,
          title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 400),
          source TEXT,
          -- 파싱된 epoch와 원문 표기를 함께 둔다. 파싱 실패를 NULL 하나로 접으면
          -- 날짜가 이상한 기사들이 서로 같은 값을 갖게 된다.
          published_at INTEGER,
          published_raw TEXT,
          snippet TEXT,
          first_seen_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL,

          -- **판단은 여기 없다.** 같은 기사가 두 관심에 걸릴 수 있고 relevance와
          -- "왜 가져왔는지"는 어느 관심에서 보느냐에 따라 다르다. 기사에 하나만
          -- 저장하면 한쪽 기준 판단이 다른 쪽 설명으로 새어 사용자에게 틀린 이유를
          -- 말하게 된다. 판단과 큐는 news_article_interests에 있다.

          -- 노출 (N5). 치우기는 기사 단위다 — "이 기사 안 볼래"는 관심별 판단이
          -- 아니라 그 기사 자체에 대한 것이다.
          surface_state TEXT NOT NULL DEFAULT 'none'
            CHECK (surface_state IN ('none', 'home', 'dismissed')),
          surfaced_at INTEGER
        );
        CREATE INDEX idx_news_articles_surface
          ON news_articles(surface_state, published_at);

        -- 어느 관심이 이 기사를 데려왔는지. "왜 가져왔어?"의 근거가 여기 있다
        -- (설계 15). 같은 기사가 두 관심에 걸리면 행이 둘이고 기사는 하나다.
        CREATE TABLE news_article_interests (
          article_id INTEGER NOT NULL REFERENCES news_articles(id) ON DELETE CASCADE,
          interest_id TEXT NOT NULL CHECK (length(interest_id) BETWEEN 1 AND 80),
          query TEXT,
          first_seen_at INTEGER NOT NULL,

          -- 분석 큐. 상태 이름과 전이는 메일 분석 큐와 같다(설계 16). 키가 기사가
          -- 아니라 쌍이라, 한 기사가 두 관심에 걸리면 판단도 두 번 돈다.
          analysis_state TEXT NOT NULL DEFAULT 'pending'
            CHECK (analysis_state IN ('pending', 'analyzing', 'done', 'failed', 'skipped')),
          analysis_attempt_count INTEGER NOT NULL DEFAULT 0,
          analysis_next_attempt_at INTEGER NOT NULL DEFAULT 0,
          analysis_lease_until INTEGER,
          analysis_error_code TEXT CHECK (analysis_error_code IS NULL OR length(analysis_error_code) <= 80),

          -- 판단 (N4b). 프롬프트 버전과 모델을 판단 행에 함께 남긴다 — 없으면
          -- 나중에 "프롬프트를 바꿔서 나빠졌나"를 되짚을 수 없다(설계 18).
          relevance REAL CHECK (relevance IS NULL OR (relevance >= 0 AND relevance <= 1)),
          novelty REAL CHECK (novelty IS NULL OR (novelty >= 0 AND novelty <= 1)),
          importance REAL CHECK (importance IS NULL OR (importance >= 0 AND importance <= 1)),
          summary TEXT,
          judgment_reason TEXT,
          prompt_version TEXT,
          analyzer_model TEXT,
          analyzed_at INTEGER,

          PRIMARY KEY (article_id, interest_id)
        );
        CREATE INDEX idx_news_article_interests_interest
          ON news_article_interests(interest_id, first_seen_at);
        CREATE INDEX idx_news_article_interests_queue
          ON news_article_interests(analysis_state, analysis_next_attempt_at);

        -- 관심별 수집 상태. 노트가 정본인 관심의 그림자라 노트에서 사라진
        -- interest_id의 행은 남아 있어도 아무 일도 하지 않는다.
        CREATE TABLE news_interest_polls (
          interest_id TEXT PRIMARY KEY CHECK (length(interest_id) BETWEEN 1 AND 80),
          last_polled_at INTEGER,
          next_poll_at INTEGER NOT NULL DEFAULT 0,
          poll_count INTEGER NOT NULL DEFAULT 0,
          last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) <= 80),
          last_error_at INTEGER,
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );

        -- 뉴스 전용 크레딧 하위 한도. 검색 예산은 채팅 웹 검색과 한 통이라
        -- 이것이 없으면 뉴스 폴링이 사용자의 채팅 검색을 굶길 수 있다.
        CREATE TABLE news_search_usage (
          month TEXT PRIMARY KEY,
          credits INTEGER NOT NULL DEFAULT 0,
          request_count INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );

        -- 아래 둘은 v1.1(N3)의 것이다.
        CREATE TABLE news_review_candidates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          interest_id TEXT NOT NULL CHECK (length(interest_id) BETWEEN 1 AND 80),
          kind TEXT NOT NULL DEFAULT 'interest_review' CHECK (kind IN ('interest_review')),
          state TEXT NOT NULL DEFAULT 'pending'
            CHECK (state IN ('pending', 'delivered', 'resolved', 'dismissed', 'expired')),
          question TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          delivered_at INTEGER,
          resolved_at INTEGER
        );
        CREATE INDEX idx_news_review_candidates_state
          ON news_review_candidates(state, created_at);
        -- 관심 하나에 살아 있는 질문은 하나뿐이다. SELECT 뒤 INSERT로는 겹치는 두
        -- 턴이 둘 다 통과할 수 있어서, 이 불변식은 DB가 든다. 두 개가 열리면
        -- 서버는 첫 번째만 보므로 나머지는 답을 받을 수 없는 채로 남는다.
        CREATE UNIQUE INDEX idx_news_review_candidates_open
          ON news_review_candidates(interest_id)
          WHERE state IN ('pending', 'delivered');

        -- 재확인 질문의 기기별 전달. 전달 루프(claim·retry·410 만료·lease)는
        -- createAssistantPushDispatcher를 그대로 쓰고, 상태표만 도메인이 갖는다
        -- (메일 push.js와 같은 선례). 뉴스에는 batch도 snooze도 없어서 대상은
        -- candidate 하나뿐이다.
        CREATE TABLE news_push_deliveries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          candidate_id INTEGER NOT NULL REFERENCES news_review_candidates(id),
          subscription_id INTEGER NOT NULL REFERENCES assistant_push_subscriptions(id),
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'sending', 'retry', 'accepted', 'failed', 'expired', 'skipped'
            )),
          attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
          next_attempt_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          lease_until INTEGER,
          last_attempt_at INTEGER,
          last_http_status INTEGER,
          last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) <= 80),
          accepted_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          -- 한 기기에 같은 질문을 두 번 만들지 않는다.
          UNIQUE (candidate_id, subscription_id),
          CHECK (expires_at >= created_at),
          CHECK (
            (status = 'sending' AND lease_until IS NOT NULL) OR
            (status != 'sending' AND lease_until IS NULL)
          )
        );
        CREATE INDEX idx_news_push_deliveries_due
          ON news_push_deliveries(status, next_attempt_at);

        -- proactive 표시는 messages가 아니라 여기 있다(설계 11.4). UNIQUE 둘이
        -- "같은 candidate가 메시지를 두 번 만들지 않는다"를 조건문이 아니라 DB
        -- 제약으로 잠근다.
        CREATE TABLE news_proactive_messages (
          message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id),
          candidate_id INTEGER NOT NULL UNIQUE REFERENCES news_review_candidates(id),
          interest_id TEXT NOT NULL CHECK (length(interest_id) BETWEEN 1 AND 80),
          created_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 23,
    name: 'retrieval_trace_active_notes_input',
    up(db) {
      // NULL은 이 migration 전의 historical row처럼 input이 관측되지 않았다는 뜻이다.
      // 새 row의 []는 실제 retrieval input에 active note가 없었다는 exact observation이다.
      // 기존 notes_json은 retrieval output 의미를 유지하고 조용히 재해석하지 않는다.
      addColumnIfMissing(
        db,
        'assistant_retrieval_shadow_runs',
        'active_notes_json',
        'TEXT',
      );
    },
  },
  {
    version: 24,
    name: 'local_memory_inference_research_ledger',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS research_memory_inference_observations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          observation_id TEXT NOT NULL UNIQUE CHECK (length(observation_id) = 64),
          workload_type TEXT NOT NULL CHECK (workload_type IN (
            'structured_extraction',
            'write_candidate_triage',
            'ambiguity_escalation'
          )),
          occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
          opportunity INTEGER NOT NULL CHECK (opportunity IN (0, 1)),
          hard_gated INTEGER NOT NULL CHECK (hard_gated IN (0, 1)),
          local_eligible INTEGER NOT NULL CHECK (local_eligible IN (0, 1)),
          executed INTEGER NOT NULL DEFAULT 0 CHECK (executed IN (0, 1)),
          source_event_sha256 TEXT NOT NULL CHECK (length(source_event_sha256) = 64),
          ledger_schema_version INTEGER NOT NULL CHECK (ledger_schema_version = 1),
          instrumentation_version TEXT NOT NULL
            CHECK (instrumentation_version = 'xion-local-memory-inference-p0-v1'),
          guard_scope TEXT NOT NULL CHECK (guard_scope IN (
            'none',
            'contract_level',
            'current_production_eligibility'
          )),
          reason_code TEXT NOT NULL CHECK (reason_code IN (
            'none',
            'current_voice_auto_save_disabled',
            'current_schedule_candidate',
            'current_temporary_attachment_context',
            'contract_explicit_correction',
            'contract_identity_ambiguity',
            'contract_core_or_high_impact',
            'contract_authority_sensitive'
          )),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          CHECK (local_eligible = 0 OR (opportunity = 1 AND hard_gated = 0)),
          CHECK (hard_gated = 0 OR (
            opportunity = 1
            AND local_eligible = 0
            AND guard_scope != 'none'
            AND reason_code != 'none'
          )),
          CHECK (hard_gated = 1 OR guard_scope = 'none'),
          CHECK (
            hard_gated = 0
            OR (
              guard_scope = 'current_production_eligibility'
              AND reason_code IN (
                'current_voice_auto_save_disabled',
                'current_schedule_candidate',
                'current_temporary_attachment_context'
              )
            )
            OR (
              guard_scope = 'contract_level'
              AND reason_code IN (
                'contract_explicit_correction',
                'contract_identity_ambiguity',
                'contract_core_or_high_impact',
                'contract_authority_sensitive'
              )
            )
          ),
          CHECK (
            hard_gated = 1
            OR reason_code = 'none'
          )
        );

        CREATE INDEX IF NOT EXISTS idx_memory_inference_observations_time
        ON research_memory_inference_observations(occurred_at);

        CREATE INDEX IF NOT EXISTS idx_memory_inference_observations_workload_time
        ON research_memory_inference_observations(workload_type, occurred_at);
      `);
    },
  },
  {
    version: 25,
    name: 'voice_shortcut_conversation_control',
    up(db) {
      addColumnIfMissing(
        db,
        'voice_shortcut_receipts',
        'can_continue',
        'INTEGER NOT NULL DEFAULT 0 CHECK (can_continue IN (0, 1))',
      );
    },
  },
  {
    version: 26,
    name: 'retrieval_query_resolution_trace',
    up(db) {
      // NULL은 이 migration 전의 historical row처럼 해석 단계가 없었다는 뜻이다.
      // 기존 query_sha256은 계속 사용자 발화 원문의 hash이고 재해석하지 않는다.
      // retrieval_query_sha256은 실제로 검색에 쓰인 질의의 hash이며,
      // no_retrieval·ambiguous처럼 corpus 검색이 없었던 턴에서는 NULL이다.
      addColumnIfMissing(db, 'assistant_retrieval_shadow_runs', 'resolution_outcome', 'TEXT');
      addColumnIfMissing(db, 'assistant_retrieval_shadow_runs', 'retrieval_query_sha256', 'TEXT');
    },
  },
  {
    version: 27,
    name: 'independent_ddays',
    up(db) {
      db.exec(`
        CREATE TABLE ddays (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          target_date TEXT NOT NULL,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );
        CREATE INDEX idx_ddays_target_date ON ddays(target_date);
      `);
    },
  },
  {
    version: 28,
    name: 'lecture_notes_capture',
    up(db) {
      // 강의 노트 L1a. Container(과목|일반) 아래 Document가 있고, Document가 누적 필기의 정본이다.
      // 필기는 Document당 JSON 한 벌과 revision이며 base_revision이 다르면 덮어쓰지 않는다(설계 §8.3).
      db.exec(`
        CREATE TABLE lecture_containers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL CHECK (type IN ('course', 'general')),
          name TEXT NOT NULL,
          color TEXT,
          favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );
        CREATE TABLE lecture_documents (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          container_id INTEGER NOT NULL REFERENCES lecture_containers(id),
          kind TEXT NOT NULL CHECK (kind IN ('pdf', 'blank')),
          title TEXT NOT NULL,
          file_path TEXT,
          sha256 TEXT,
          size_bytes INTEGER,
          blank_pages INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          CHECK ((kind = 'pdf' AND file_path IS NOT NULL AND sha256 IS NOT NULL) OR (kind = 'blank' AND blank_pages >= 1))
        );
        CREATE INDEX idx_lecture_documents_container ON lecture_documents(container_id, updated_at);
        CREATE TABLE lecture_annotations (
          document_id INTEGER PRIMARY KEY REFERENCES lecture_documents(id),
          revision INTEGER NOT NULL CHECK (revision >= 1),
          body TEXT NOT NULL,
          device_id TEXT,
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );
      `);
    },
  },
  {
    version: 29,
    name: 'memory_evidence_refs',
    up(db) {
      db.exec(`
        CREATE TABLE memory_evidence_refs (
          evidence_id TEXT NOT NULL PRIMARY KEY,
          source_domain TEXT NOT NULL CHECK (source_domain != ''),
          source_key TEXT NOT NULL CHECK (source_key != ''),
          locator TEXT NOT NULL DEFAULT '',
          source_version TEXT NOT NULL DEFAULT '',
          content_sha256 TEXT NOT NULL
            CHECK (length(content_sha256) = 64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          UNIQUE (source_domain, source_key, locator, source_version)
        );
      `);
    },
  },
  {
    version: 30,
    name: 'lecture_sessions_capture',
    up(db) {
      // 강의 노트 L1b. Session은 과목(course)에만 생기고 마이크를 누를 때 만든다. 같은 과목·같은 날짜면
      // 이어 붙인다(설계 §6.5). 오디오 파트 하나가 일시정지로 끝나는 recording_span 하나이며
      // session 시간(session_*_ms)과 파일 안 오디오 위치는 따로 둔다(§7.1). 파트는 part_key로 멱등하다.
      db.exec(`
        CREATE TABLE lecture_sessions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          container_id INTEGER NOT NULL REFERENCES lecture_containers(id),
          local_date TEXT NOT NULL CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
          started_at_ms INTEGER NOT NULL,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );
        CREATE INDEX idx_lecture_sessions_container ON lecture_sessions(container_id, local_date, id);
        CREATE TABLE lecture_audio_parts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id INTEGER NOT NULL REFERENCES lecture_sessions(id),
          part_key TEXT NOT NULL,
          runtime_id TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          file_path TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
          session_start_ms INTEGER NOT NULL,
          session_end_ms INTEGER NOT NULL CHECK (session_end_ms >= session_start_ms),
          end_status TEXT NOT NULL CHECK (end_status IN ('paused', 'interrupted')),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          UNIQUE (session_id, part_key)
        );
        CREATE TABLE lecture_session_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id INTEGER NOT NULL REFERENCES lecture_sessions(id),
          event_key TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('document_open', 'page_change')),
          runtime_id TEXT NOT NULL,
          session_t_ms INTEGER NOT NULL,
          document_id INTEGER NOT NULL REFERENCES lecture_documents(id),
          page INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          UNIQUE (session_id, event_key)
        );
      `);
    },
  },
  {
    version: 31,
    name: 'memory_general_fact_storage',
    up(db) {
      // general_fact v1 전용 저장 코어. Owning message는 복사하지 않는다.
      // 시각은 materialization 기록일 뿐 §54.4의 dual-time 계약을 채택하지 않는다.
      db.exec(`
        CREATE TABLE memory_general_fact_candidates (
          candidate_id TEXT NOT NULL PRIMARY KEY,
          subject TEXT NOT NULL CHECK (subject = 'USER'),
          attribute_key TEXT NOT NULL CHECK (attribute_key != ''),
          candidate_json TEXT NOT NULL CHECK (json_valid(candidate_json)),
          evidence_ids_json TEXT NOT NULL CHECK (json_valid(evidence_ids_json)),
          status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMMITTED')),
          pending_reason TEXT,
          proposal_json TEXT CHECK (proposal_json IS NULL OR json_valid(proposal_json)),
          validation_json TEXT CHECK (validation_json IS NULL OR json_valid(validation_json)),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );
        CREATE INDEX idx_general_fact_pending_target
          ON memory_general_fact_candidates(subject, attribute_key, status);

        CREATE TABLE memory_general_fact_states (
          state_id TEXT NOT NULL PRIMARY KEY,
          candidate_id TEXT NOT NULL UNIQUE REFERENCES memory_general_fact_candidates(candidate_id),
          value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 2000),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );

        CREATE TABLE memory_general_fact_transitions (
          transition_id TEXT NOT NULL PRIMARY KEY,
          subject TEXT NOT NULL CHECK (subject = 'USER'),
          attribute_key TEXT NOT NULL CHECK (attribute_key != ''),
          revision INTEGER NOT NULL CHECK (revision >= 1),
          candidate_id TEXT NOT NULL UNIQUE REFERENCES memory_general_fact_candidates(candidate_id),
          previous_state_id TEXT REFERENCES memory_general_fact_states(state_id),
          next_state_id TEXT REFERENCES memory_general_fact_states(state_id),
          transition TEXT NOT NULL CHECK (transition IN ('CREATE', 'SUPERSEDE', 'REVISE', 'INVALIDATE', 'NO_CHANGE')),
          change_class TEXT CHECK (change_class IN (
            'EXPANSION', 'WORLD_UPDATE', 'CORRECTION', 'ADDITIONAL_CONTEXT',
            'CONTRADICTION', 'TEMPORAL_SCOPE_CHANGE', 'INTERPRETATION_REVISION',
            'AMBIGUOUS', 'UNRESOLVED'
          )),
          replay_sha256 TEXT NOT NULL CHECK (length(replay_sha256) = 64),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          UNIQUE (subject, attribute_key, revision),
          CHECK (
            (transition = 'CREATE' AND previous_state_id IS NULL AND next_state_id IS NOT NULL)
            OR (transition IN ('SUPERSEDE', 'REVISE') AND previous_state_id IS NOT NULL
                AND next_state_id IS NOT NULL AND next_state_id != previous_state_id)
            OR (transition = 'INVALIDATE' AND previous_state_id IS NOT NULL AND next_state_id IS NULL)
            OR (transition = 'NO_CHANGE' AND previous_state_id IS NOT NULL
                AND next_state_id IS NOT NULL AND next_state_id = previous_state_id)
          ),
          CHECK (transition = 'CREATE' OR change_class IS NOT NULL),
          CHECK ((transition = 'CREATE' AND change_class IS NULL)
            OR (transition = 'SUPERSEDE' AND change_class = 'WORLD_UPDATE')
            OR (transition IN ('REVISE', 'INVALIDATE') AND change_class = 'CORRECTION')
            OR (transition = 'NO_CHANGE' AND change_class IS NOT NULL))
        );

        CREATE TABLE memory_general_fact_transition_evidence (
          transition_id TEXT NOT NULL REFERENCES memory_general_fact_transitions(transition_id),
          evidence_id TEXT NOT NULL REFERENCES memory_evidence_refs(evidence_id),
          PRIMARY KEY (transition_id, evidence_id)
        );
      `);
    },
  },
  {
    version: 32,
    name: 'memory_general_fact_reviews',
    up(db) {
      // 검토 대상은 주소/hash와 proposal뿐이다. 원문 evidence를 복사하지 않는다.
      db.exec(`
        CREATE TABLE memory_general_fact_reviews (
          review_id TEXT NOT NULL PRIMARY KEY,
          candidate_id TEXT NOT NULL REFERENCES memory_general_fact_candidates(candidate_id),
          replay_sha256 TEXT NOT NULL CHECK (length(replay_sha256) = 64),
          proposal_json TEXT NOT NULL CHECK (json_valid(proposal_json)),
          proposal_sha256 TEXT NOT NULL CHECK (length(proposal_sha256) = 64),
          package_sha256 TEXT NOT NULL CHECK (length(package_sha256) = 64),
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          decision TEXT CHECK (decision IN ('APPROVE', 'HOLD', 'REJECT_PROPOSAL')),
          decision_reason TEXT,
          decided_at INTEGER,
          transition_id TEXT UNIQUE REFERENCES memory_general_fact_transitions(transition_id),
          CHECK (
            (decision IS NULL AND decision_reason IS NULL AND decided_at IS NULL AND transition_id IS NULL)
            OR (decision IS NOT NULL AND decision_reason IS NOT NULL AND decided_at IS NOT NULL
              AND ((decision = 'APPROVE' AND transition_id IS NOT NULL)
                OR (decision IN ('HOLD', 'REJECT_PROPOSAL') AND transition_id IS NULL)))
          )
        );
        CREATE INDEX idx_general_fact_reviews_pending
          ON memory_general_fact_reviews(decision, created_at, review_id);
      `);
    },
  },
  {
    version: 33,
    name: 'lecture_session_markers',
    up(db) {
      // 강의 노트 마커(설계 §6.4). `★ 중요`·`? 나중에 볼 것`은 녹음 중에 남기는 Session 시간축의 북마크다.
      // 시온 질문이 아니며, 남긴 직후 `취소`하면 행을 지운다. marker_key로 같은 요청을 한 번만 받는다.
      db.exec(`
        CREATE TABLE lecture_session_markers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id INTEGER NOT NULL REFERENCES lecture_sessions(id),
          marker_key TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('important', 'later')),
          runtime_id TEXT NOT NULL,
          session_t_ms INTEGER NOT NULL,
          document_id INTEGER REFERENCES lecture_documents(id),
          page INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          UNIQUE (session_id, marker_key)
        );
      `);
    },
  },
  {
    version: 34,
    name: 'lecture_trash',
    up(db) {
      // 강의 노트 `최근 삭제`. 폴더·자료·강의를 지우면 deleted_at만 찍고 목록에서 숨긴다.
      // 30일이 지나면 서버가 실제로 지운다(강의 획은 그때 필기에서 뺀다). 되돌리면 deleted_at을 비운다.
      db.exec(`
        ALTER TABLE lecture_containers ADD COLUMN deleted_at INTEGER;
        ALTER TABLE lecture_documents ADD COLUMN deleted_at INTEGER;
        ALTER TABLE lecture_sessions ADD COLUMN deleted_at INTEGER;
      `);
    },
  },
  {
    version: 35,
    name: 'lecture_handwriting_samples',
    up(db) {
      // 필체 등록(2026-10-01 사용자 결정). 화면에 뜬 문장을 Pencil로 따라 쓴 획과 정답 글을 모아
      // 손글씨 OCR 학습·평가에 쓴다. 획은 쓴 칸 폭 = 1인 좌표이고 aspect는 칸의 높이/폭이다.
      // 공들여 모은 데이터라 백업되는 DB에 둔다.
      db.exec(`
        CREATE TABLE lecture_handwriting_samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          prompt_id TEXT NOT NULL,
          label TEXT NOT NULL,
          strokes TEXT NOT NULL,
          aspect REAL NOT NULL,
          device_id TEXT,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );
        CREATE INDEX idx_lecture_handwriting_prompt ON lecture_handwriting_samples(prompt_id);
      `);
    },
  },
  {
    version: 36,
    name: 'lecture_sticky_qa',
    up(db) {
      // 강의 노트 포스트잇 시온 Q&A(설계 §6.6, L3b). 포스트잇 자체(위치·메모 획)는 자료 필기가 갖고, 여기는
      // 대화(chain)·질문(turn)·시도(attempt)와 지운 포스트잇 표시(tombstone)만 갖는다. sticky_id는 필기 쪽 ID다.
      // turn의 근거 이미지 사본은 파일로 두고 경로 목록(evidence)만 적는다. 같은 client_request_id는 한 번만 처리한다.
      // 질문은 손글씨(stroke_ids + 질문 이미지)나 타이핑(typed_text) 중 하나다.
      db.exec(`
        CREATE TABLE lecture_qa_chains (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          document_id INTEGER NOT NULL,
          sticky_id TEXT NOT NULL,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );
        CREATE INDEX idx_lecture_qa_chains_sticky ON lecture_qa_chains(sticky_id);
        CREATE TABLE lecture_qa_turns (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_request_id TEXT NOT NULL UNIQUE,
          document_id INTEGER NOT NULL,
          sticky_id TEXT NOT NULL,
          chain_id INTEGER REFERENCES lecture_qa_chains(id),
          stroke_ids TEXT NOT NULL,
          typed_text TEXT,
          ink_bottom REAL NOT NULL,
          evidence TEXT NOT NULL,
          route TEXT,
          question_text TEXT,
          answer_text TEXT,
          status TEXT NOT NULL CHECK (status IN ('pending','answered','needs_route','memo','failed','unknown')),
          error TEXT,
          read_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );
        CREATE INDEX idx_lecture_qa_turns_document ON lecture_qa_turns(document_id);
        CREATE INDEX idx_lecture_qa_turns_sticky ON lecture_qa_turns(sticky_id);
        CREATE TABLE lecture_qa_attempts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          turn_id INTEGER NOT NULL REFERENCES lecture_qa_turns(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK (status IN ('in_flight','succeeded','failed','result_unknown')),
          model TEXT,
          forced_route TEXT,
          error_code TEXT,
          started_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          finished_at INTEGER
        );
        CREATE INDEX idx_lecture_qa_attempts_turn ON lecture_qa_attempts(turn_id);
        CREATE TABLE lecture_qa_sticky_tombstones (
          sticky_id TEXT PRIMARY KEY,
          document_id INTEGER NOT NULL,
          deleted_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        );
      `);
    },
  },
  {
    version: 37,
    name: 'reels_candidates',
    up(db) {
      // XION Reels 1단계(설계 v0.2 3장): 후보 카드와 그 알림. 배치는 KST 날짜 하루 하나이고 batch_id가 그 날짜다.
      // reels_runs는 "그날 호출은 한 번"의 정본이다 — 호출 전에 행을 먼저 넣어 실패·재시작에도 재시도가 폭주하지 않는다.
      db.exec(`
        CREATE TABLE reels_candidates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          batch_id TEXT NOT NULL CHECK (batch_id GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
          position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 3),
          title TEXT NOT NULL,
          source_url TEXT NOT NULL,
          published_at TEXT NOT NULL,
          collected_at INTEGER NOT NULL,
          why TEXT NOT NULL,
          concept TEXT NOT NULL,
          bridge TEXT NOT NULL,
          template TEXT NOT NULL,
          hook_paradox TEXT NOT NULL,
          hook_term TEXT NOT NULL,
          hook_subtitle TEXT NOT NULL,
          risk TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'candidate'
            CHECK (status IN ('candidate', 'selected', 'dropped', 'held')),
          created_at INTEGER NOT NULL,
          decided_at INTEGER,
          UNIQUE (batch_id, position)
        );
        CREATE TABLE reels_runs (
          day TEXT PRIMARY KEY,
          outcome TEXT NOT NULL CHECK (outcome IN ('started', 'ok', 'failed')),
          error_code TEXT CHECK (error_code IS NULL OR length(error_code) <= 80),
          created_at INTEGER NOT NULL,
          finished_at INTEGER
        );
        CREATE TABLE reels_push_deliveries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          batch_id TEXT NOT NULL,
          subscription_id INTEGER NOT NULL REFERENCES assistant_push_subscriptions(id),
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'sending', 'retry', 'accepted', 'failed', 'expired', 'skipped'
            )),
          attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
          next_attempt_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          lease_until INTEGER,
          last_attempt_at INTEGER,
          last_http_status INTEGER,
          last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) <= 80),
          accepted_at INTEGER,
          created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
          UNIQUE (batch_id, subscription_id),
          CHECK (expires_at >= created_at),
          CHECK (
            (status = 'sending' AND lease_until IS NOT NULL) OR
            (status != 'sending' AND lease_until IS NULL)
          )
        );
        CREATE INDEX idx_reels_push_deliveries_due
          ON reels_push_deliveries(status, next_attempt_at);
      `);
    },
  },
  {
    version: 38,
    name: 'reels_run_retries',
    up(db) {
      // 2026-10-03 08:14 claude가 4초 만에 실패했는데 이유가 남지 않았고 그날은 끝이었다.
      // 실패하면 그날 1시간 간격으로 최대 3번까지 다시 하고(lib/reels/store.js), CLI가 돌려준 짧은 오류 문구를 남긴다.
      // 기본값 3 = 이 마이그레이션 전부터 있던 행은 재시도를 다 쓴 것으로 본다(사용자 결정: 그날 후보는 받지 않는다).
      db.exec(`
        ALTER TABLE reels_runs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 3 CHECK (attempts BETWEEN 1 AND 3);
        ALTER TABLE reels_runs ADD COLUMN error_detail TEXT CHECK (error_detail IS NULL OR length(error_detail) <= 200);
      `);
    },
  },
  {
    version: 39,
    name: 'reels_episodes',
    up(db) {
      // XION Reels 2b(설계 v0.2 7장 "2단계 실행"): 선택된 후보 한 편의 제작 기록. 후보 하나에 편은 하나이고(UNIQUE),
      // 실패하면 같은 행을 attempts만 올려 다시 쓴다. 푸시 표는 편 알림도 받도록 kind를 더한다 —
      // 기존 행은 'candidates', 편 알림은 batch_id 칸에 편 id를 문자열로 넣는다(UNIQUE가 같은 편 중복을 막는다).
      db.exec(`
        CREATE TABLE reels_episodes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          candidate_id INTEGER NOT NULL UNIQUE REFERENCES reels_candidates(id),
          episode_dir TEXT NOT NULL,
          work_dir TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'producing'
            CHECK (status IN ('producing', 'ready', 'failed', 'approved', 'discarded')),
          attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 3),
          error_code TEXT CHECK (error_code IS NULL OR length(error_code) <= 80),
          error_detail TEXT CHECK (error_detail IS NULL OR length(error_detail) <= 200),
          record_json TEXT,
          claims_json TEXT,
          caption TEXT,
          video_path TEXT,
          cover_path TEXT,
          created_at INTEGER NOT NULL,
          finished_at INTEGER,
          decided_at INTEGER
        );
        ALTER TABLE reels_push_deliveries
          ADD COLUMN kind TEXT NOT NULL DEFAULT 'candidates' CHECK (kind IN ('candidates', 'episode'));
      `);
    },
  },
  {
    version: 40,
    name: 'reels_episode_revisions',
    up(db) {
      // 검토 2의 사람 의견 → 바로 수정. 수정 중은 새 status가 아니라 producing + revision_note(CHECK를 다시 만들지 않는다).
      // revisions_json은 수정 기록(오래된 순)이다.
      db.exec(`
        ALTER TABLE reels_episodes ADD COLUMN revision_note TEXT CHECK (revision_note IS NULL OR length(revision_note) <= 1000);
        ALTER TABLE reels_episodes ADD COLUMN revisions_json TEXT;
      `);
    },
  },
  {
    version: 41,
    name: 'reels_uploads',
    up(db) {
      // 승인된 편의 플랫폼별 업로드 한 건. 편·플랫폼마다 한 행이고(UNIQUE) 실패하면 같은 행을 attempts만 올려 다시 쓴다.
      // 토큰·비밀값·원문 응답은 어느 칸에도 넣지 않는다 — error_code·error_detail은 짧은 이유뿐이다.
      db.exec(`
        CREATE TABLE reels_uploads (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          episode_id INTEGER NOT NULL REFERENCES reels_episodes(id),
          platform TEXT NOT NULL CHECK (platform IN ('youtube', 'instagram')),
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'uploading', 'done', 'failed')),
          attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
          remote_id TEXT,
          error_code TEXT CHECK (error_code IS NULL OR length(error_code) <= 80),
          error_detail TEXT CHECK (error_detail IS NULL OR length(error_detail) <= 200),
          created_at INTEGER NOT NULL,
          finished_at INTEGER,
          UNIQUE (episode_id, platform)
        );
      `);
    },
  },
  {
    version: 42,
    name: 'reels_candidate_everyday_door',
    up(db) {
      // 후보 카드 필드 하나 추가: 일상의 문(시청자가 겪어본 순간 한 줄). 기존 행은 빈 문자열이고 화면·대본 단계는 빈 칸을 건너뛴다.
      addColumnIfMissing(db, 'reels_candidates', 'everyday_door', "TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 43,
    name: 'card_news_pipeline',
    up(db) {
      db.exec(`
        CREATE TABLE cards_runs(day TEXT PRIMARY KEY,outcome TEXT NOT NULL CHECK(outcome IN ('started','ok','failed')),
          attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 3),shortage_reason TEXT,error_code TEXT,created_at INTEGER NOT NULL,finished_at INTEGER);
        CREATE TABLE cards_candidates(id INTEGER PRIMARY KEY AUTOINCREMENT,batch_id TEXT NOT NULL REFERENCES cards_runs(day),
          position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 3),data_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','held','selected','dropped')),created_at INTEGER NOT NULL,UNIQUE(batch_id,position));
        CREATE TABLE cards_jobs(id INTEGER PRIMARY KEY AUTOINCREMENT,candidate_id INTEGER NOT NULL UNIQUE REFERENCES cards_candidates(id),
          status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','producing','ready','failed','blocked','approved','discarded')),
          attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),date TEXT,work_dir TEXT,out_dir TEXT,stage TEXT,
          record_json TEXT,error_code TEXT,created_at INTEGER NOT NULL,finished_at INTEGER,decided_at INTEGER,
          publish_status TEXT CHECK(publish_status IN ('pending','uploading','done','failed','unknown')),remote_url TEXT,publish_error TEXT);
        CREATE TABLE cards_push_deliveries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,batch_id TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'candidates' CHECK(kind IN ('candidates','episode')),
          subscription_id INTEGER NOT NULL REFERENCES assistant_push_subscriptions(id),status TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending','sending','retry','accepted','failed','skipped','expired')),attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count>=0),
          next_attempt_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,lease_until INTEGER,last_attempt_at INTEGER,last_http_status INTEGER,last_error_code TEXT,
          created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,accepted_at INTEGER,
          UNIQUE(batch_id,subscription_id));
        CREATE INDEX idx_cards_push_due ON cards_push_deliveries(status,next_attempt_at);
      `);
    },
  },

  {
    version: 44,
    name: 'mail_reply_attempts',
    up(db) {
      db.exec(`
        CREATE TABLE mail_reply_attempts (
          request_id TEXT PRIMARY KEY,
          request_sha256 TEXT NOT NULL,
          mail_message_id INTEGER NOT NULL,
          account_id INTEGER NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'failed', 'unknown')),
          error_code TEXT,
          provider_message_id TEXT,
          created_at INTEGER NOT NULL DEFAULT (unixepoch()),
          finished_at INTEGER
        );
      `);
    },
  },
  {
    version: 45,
    name: 'mail_client_cache',
    up(db) {
      db.exec(`
        CREATE TABLE mail_client_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id INTEGER NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
          location_key TEXT NOT NULL,
          proof_key TEXT NOT NULL,
          locator_json TEXT NOT NULL,
          metadata_json TEXT NOT NULL,
          fetched_at INTEGER NOT NULL,
          agent_message_id INTEGER UNIQUE REFERENCES mail_messages(id) ON DELETE SET NULL,
          UNIQUE (account_id, location_key, proof_key)
        );
        CREATE TABLE mail_client_cache (
          account_id INTEGER NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
          cache_key TEXT NOT NULL,
          observation_json TEXT NOT NULL,
          fetched_at INTEGER NOT NULL,
          PRIMARY KEY (account_id, cache_key)
        );
      `);
    },
  },
  {
    version: 46,
    name: 'mail_client_action_receipts',
    up(db) {
      db.exec(`
        CREATE TABLE mail_client_action_receipts (
          request_id TEXT NOT NULL,
          message_id INTEGER NOT NULL,
          request_sha256 TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('confirmed', 'failed', 'unknown')),
          provider_code TEXT NOT NULL,
          created_at INTEGER NOT NULL DEFAULT (unixepoch()),
          finished_at INTEGER,
          PRIMARY KEY (request_id, message_id)
        );
        CREATE TABLE mail_client_read_overrides (
          account_id INTEGER NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
          mailbox_key TEXT NOT NULL,
          message_key TEXT NOT NULL,
          content_key TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('unread', 'read')),
          PRIMARY KEY (account_id, mailbox_key, message_key, content_key)
        );
      `);
    },
  },
  {
    version: 47,
    name: 'mail_client_compose_receipts',
    up(db) {
      db.exec(`
        CREATE TABLE mail_client_compose_receipts (
          request_id TEXT PRIMARY KEY,
          account_id INTEGER NOT NULL,
          operation TEXT NOT NULL CHECK (operation IN ('save', 'send')),
          request_sha256 TEXT NOT NULL,
          draft_id TEXT,
          draft_version TEXT,
          original_id INTEGER,
          state TEXT NOT NULL CHECK (state IN ('pending', 'saved', 'conflict', 'sent', 'failed', 'unknown')),
          result_json TEXT,
          created_at INTEGER NOT NULL DEFAULT (unixepoch()),
          finished_at INTEGER
        );
        CREATE UNIQUE INDEX mail_client_compose_draft_send
          ON mail_client_compose_receipts (account_id, draft_id, draft_version)
          WHERE operation = 'send' AND state IN ('pending', 'sent', 'unknown') AND draft_id IS NOT NULL;
      `);
    },
  },
  {
    version: 48,
    name: 'mail_workspace_smart',
    up(db) {
      db.exec(`
        CREATE TABLE mail_workspace_sources (
          client_message_id INTEGER PRIMARY KEY REFERENCES mail_client_messages(id) ON DELETE CASCADE,
          source_sha256 TEXT NOT NULL CHECK(length(source_sha256) = 64),
          verified_at INTEGER NOT NULL,
          error_code TEXT
        );
        CREATE TABLE mail_workspace_analysis_jobs (
          id INTEGER PRIMARY KEY,
          account_id INTEGER NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
          client_message_id INTEGER NOT NULL REFERENCES mail_client_messages(id) ON DELETE CASCADE,
          source_sha256 TEXT NOT NULL CHECK(length(source_sha256) = 64),
          kind TEXT NOT NULL CHECK(kind IN ('classification', 'calendar')),
          state TEXT NOT NULL CHECK(state IN ('pending', 'analyzing', 'done', 'failed', 'skipped')),
          attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 3),
          next_attempt_at INTEGER NOT NULL,
          lease_until INTEGER,
          error_code TEXT,
          result_json TEXT,
          incomplete_reason TEXT,
          analyzer_model TEXT,
          analyzer_prompt_version TEXT,
          analyzed_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          agent_message_id INTEGER REFERENCES mail_messages(id) ON DELETE SET NULL,
          CHECK((state = 'analyzing') = (lease_until IS NOT NULL)),
          CHECK(result_json IS NULL OR (kind = 'classification' AND state = 'done' AND json_valid(result_json))),
          UNIQUE(client_message_id, source_sha256, kind)
        );
        CREATE INDEX idx_mail_workspace_jobs_ready
          ON mail_workspace_analysis_jobs(state, next_attempt_at, id);
        CREATE INDEX idx_mail_workspace_jobs_lease
          ON mail_workspace_analysis_jobs(state, lease_until);
        CREATE TABLE mail_workspace_calendar_events (
          id INTEGER PRIMARY KEY,
          analysis_job_id INTEGER NOT NULL REFERENCES mail_workspace_analysis_jobs(id) ON DELETE CASCADE,
          event_index INTEGER NOT NULL CHECK(event_index BETWEEN 0 AND 9),
          event_kind TEXT NOT NULL CHECK(event_kind IN ('personal', 'official', 'deadline', 'unknown')),
          title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
          original_date_text TEXT NOT NULL,
          evidence_excerpt TEXT NOT NULL CHECK(length(evidence_excerpt) BETWEEN 1 AND 280),
          evidence_hash TEXT NOT NULL CHECK(length(evidence_hash) = 64),
          start_kind TEXT CHECK(start_kind IN ('date', 'datetime')),
          start_date TEXT,
          start_at INTEGER,
          end_kind TEXT CHECK(end_kind IN ('date', 'datetime')),
          end_date TEXT,
          end_at INTEGER,
          date_provenance TEXT NOT NULL CHECK(date_provenance IN ('explicit', 'inferred', 'unresolved')),
          reference_kst_date TEXT NOT NULL,
          inferred_year INTEGER,
          inference_reason TEXT NOT NULL,
          confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
          resolution_state TEXT NOT NULL CHECK(resolution_state IN ('resolved', 'unresolved')),
          end_provenance TEXT CHECK(end_provenance IN ('explicit', 'inferred', 'unresolved')),
          original_end_text TEXT,
          CHECK((start_date IS NULL) = (resolution_state = 'unresolved')),
          CHECK((start_kind IS NULL) = (start_date IS NULL)),
          CHECK((end_kind IS NULL) = (end_date IS NULL)),
          CHECK((start_at IS NOT NULL) = (start_kind = 'datetime') OR start_kind IS NULL AND start_at IS NULL),
          CHECK((end_at IS NOT NULL) = (end_kind = 'datetime') OR end_kind IS NULL AND end_at IS NULL),
          UNIQUE(analysis_job_id, event_index)
        );
        CREATE INDEX idx_mail_workspace_events_date ON mail_workspace_calendar_events(start_date, id);
        CREATE INDEX idx_mail_client_messages_received ON mail_client_messages(
          CAST(json_extract(metadata_json, '$.receivedAt') AS INTEGER) DESC, account_id, id
        );
      `);
    },
  },
  {
    version: 49,
    name: 'mail_client_contacts',
    up(db) {
      db.exec(`
        CREATE TABLE mail_client_contacts (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL,
          email_key TEXT NOT NULL UNIQUE,
          organization TEXT NOT NULL,
          source TEXT NOT NULL CHECK (source = 'csv'),
          created_at INTEGER NOT NULL DEFAULT (unixepoch())
        );
      `);
    },
  },
  {
    version: 50,
    name: 'ledger_imports',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_imports (
          id INTEGER PRIMARY KEY,
          source TEXT NOT NULL CHECK (source IN ('toss', 'banksalad')),
          xlsx_sha256 TEXT NOT NULL CHECK (length(xlsx_sha256) = 64),
          account TEXT,
          period_start TEXT,
          period_end TEXT,
          imported_at INTEGER NOT NULL DEFAULT (unixepoch()),
          UNIQUE(source, xlsx_sha256)
        );
        CREATE TABLE ledger_source_rows (
          import_id INTEGER NOT NULL REFERENCES ledger_imports(id),
          sheet TEXT NOT NULL,
          row_number INTEGER NOT NULL CHECK (row_number > 0),
          kind TEXT NOT NULL CHECK (kind IN ('transaction', 'metadata', 'header', 'snapshot')),
          occurred_kst TEXT,
          description TEXT,
          transaction_type TEXT,
          institution TEXT,
          counterparty_account TEXT,
          amount INTEGER CHECK (amount IS NULL OR typeof(amount) = 'integer'),
          balance INTEGER CHECK (balance IS NULL OR typeof(balance) = 'integer'),
          memo TEXT,
          category TEXT,
          subcategory TEXT,
          currency TEXT,
          payment_method TEXT,
          raw_json TEXT NOT NULL CHECK (json_valid(raw_json)),
          PRIMARY KEY (import_id, sheet, row_number),
          CHECK (kind <> 'transaction' OR
            (occurred_kst IS NOT NULL AND amount IS NOT NULL AND transaction_type IS NOT NULL))
        );
      `);
    },
  },
  {
    version: 51,
    name: 'ledger_month_sources',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_accounts (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) > 0),
          kind TEXT NOT NULL CHECK (kind IN ('account', 'credit', 'debit', 'other'))
        );
        CREATE TABLE ledger_account_aliases (
          source TEXT NOT NULL CHECK (source IN ('toss', 'banksalad')),
          alias TEXT NOT NULL CHECK (length(trim(alias)) > 0),
          account_id INTEGER NOT NULL REFERENCES ledger_accounts(id),
          method TEXT NOT NULL CHECK (method IN ('account', 'credit', 'debit', 'other')),
          PRIMARY KEY (source, alias)
        );
        CREATE TABLE ledger_month_sources (
          month TEXT NOT NULL,
          source TEXT NOT NULL CHECK (source IN ('toss', 'banksalad')),
          scope TEXT NOT NULL,
          import_id INTEGER NOT NULL REFERENCES ledger_imports(id),
          start TEXT NOT NULL,
          end TEXT NOT NULL CHECK (end >= start),
          CHECK ((source = 'banksalad' AND scope = '') OR (source = 'toss' AND scope <> '')),
          PRIMARY KEY (month, source, scope)
        );
      `);
    },
  },
  {
    version: 52,
    name: 'ledger_economic_type',
    up(db) {
      db.exec(`
        ALTER TABLE ledger_accounts ADD COLUMN economic_type TEXT NOT NULL DEFAULT 'unknown'
          CHECK (economic_type IN ('money', 'wallet', 'points', 'unknown'));
        UPDATE ledger_accounts SET economic_type='money' WHERE kind IN ('account', 'credit');
      `);
    },
  },
  {
    version: 53,
    name: 'ledger_mail_history',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_mail_scans (
          account_id INTEGER NOT NULL,
          source TEXT NOT NULL CHECK(source IN ('toss','banksalad')),
          checked_at INTEGER NOT NULL,
          failure TEXT,
          PRIMARY KEY (account_id, source)
        );
        CREATE TABLE ledger_mail_history (
          id INTEGER PRIMARY KEY,
          account_id INTEGER NOT NULL,
          client_id INTEGER NOT NULL,
          source TEXT NOT NULL CHECK(source IN ('toss','banksalad')),
          received_at INTEGER NOT NULL,
          message_sha256 TEXT,
          attachment_sha256 TEXT,
          authenticated INTEGER NOT NULL DEFAULT 0,
          import_id INTEGER REFERENCES ledger_imports(id),
          period_start TEXT,
          period_end TEXT,
          period_source TEXT,
          status TEXT NOT NULL CHECK(status IN ('retry','failed','review','pending','selected','duplicate','excluded')),
          reason TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
          UNIQUE(account_id, client_id)
        );
      `);
    },
  },
  {
    version: 54,
    name: 'ledger_asset_snapshots',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_asset_snapshots (
          import_id INTEGER PRIMARY KEY REFERENCES ledger_imports(id),
          result_json TEXT CHECK(json_valid(result_json)),
          failure TEXT,
          CHECK ((result_json IS NULL) <> (failure IS NULL))
        );
        CREATE TABLE ledger_asset_issues (
          import_id INTEGER NOT NULL REFERENCES ledger_imports(id),
          issued_kst TEXT NOT NULL,
          origin TEXT NOT NULL CHECK(origin IN ('mail','manual')),
          PRIMARY KEY(import_id, issued_kst)
        );
        CREATE INDEX ledger_asset_time ON ledger_asset_issues(issued_kst);
      `);
    },
  },
  {
    version: 55,
    name: 'ledger_managed_assets',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_managed_assets (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL UNIQUE CHECK(length(trim(name)) > 0),
          mode TEXT NOT NULL CHECK(mode IN ('manual_balance','transaction_tracked'))
        );
        CREATE TABLE ledger_asset_records (
          id INTEGER PRIMARY KEY,
          asset_id INTEGER NOT NULL REFERENCES ledger_managed_assets(id),
          kind TEXT NOT NULL CHECK(kind IN ('balance','deposit','withdrawal','check')),
          at_kst TEXT NOT NULL,
          amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount BETWEEN 0 AND 9007199254740991),
          entry_key TEXT NOT NULL DEFAULT '',
          CHECK(kind IN ('deposit','withdrawal') OR entry_key=''),
          UNIQUE(asset_id, kind, at_kst, entry_key)
        );
        CREATE TABLE ledger_asset_rules (
          id INTEGER PRIMARY KEY,
          asset_id INTEGER NOT NULL REFERENCES ledger_managed_assets(id),
          field TEXT NOT NULL CHECK(field IN ('account','description')),
          value TEXT NOT NULL CHECK(length(trim(value)) > 0),
          UNIQUE(asset_id, field, value)
        );
      `);
    },
  },
  {
    version: 56,
    name: 'ledger_account_inclusion',
    up(db) {
      db.exec(`
        ALTER TABLE ledger_accounts ADD COLUMN included INTEGER NOT NULL DEFAULT 1 CHECK(included IN (0,1));
        CREATE TABLE ledger_snapshot_links (
          id INTEGER PRIMARY KEY,
          account_id INTEGER NOT NULL REFERENCES ledger_accounts(id),
          side TEXT NOT NULL CHECK(side IN ('asset','liability')),
          product TEXT NOT NULL CHECK(length(trim(product)) > 0),
          institution TEXT NOT NULL DEFAULT '',
          type TEXT NOT NULL DEFAULT '',
          scope TEXT NOT NULL CHECK(scope IN ('one','all')),
          UNIQUE(account_id, side, product, institution, type)
        );
      `);
    },
  },
  {
    version: 57,
    name: 'ledger_snapshot_absences',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_snapshot_absences (
          account_id INTEGER NOT NULL REFERENCES ledger_accounts(id),
          import_id INTEGER NOT NULL REFERENCES ledger_asset_snapshots(import_id),
          PRIMARY KEY(account_id, import_id)
        );
      `);
    },
  },
  {
    version: 58,
    name: 'ledger_decisions',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_decisions (
          id INTEGER NOT NULL,
          revision INTEGER NOT NULL,
          month TEXT NOT NULL,
          action TEXT NOT NULL CHECK(action IN ('create','change','cancel')),
          kind TEXT NOT NULL CHECK(kind IN ('classify','link')),
          target TEXT NOT NULL CHECK(json_valid(target)),
          partner TEXT CHECK(partner IS NULL OR json_valid(partner)),
          classification TEXT NOT NULL,
          category TEXT,
          note TEXT,
          recorded_at INTEGER NOT NULL DEFAULT (unixepoch()),
          PRIMARY KEY(id, revision)
        );
        CREATE INDEX ledger_decisions_month ON ledger_decisions(month, id, revision);
      `);
    },
  },
  {
    version: 59,
    name: 'ledger_notifications',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_notification_credentials (
          id INTEGER PRIMARY KEY,
          token_sha256 TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL DEFAULT (unixepoch()),
          revoked_at INTEGER
        );
        CREATE TABLE ledger_notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT UNIQUE,
          legacy_key TEXT UNIQUE,
          source TEXT NOT NULL CHECK(source IN ('shortcut','legacy_import')),
          payload TEXT NOT NULL CHECK(json_valid(payload)),
          input_sha256 TEXT NOT NULL,
          server_received_at INTEGER NOT NULL,
          retention TEXT NOT NULL CHECK(retention IN ('permanent','temporary')),
          expires_at INTEGER,
          CHECK ((event_id IS NULL) <> (legacy_key IS NULL)),
          CHECK (event_id IS NOT NULL OR source = 'legacy_import'),
          CHECK ((retention = 'temporary') = (expires_at IS NOT NULL))
        );
        CREATE INDEX ledger_notifications_expiry ON ledger_notifications(expires_at)
          WHERE expires_at IS NOT NULL;
      `);
    },
  },
  {
    version: 60,
    name: 'ledger_notification_decisions',
    up(db) {
      // AUTOINCREMENT notification IDs are never reused. Keep history through expiry.
      db.exec(`
        CREATE TABLE ledger_notification_decisions (
          id INTEGER NOT NULL,
          revision INTEGER NOT NULL CHECK(revision > 0),
          notification_id INTEGER NOT NULL,
          role TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('approve','link','reject')),
          action TEXT NOT NULL CHECK(action IN ('create','change','cancel')),
          target TEXT NOT NULL CHECK(json_valid(target)),
          recorded_at INTEGER NOT NULL,
          PRIMARY KEY(id, revision)
        );
        CREATE INDEX ledger_notification_decisions_source
          ON ledger_notification_decisions(notification_id, role, id, revision);
      `);
    },
  },
  {
    version: 61,
    name: 'ledger_budget_events',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_budget_events (
          id INTEGER PRIMARY KEY,
          recorded_at INTEGER NOT NULL,
          month TEXT NOT NULL,
          action TEXT NOT NULL CHECK(action IN ('set','cancel','transfer')),
          scope TEXT CHECK(scope IN ('default','override')),
          category TEXT,
          mode TEXT CHECK(mode IN ('manual','calculated')),
          amount INTEGER CHECK(amount >= 0),
          expected_income INTEGER CHECK(expected_income >= 0),
          savings_goal INTEGER CHECK(savings_goal >= 0),
          destination TEXT,
          request_id TEXT UNIQUE,
          CHECK((action='transfer') = (scope IS NULL)),
          CHECK((action='transfer') = (request_id IS NOT NULL)),
          CHECK((action='set') = (mode IS NOT NULL)),
          CHECK(action <> 'transfer' OR (category IS NOT NULL AND destination IS NOT NULL
            AND category <> destination AND amount IS NOT NULL AND amount > 0))
        );
        CREATE INDEX ledger_budget_time ON ledger_budget_events(recorded_at, id);
      `);
    },
  },
  {
    version: 62,
    name: 'ledger_recurring_events',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_recurring_events (
          id INTEGER PRIMARY KEY,
          recurring_id INTEGER NOT NULL CHECK(recurring_id > 0),
          month TEXT NOT NULL,
          action TEXT NOT NULL CHECK(action IN ('set','end','override','skip','link','unlink')),
          data TEXT NOT NULL CHECK(json_valid(data)),
          recorded_at INTEGER NOT NULL
        );
        CREATE INDEX ledger_recurring_time ON ledger_recurring_events(recorded_at, id);
      `);
    },
  },
  {
    version: 63,
    name: 'ledger_recurring_decisions',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_recurring_decisions (
          id INTEGER PRIMARY KEY,
          recommendation_id TEXT NOT NULL,
          pattern_key TEXT NOT NULL,
          first_day INTEGER NOT NULL CHECK(first_day BETWEEN 1 AND 31),
          last_day INTEGER NOT NULL CHECK(last_day BETWEEN first_day AND 31),
          action TEXT NOT NULL CHECK(action IN ('approve','reject','restore')),
          recurring_id INTEGER,
          recorded_at INTEGER NOT NULL,
          CHECK((action='approve') = (recurring_id IS NOT NULL))
        );
        CREATE INDEX ledger_recurring_decision_time ON ledger_recurring_decisions(recorded_at,id);
      `);
    },
  },
  {
    version: 64,
    name: 'ledger_goals',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_goal_events (
          id INTEGER PRIMARY KEY,
          goal_id INTEGER NOT NULL,
          month TEXT NOT NULL,
          action TEXT NOT NULL CHECK(action IN ('set','close','checkpoint')),
          data TEXT NOT NULL CHECK(json_valid(data)),
          recorded_at INTEGER NOT NULL
        );
        CREATE INDEX ledger_goal_history ON ledger_goal_events(goal_id, recorded_at, id);
        CREATE TABLE ledger_goal_inputs (
          id INTEGER PRIMARY KEY CHECK(id=1),
          changed_at INTEGER NOT NULL
        );
        INSERT INTO ledger_goal_inputs VALUES (1,round(unixepoch('subsec')*1000));
      `);
      // These inputs have no complete as-of history. Invalidate reconstruction
      // after a change without copying transactions or changing their contracts.
      for (const table of ['managed_assets','asset_records','asset_rules','asset_issues','asset_snapshots',
        'accounts','account_aliases','snapshot_links','snapshot_absences','month_sources','decisions']) {
        for (const op of ['INSERT','UPDATE','DELETE']) {
          db.exec(`CREATE TRIGGER ledger_goal_${table}_${op} AFTER ${op} ON ledger_${table}
            BEGIN
              UPDATE ledger_goal_inputs SET changed_at=max(changed_at,round(unixepoch('subsec')*1000));
            END`);
        }
      }
    },
  },
  {
    version: 65,
    name: 'ledger_refreshes',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_refreshes (
          import_id INTEGER NOT NULL REFERENCES ledger_imports(id),
          month TEXT NOT NULL,
          start TEXT NOT NULL,
          end TEXT NOT NULL CHECK(end >= start),
          anchor INTEGER NOT NULL CHECK(anchor IN (0,1)),
          contributes INTEGER NOT NULL CHECK(contributes IN (0,1)),
          active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
          recorded_at INTEGER NOT NULL,
          result TEXT NOT NULL CHECK(json_valid(result)),
          PRIMARY KEY(import_id, month)
        );
        CREATE INDEX ledger_refresh_month ON ledger_refreshes(month, active, recorded_at);
        CREATE TRIGGER ledger_goal_refresh AFTER INSERT ON ledger_refreshes
          WHEN NEW.anchor=0 AND NEW.contributes=1
          BEGIN
            UPDATE ledger_goal_inputs SET changed_at=max(changed_at,NEW.recorded_at);
          END;
      `);
    },
  },
  {
    version: 66,
    name: 'ledger_mail_reads',
    up(db) {
      db.exec(`
        ALTER TABLE ledger_mail_history ADD COLUMN read_state TEXT
          CHECK(read_state IN ('eligible','pending','confirmed','preserved','blocked'));
        ALTER TABLE ledger_mail_history ADD COLUMN read_request TEXT;
        CREATE INDEX ledger_mail_pending_reads ON ledger_mail_history(account_id) WHERE read_state='pending';
      `);
    },
  },
  {
    version: 67,
    name: 'ledger_mail_read_activation',
    up(db) {
      db.exec(`
        CREATE TABLE ledger_mail_read_activation (
          account_id INTEGER PRIMARY KEY,
          activated_at INTEGER NOT NULL CHECK(activated_at > 0)
        );
      `);
    },
  },
];

function runDatabaseMigrations(db) {
  if (!db?.prepare || typeof db.transaction !== 'function') {
    throw new TypeError('SQLite DB 연결이 필요합니다.');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    )
  `);

  const appliedRows = db.prepare(`
    SELECT version, name
    FROM schema_version
    ORDER BY version ASC
  `).all();
  const appliedVersions = new Set(appliedRows.map(row => row.version));
  const highestVersion = appliedRows.at(-1)?.version || 0;
  if (highestVersion > LATEST_SCHEMA_VERSION) {
    throw new Error(`지원하지 않는 DB schema version입니다: ${highestVersion}`);
  }
  for (let version = 1; version <= highestVersion; version += 1) {
    if (!appliedVersions.has(version)) {
      throw new Error(`DB schema version 기록이 연속적이지 않습니다: ${version}`);
    }
  }

  const insertVersion = db.prepare(`
    INSERT INTO schema_version (version, name)
    VALUES (?, ?)
  `);
  const applied = [];
  for (const migration of migrations) {
    if (migration.version <= highestVersion) continue;
    // 부모 표를 다시 만드는 migration은 자기 트랜잭션을 직접 연다. SQLite에서 부모
    // 재작성은 `PRAGMA foreign_keys=OFF`를 요구하는데 그 pragma는 트랜잭션 안에서
    // 무시되기 때문이다. 원자성은 그 migration이 BEGIN/COMMIT으로 직접 지키고,
    // 여기서는 버전 기록만 뒤이어 남긴다. 중간에 죽으면 다음 기동에서 다시 도는데,
    // 그런 migration은 이미 적용된 DB에서 아무 일도 하지 않아야 한다.
    if (migration.ownsTransaction) {
      migration.up(db);
      insertVersion.run(migration.version, migration.name);
    } else {
      db.transaction(() => {
        migration.up(db);
        insertVersion.run(migration.version, migration.name);
      })();
    }
    applied.push({ version: migration.version, name: migration.name });
  }

  return {
    currentVersion: applied.at(-1)?.version || highestVersion,
    applied,
  };
}

module.exports = {
  LATEST_SCHEMA_VERSION,
  // 표 재작성 migration은 "어디까지 올린 DB"에서 시작해야 검증할 수 있다. 테스트가
  // 중간 버전을 만들 수 있게 배열을 연다.
  migrations,
  runDatabaseMigrations,
};
