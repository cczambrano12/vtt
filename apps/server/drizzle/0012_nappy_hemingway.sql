CREATE TABLE `fogs` (
	`scene_id` text PRIMARY KEY NOT NULL,
	`rings` text DEFAULT '[]' NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON UPDATE no action ON DELETE cascade
);
