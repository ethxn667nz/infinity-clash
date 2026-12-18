-- =====================================================================
-- Infinity Clash — schéma Supabase
-- À coller dans Supabase > SQL Editor > New query, puis "Run".
-- Peut être relancé sans risque (idempotent).
-- =====================================================================

-- 1) Documents du jeu (même modèle que la version claude.ai : un chemin -> un objet JSON)
create table if not exists public.docs (
  path        text primary key,
  col         text not null,
  data        jsonb not null default '{}'::jsonb,
  owner       uuid default auth.uid(),
  updated_at  timestamptz not null default now(),
  constraint docs_col_ok check (col = regexp_replace(path, '/[^/]*$', ''))
);
create index if not exists docs_col_idx on public.docs (col);
alter table public.docs replica identity full;

-- 2) Admins (toi) : peuvent modifier cartes, illustrations, types, réglages
create table if not exists public.admins (
  uid uuid primary key references auth.users (id) on delete cascade
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where uid = auth.uid());
$$;

-- Mise à jour partielle d'un document (fusion des champs de premier niveau)
create or replace function public.doc_update(p_path text, p_patch jsonb) returns void
language sql security invoker set search_path = public as $$
  update public.docs set data = data || p_patch, updated_at = now() where path = p_path;
$$;

-- 3) Sécurité (RLS)
alter table public.docs   enable row level security;
alter table public.admins enable row level security;

drop policy if exists admins_self   on public.admins;
create policy admins_self on public.admins for select using (uid = auth.uid());

drop policy if exists docs_read        on public.docs;
drop policy if exists docs_admin_all   on public.docs;
drop policy if exists docs_self_insert on public.docs;
drop policy if exists docs_self_update on public.docs;
drop policy if exists docs_self_delete on public.docs;

-- Lecture : contenu public du jeu pour tous ; stats = soi-même ou admin ; données perso = soi-même
create policy docs_read on public.docs for select using (
  col in ('art', 'custom', 'types', 'overrides', 'lb', 'games')
  or (col = 'stats' and (public.is_admin() or split_part(path, '/', 2) = auth.uid()::text))
  or (col like 'data/users/%' and split_part(path, '/', 3) = auth.uid()::text)
);

-- Admin : tout
create policy docs_admin_all on public.docs for all
  using (public.is_admin()) with check (public.is_admin());

-- Joueur connecté : son classement, ses stats, ses données, et les parties en ligne
create policy docs_self_insert on public.docs for insert to authenticated with check (
  (col in ('lb', 'stats') and split_part(path, '/', 2) = auth.uid()::text)
  or (col like 'data/users/%' and split_part(path, '/', 3) = auth.uid()::text)
  or col = 'games'
);
create policy docs_self_update on public.docs for update to authenticated using (
  (col in ('lb', 'stats') and split_part(path, '/', 2) = auth.uid()::text)
  or (col like 'data/users/%' and split_part(path, '/', 3) = auth.uid()::text)
  or col = 'games'
) with check (
  (col in ('lb', 'stats') and split_part(path, '/', 2) = auth.uid()::text)
  or (col like 'data/users/%' and split_part(path, '/', 3) = auth.uid()::text)
  or col = 'games'
);
create policy docs_self_delete on public.docs for delete to authenticated using (
  (col like 'data/users/%' and split_part(path, '/', 3) = auth.uid()::text)
  or (col = 'games' and owner = auth.uid())
);

grant select on public.docs to anon, authenticated;
grant insert, update, delete on public.docs to authenticated;
grant execute on function public.is_admin() to anon, authenticated;
grant execute on function public.doc_update(text, jsonb) to authenticated;

-- 4) Temps réel (parties en ligne, mises à jour des cartes)
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

-- 5) Stockage des illustrations (bucket public "art")
insert into storage.buckets (id, name, public) values ('art', 'art', true)
on conflict (id) do update set public = true;

drop policy if exists art_read         on storage.objects;
drop policy if exists art_admin_insert on storage.objects;
drop policy if exists art_admin_update on storage.objects;
drop policy if exists art_admin_delete on storage.objects;
create policy art_read on storage.objects for select using (bucket_id = 'art');
create policy art_admin_insert on storage.objects for insert to authenticated with check (bucket_id = 'art' and public.is_admin());
create policy art_admin_update on storage.objects for update to authenticated using (bucket_id = 'art' and public.is_admin());
create policy art_admin_delete on storage.objects for delete to authenticated using (bucket_id = 'art' and public.is_admin());

-- 6) Nettoyage des vieilles parties en ligne (plus de 3 jours) — à lancer de temps en temps
create or replace function public.cleanup_games() returns void
language sql security definer set search_path = public as $$
  delete from public.docs where col = 'games' and updated_at < now() - interval '3 days';
$$;

-- =====================================================================
-- APRÈS ta première connexion sur le site, lance UNE fois cette ligne
-- pour devenir admin (elle prend le premier compte créé = le tien) :
--
--   insert into public.admins (uid)
--   select id from auth.users order by created_at limit 1
--   on conflict do nothing;
-- =====================================================================
