CREATE TABLE `topic_materials` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`source` text NOT NULL,
	`kind` text NOT NULL,
	`length` text DEFAULT '' NOT NULL,
	`why` text DEFAULT '' NOT NULL,
	`paid` integer DEFAULT false NOT NULL,
	`verdict` text,
	`current` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `topic_materials_topic_idx` ON `topic_materials` (`topic_id`);--> statement-breakpoint
CREATE TABLE `topic_pages` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text NOT NULL,
	`title` text NOT NULL,
	`html` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `topic_pages_topic_idx` ON `topic_pages` (`topic_id`);