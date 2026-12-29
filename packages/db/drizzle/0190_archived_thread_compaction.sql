CREATE TABLE `event_payload_dictionaries` (
	`id` integer PRIMARY KEY NOT NULL,
	`content` blob NOT NULL
);
--> statement-breakpoint
CREATE TABLE `event_payloads` (
	`event_id` text PRIMARY KEY NOT NULL,
	`payload` blob NOT NULL,
	`dictionary_id` integer,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `thread_compactions` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`compacted_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
