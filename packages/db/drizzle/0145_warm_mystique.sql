ALTER TABLE `hosts` ADD `last_update_failure` text;--> statement-breakpoint
ALTER TABLE `hosts` ADD `unavailable_features` text DEFAULT '[]' NOT NULL;