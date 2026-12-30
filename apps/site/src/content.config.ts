import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";

const blog = defineCollection({
	// Load Markdown and MDX files in the `src/content/blog/` directory.
	loader: glob({ base: "./src/content/blog", pattern: "**/*.{md,mdx}" }),
	// Type-check frontmatter using a schema. Fields are optional so in-progress
	// drafts without frontmatter don't break builds; only complete entries are published.
	schema: z.object({
		title: z.string().optional(),
		description: z.string().optional(),
		// Transform string to Date object
		pubDate: z.coerce.date().optional(),
		updatedDate: z.coerce.date().optional(),
		draft: z.boolean().optional(),
		// Hashtags from iA Writer posts (via nanopub).
		tags: z.array(z.string()).default([]),
	}),
});

export const collections = { blog };
