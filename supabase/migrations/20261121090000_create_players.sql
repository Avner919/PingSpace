begin;

create table public.players (
  id uuid primary key default gen_random_uuid(),
  account_id uuid unique,
  nickname text not null,
  full_name text not null,
  rating smallint,
  birth_year smallint,
  last_visit_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint players_nickname_valid check (
    nickname = btrim(nickname) and char_length(nickname) between 2 and 32
  ),
  constraint players_full_name_valid check (
    full_name = btrim(full_name) and char_length(full_name) between 1 and 150
  ),
  constraint players_rating_range check (rating between 0 and 1500),
  constraint players_birth_year_range check (birth_year between 1900 and 2100)
);

create unique index players_nickname_unique on public.players (lower(nickname));

-- Account IDs refer to Neon users. Cross-database foreign keys are unavailable;
-- the server must verify an account before linking it to a player.
comment on column public.players.account_id is 'Optional Neon users.id; one player per account. Not Supabase auth.users.';
comment on column public.players.rating is '0..1500 inclusive; NULL means not rated.';
comment on column public.players.last_visit_at is 'Confirmed club attendance, not a login or a booking; NULL means unknown.';

create function public.validate_player_record()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.birth_year > extract(year from current_date)::integer then
    raise exception 'Birth year cannot be in the future' using errcode = '23514';
  end if;
  if new.last_visit_at > now() then
    raise exception 'Last visit cannot be in the future' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    new.created_at := old.created_at;
  else
    new.created_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger players_validate_and_timestamp
before insert or update on public.players
for each row execute function public.validate_player_record();

alter table public.players enable row level security;
revoke all on public.players from public, anon, authenticated;
grant select, insert, update, delete on public.players to service_role;
revoke all on function public.validate_player_record() from public, anon, authenticated;

commit;
