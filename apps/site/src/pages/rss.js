import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { getContainerRenderer as getMDXRenderer } from "@astrojs/mdx/container-renderer";
import { loadRenderers } from "astro:container";
import { render } from "astro:content";
import rss from "@astrojs/rss";
import sanitizeHtml from "sanitize-html";
import { SITE_DESCRIPTION, SITE_TITLE } from "../consts";
import { getWritings } from "../lib/posts";

export async function GET(context) {
	const renderers = await loadRenderers([getMDXRenderer()]);
	const container = await AstroContainer.create({ renderers });

	const writings = await getWritings();
	return rss({
		title: SITE_TITLE,
		description: SITE_DESCRIPTION,
		site: context.site,
		items: await Promise.all(
			writings.map(async ({ post }) => {
				const { Content } = await render(post);
				const html = await container.renderToString(Content);
				return {
					...post.data,
					link: `/${post.id}/`,
					content: sanitizeHtml(html, {
						allowedTags: sanitizeHtml.defaults.allowedTags.concat(["img"]),
					}),
				};
			}),
		),
	});
}
