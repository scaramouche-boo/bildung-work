import { type CollectionEntry, getCollection } from "astro:content";

export interface PublishedPostData {
	title: string;
	description: string;
	pubDate: Date;
	updatedDate?: Date;
	tags: string[];
}

export type PublishedPost = Omit<CollectionEntry<"blog">, "data"> & {
	data: PublishedPostData;
};

export interface IndexedWriting {
	post: PublishedPost;
	index: number;
	paddedIndex: string;
	total: number;
	paddedTotal: string;
}

function isPublished(
	entry: CollectionEntry<"blog">,
): entry is PublishedPost {
	return (
		!entry.data.draft &&
		typeof entry.data.title === "string" &&
		entry.data.title.length > 0 &&
		entry.data.pubDate instanceof Date &&
		!Number.isNaN(entry.data.pubDate.valueOf())
	);
}

export function padNumber(n: number): string {
	return String(n).padStart(2, "0");
}

export async function getPublishedEntries(): Promise<PublishedPost[]> {
	const entries = await getCollection("blog");
	return entries
		.filter(isPublished)
		.map((entry) => ({
			...entry,
			data: {
				...entry.data,
				description: entry.data.description ?? "",
			},
		}))
		.sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());
}

export async function getWritings(): Promise<IndexedWriting[]> {
	const entries = await getPublishedEntries();
	const total = entries.length;
	const paddedTotal = padNumber(total);

	return entries.map((post, i) => ({
		post,
		index: i + 1,
		paddedIndex: padNumber(i + 1),
		total,
		paddedTotal,
	}));
}
