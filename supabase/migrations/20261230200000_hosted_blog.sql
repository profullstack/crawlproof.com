-- Hosted blogs: crawlproof serves <site>/blog itself for a site with no blog of
-- its own. The site's web server sends /blog to /hosted-blog/<host>
-- (cli-tools dev2/blog-hosts.json); articles come straight from lx_article, so
-- there is no webhook to configure. Autoblog writes for a hosted site only once
-- it has a next_publish_at. Marketplace orders publish here too. Idempotent.
alter table public.lx_site add column if not exists hosted_blog boolean not null default false;
create index if not exists lx_site_hosted_blog_idx on public.lx_site (domain) where hosted_blog;
create index if not exists lx_article_site_published_idx on public.lx_article (site_id, published_at desc) where status = 'published';
alter table public.bl_orders add column if not exists article_id uuid references public.lx_article(id) on delete set null;
