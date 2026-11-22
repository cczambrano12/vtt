CREATE TABLE `auth_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_seen` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `auth_sessions_user_idx` ON `auth_sessions` (`user_id`);--> statement-breakpoint
DROP INDEX `members_guest_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `members_session_guest_unique` ON `members` (`session_id`,`guest_key`);--> statement-breakpoint
ALTER TABLE `assets` ADD `preview_path` text;