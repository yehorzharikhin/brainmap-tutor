CREATE TABLE `clusters` (
	`id` text PRIMARY KEY NOT NULL,
	`domain_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `domains` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`hue` real NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `edges` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`from_id` text NOT NULL,
	`to_id` text NOT NULL,
	`type` text NOT NULL,
	`required_level` integer,
	`target_level` integer DEFAULT 0 NOT NULL,
	`created_by` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `edges_unique_idx` ON `edges` (`from_id`,`to_id`,`type`,`target_level`);--> statement-breakpoint
CREATE INDEX `edges_to_idx` ON `edges` (`to_id`);--> statement-breakpoint
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`target_topics` text NOT NULL,
	`deadline` text,
	`priority` real DEFAULT 0.5 NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `inbox_items` (
	`id` text PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`source` text NOT NULL,
	`topic_guess` text,
	`created_at` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `layout` (
	`topic_id` text PRIMARY KEY NOT NULL,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`pinned` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mastery` (
	`topic_id` text PRIMARY KEY NOT NULL,
	`level` integer NOT NULL,
	`evidence` text NOT NULL,
	`confidence` real NOT NULL,
	`fsrs` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `misconceptions` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text NOT NULL,
	`text` text NOT NULL,
	`created_at` text NOT NULL,
	`resolved_at` text
);
--> statement-breakpoint
CREATE INDEX `misconceptions_topic_idx` ON `misconceptions` (`topic_id`);--> statement-breakpoint
CREATE TABLE `profile` (
	`id` integer PRIMARY KEY NOT NULL,
	`data` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `resources` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text NOT NULL,
	`level` integer,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`author` text,
	`minutes` real,
	`verified_at` text
);
--> statement-breakpoint
CREATE INDEX `resources_topic_idx` ON `resources` (`topic_id`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text NOT NULL,
	`type` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`minutes` real,
	`level_before` integer,
	`level_after` integer,
	`result` text,
	`summary` text,
	`payload` text
);
--> statement-breakpoint
CREATE INDEX `sessions_topic_idx` ON `sessions` (`topic_id`);--> statement-breakpoint
CREATE TABLE `skips` (
	`topic_id` text PRIMARY KEY NOT NULL,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `topics` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`cluster_id` text NOT NULL,
	`summary` text NOT NULL,
	`kind` text NOT NULL,
	`tier` text NOT NULL,
	`levels` text NOT NULL,
	`tags` text NOT NULL,
	`interest_weight` real DEFAULT 0.5 NOT NULL,
	`created_by` text NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `topics_cluster_idx` ON `topics` (`cluster_id`);--> statement-breakpoint
CREATE TABLE `visuals` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text NOT NULL,
	`type` text NOT NULL,
	`spec` text,
	`file` text,
	`title` text NOT NULL,
	`created_at` text NOT NULL,
	`pinned` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `visuals_topic_idx` ON `visuals` (`topic_id`);