CREATE TABLE `topic_steps` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`topic_id` text NOT NULL,
	`level` integer NOT NULL,
	`position` integer NOT NULL,
	`title` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`minutes` integer DEFAULT 30 NOT NULL,
	`origin` text DEFAULT 'derived' NOT NULL,
	`done_at` text
);
--> statement-breakpoint
CREATE INDEX `topic_steps_topic_idx` ON `topic_steps` (`topic_id`,`level`,`position`);