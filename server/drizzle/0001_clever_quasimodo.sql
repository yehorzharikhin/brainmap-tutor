CREATE TABLE `regions` (
	`id` text PRIMARY KEY NOT NULL,
	`x` real NOT NULL,
	`y` real NOT NULL
);
--> statement-breakpoint
CREATE TABLE `seed_removed` (
	`kind` text NOT NULL,
	`key` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `seed_removed_idx` ON `seed_removed` (`kind`,`key`);--> statement-breakpoint
CREATE TABLE `undo_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`label` text NOT NULL,
	`created_at` text NOT NULL,
	`undone_at` text,
	`data` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `topics` ADD `edited` integer DEFAULT false NOT NULL;