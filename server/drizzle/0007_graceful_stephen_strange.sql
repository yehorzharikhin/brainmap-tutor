CREATE TABLE `course_materials` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`course_id` text NOT NULL,
	`name` text NOT NULL,
	`text` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `course_materials_course_idx` ON `course_materials` (`course_id`);--> statement-breakpoint
CREATE TABLE `course_topics` (
	`course_id` text NOT NULL,
	`topic_id` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `course_topics_pk` ON `course_topics` (`course_id`,`topic_id`);--> statement-breakpoint
CREATE INDEX `course_topics_topic_idx` ON `course_topics` (`topic_id`);--> statement-breakpoint
CREATE TABLE `courses` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`proposal_id` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `visual_signals` (
	`key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`topic_id` text,
	`domain_id` text,
	`thread_id` text,
	`message_id` integer,
	`interactions` integer DEFAULT 0 NOT NULL,
	`view_ms` integer DEFAULT 0 NOT NULL,
	`followup` integer DEFAULT false NOT NULL,
	`next_answer` text,
	`skipped` integer DEFAULT false NOT NULL,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `visual_signals_domain_idx` ON `visual_signals` (`domain_id`);--> statement-breakpoint
CREATE INDEX `visual_signals_message_idx` ON `visual_signals` (`message_id`);--> statement-breakpoint
ALTER TABLE `map_proposals` ADD `materials` text;