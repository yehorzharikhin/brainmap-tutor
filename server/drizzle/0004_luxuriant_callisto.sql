CREATE TABLE `map_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`origin` text NOT NULL,
	`request` text DEFAULT '' NOT NULL,
	`sources` text NOT NULL,
	`change` text NOT NULL,
	`plan` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`undo_id` integer,
	`created_at` text NOT NULL,
	`closed_at` text
);
--> statement-breakpoint
ALTER TABLE `clusters` ADD `edited` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `domains` ADD `edited` integer DEFAULT false NOT NULL;