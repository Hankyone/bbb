CREATE TABLE `environment_variables` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` text,
	`name` text NOT NULL,
	`ciphertext` text NOT NULL,
	`encryption_version` integer NOT NULL,
	`note` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `environment_variables_global_name` ON `environment_variables` (`name`) WHERE "environment_variables"."project_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `environment_variables_project_name` ON `environment_variables` (`project_id`,`name`) WHERE "environment_variables"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `project_attachment_backfills` (
	`project_id` text PRIMARY KEY NOT NULL,
	`phase` text NOT NULL,
	`thread_cursor` text NOT NULL,
	`input_cursor` integer NOT NULL,
	`input_id` text NOT NULL,
	`input_sequence` integer NOT NULL,
	`attempted_at` integer NOT NULL,
	`error` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `project_attachment_threads` (
	`attachment_id` text NOT NULL,
	`thread_id` text NOT NULL,
	PRIMARY KEY(`attachment_id`, `thread_id`),
	FOREIGN KEY (`attachment_id`) REFERENCES `project_attachments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `project_attachment_threads_thread_idx` ON `project_attachment_threads` (`thread_id`);--> statement-breakpoint
CREATE TABLE `project_attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`stored_path` text NOT NULL,
	`original_name` text NOT NULL,
	`mime_type` text,
	`size_bytes` integer NOT NULL,
	`created_at` integer NOT NULL,
	`ready_at` integer,
	`deletion_claimed_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "project_attachments_size_check" CHECK("project_attachments"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_attachments_project_path_idx` ON `project_attachments` (`project_id`,`stored_path`);--> statement-breakpoint
CREATE INDEX `project_attachments_project_created_idx` ON `project_attachments` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `project_attachments_deletion_idx` ON `project_attachments` (`project_id`,`deletion_claimed_at`,`id`) WHERE "project_attachments"."deletion_claimed_at" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `provider_model_catalogs` (
	`host_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`scope_key` text NOT NULL,
	`fingerprint` text NOT NULL,
	`models_json` text NOT NULL,
	`selected_only_models_json` text NOT NULL,
	`fetched_at` integer NOT NULL,
	PRIMARY KEY(`host_id`, `provider_id`, `scope_key`),
	FOREIGN KEY (`host_id`) REFERENCES `hosts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `thread_pruning_cursors` (
	`policy` text NOT NULL,
	`scope` text DEFAULT '' NOT NULL,
	`thread_id` text,
	`version` integer NOT NULL,
	`last_thread_id` text DEFAULT '' NOT NULL,
	`current_thread_id` text,
	`step` integer DEFAULT 0 NOT NULL,
	`sequence` integer DEFAULT 0 NOT NULL,
	`upper_sequence` integer DEFAULT 0 NOT NULL,
	`cycle` integer DEFAULT 0 NOT NULL,
	`latest_root_sequence` integer DEFAULT 0 NOT NULL,
	`latest_context_sequence` integer DEFAULT 0 NOT NULL,
	`probe_event_id` text,
	`probe_phase` integer DEFAULT 0 NOT NULL,
	`probe_sequence` integer DEFAULT 0 NOT NULL,
	`probe_witness_id` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`policy`, `scope`),
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "thread_pruning_cursors_scope_check" CHECK("thread_pruning_cursors"."scope" = coalesce("thread_pruning_cursors"."thread_id", ''))
);
--> statement-breakpoint
CREATE INDEX `thread_pruning_cursors_thread_idx` ON `thread_pruning_cursors` (`thread_id`);--> statement-breakpoint
ALTER TABLE `queued_thread_messages` ADD `origin` text;--> statement-breakpoint
ALTER TABLE `queued_thread_messages` ADD `origin_plugin_id` text;--> statement-breakpoint
ALTER TABLE `queued_thread_messages` ADD `requested_by_initiator` text;--> statement-breakpoint
ALTER TABLE `queued_thread_messages` ADD `requested_by_thread_id` text;--> statement-breakpoint
ALTER TABLE `threads` ADD `lifecycle_owner_thread_id` text REFERENCES threads(id) ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE `threads` ADD `storage_deleted_at` integer;--> statement-breakpoint
CREATE INDEX `threads_project_id_idx` ON `threads` (`project_id`,`id`);--> statement-breakpoint
CREATE INDEX `threads_lifecycle_owner_idx` ON `threads` (`lifecycle_owner_thread_id`);--> statement-breakpoint
CREATE INDEX `events_provider_identity_idx` ON `events` (`provider_thread_id`,`created_at`) WHERE "events"."type" = 'thread/identity';
--> statement-breakpoint
INSERT INTO environment_variables (project_id, name, ciphertext, encryption_version, note, updated_at)
SELECT NULL, json_extract(value, '$.name'), json_extract(value, '$.ciphertext'), json_extract(value, '$.version'), json_extract(value, '$.note'), updated_at
FROM app_settings_values WHERE key LIKE 'machineEnvironment:%';
--> statement-breakpoint
DELETE FROM app_settings_values WHERE key LIKE 'machineEnvironment:%';
