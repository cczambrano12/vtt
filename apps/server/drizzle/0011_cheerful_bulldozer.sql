CREATE TABLE `drawings` (
	`scene_id` text PRIMARY KEY NOT NULL,
	`rings` text DEFAULT '[]' NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `scenes` ADD `map_kind` text DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE `walls` ADD `source` text DEFAULT 'manual' NOT NULL;