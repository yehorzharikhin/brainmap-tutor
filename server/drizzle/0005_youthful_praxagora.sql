CREATE TABLE `visual_feedback` (
	`key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`verdict` text NOT NULL,
	`topic_id` text,
	`domain_id` text,
	`thread_id` text,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `visual_feedback_domain_idx` ON `visual_feedback` (`domain_id`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `active_ms` integer DEFAULT 0 NOT NULL;