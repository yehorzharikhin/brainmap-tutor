CREATE TABLE `course_exams` (
	`id` text PRIMARY KEY NOT NULL,
	`course_id` text NOT NULL,
	`title` text NOT NULL,
	`date` text,
	`topic_ids` text DEFAULT '[]' NOT NULL,
	`scope` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `course_exams_course_idx` ON `course_exams` (`course_id`);