-- Enable pgvector extension
create extension if not exists vector;

-- Create table if not exists (idempotent)
create table if not exists ideas (
  id bigint primary key generated always as identity,
  content text not null,
  title text,
  author text not null,
  tags text[],
  is_public boolean default true,
  embedding vector(384),
  created_at timestamptz default now()
);

-- Ensure columns exist (in case table existed but columns didn't)
do $$
begin
  if not exists (select 1 from information_schema.columns where table_name = 'ideas' and column_name = 'title') then
    alter table ideas add column title text;
  end if;
  if not exists (select 1 from information_schema.columns where table_name = 'ideas' and column_name = 'tags') then
    alter table ideas add column tags text[];
  end if;
  if not exists (select 1 from information_schema.columns where table_name = 'ideas' and column_name = 'is_public') then
    alter table ideas add column is_public boolean default true;
  end if;
end $$;

-- Restrict anonymous demo clients to public records. Do not use with sensitive data.
alter table ideas enable row level security;
drop policy if exists garden_public_select on ideas;
create policy garden_public_select on ideas for select to anon using (is_public is true);
drop policy if exists garden_public_insert on ideas;
create policy garden_public_insert on ideas for insert to anon with check (is_public is true);

create or replace function match_ideas(query_embedding vector(384), match_threshold float,
                                       match_count integer, exclude_id bigint)
returns table (id bigint, author text, similarity float)
language sql stable security invoker set search_path = public, extensions as $$
  select i.id, i.author, 1 - (i.embedding <=> query_embedding) as similarity
  from ideas i
  where i.is_public and i.id <> exclude_id and i.embedding is not null
    and 1 - (i.embedding <=> query_embedding) >= match_threshold
  order by i.embedding <=> query_embedding, i.id
  limit greatest(0, least(match_count, 20));
$$;
