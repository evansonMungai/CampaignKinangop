create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username = lower(username) and username ~ '^[a-z0-9._-]{3,50}$'),
  display_name text not null check (length(trim(display_name)) between 1 and 100),
  role text not null check (role in ('admin', 'staff', 'agent')),
  status text not null default 'pending' check (status in ('pending', 'active', 'disabled')),
  scope text not null default 'Kinangop' check (scope = 'Kinangop'),
  created_at timestamptz not null default now()
);

create table public.invitation_codes (
  id uuid primary key default gen_random_uuid(),
  username text not null,
  display_name text not null,
  role text not null check (role in ('staff', 'agent')),
  code_hash text not null unique,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz
);

create table public.password_reset_codes (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  code_hash text not null unique,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz
);

create table public.campaign_state (
  singleton boolean primary key default true check (singleton),
  payload jsonb not null default '{
    "members": [],
    "stations": [],
    "events": [],
    "submissions": [],
    "stationSeedVersion": 0
  }'::jsonb,
  revision bigint not null default 0,
  updated_at timestamptz not null default now()
);

insert into public.campaign_state (singleton) values (true);

alter table public.profiles enable row level security;
alter table public.invitation_codes enable row level security;
alter table public.password_reset_codes enable row level security;
alter table public.campaign_state enable row level security;

revoke all on public.profiles, public.invitation_codes, public.password_reset_codes, public.campaign_state
  from anon, authenticated;

create or replace function public.get_campaign_state()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_role text;
  v_payload jsonb;
  v_revision bigint;
  v_submissions jsonb;
  v_stations jsonb;
begin
  select role into v_role
  from public.profiles
  where id = auth.uid() and status = 'active';

  if v_role is null then
    raise exception 'Active account required';
  end if;

  select payload, revision into v_payload, v_revision
  from public.campaign_state
  where singleton = true;

  if v_role <> 'agent' then
    return jsonb_build_object('payload', v_payload, 'revision', v_revision);
  end if;

  select coalesce(jsonb_agg(s - 'coordinators'), '[]'::jsonb)
  into v_stations
  from jsonb_array_elements(coalesce(v_payload->'stations', '[]'::jsonb)) as station(s);

  select coalesce(jsonb_agg(s), '[]'::jsonb)
  into v_submissions
  from jsonb_array_elements(coalesce(v_payload->'submissions', '[]'::jsonb)) as submission(s)
  where s->>'submittedBy' = auth.uid()::text;

  return jsonb_build_object(
    'payload',
    jsonb_build_object(
      'members', '[]'::jsonb,
      'stations', v_stations,
      'events', '[]'::jsonb,
      'submissions', v_submissions,
      'stationSeedVersion', coalesce((v_payload->>'stationSeedVersion')::integer, 0)
    ),
    'revision', v_revision
  );
end;
$$;

create or replace function public.save_campaign_state(p_payload jsonb, p_expected_revision bigint)
returns bigint
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_role text;
  v_revision bigint;
  v_current_submissions jsonb;
begin
  select role into v_role
  from public.profiles
  where id = auth.uid() and status = 'active';

  if v_role is null or v_role not in ('admin', 'staff') then
    raise exception 'Campaign write access required';
  end if;

  if jsonb_typeof(p_payload) <> 'object'
    or jsonb_typeof(p_payload->'members') <> 'array'
    or jsonb_typeof(p_payload->'stations') <> 'array'
    or jsonb_typeof(p_payload->'events') <> 'array'
    or jsonb_typeof(p_payload->'submissions') <> 'array'
    or octet_length(p_payload::text) > 1500000 then
    raise exception 'Invalid campaign payload';
  end if;

  if v_role = 'staff' then
    select payload->'submissions' into v_current_submissions
    from public.campaign_state where singleton = true;
    if p_payload->'submissions' is distinct from v_current_submissions then
      raise exception 'Only administrators can review agent submissions';
    end if;
  end if;

  update public.campaign_state
  set payload = p_payload, revision = revision + 1, updated_at = now()
  where singleton = true and revision = p_expected_revision
  returning revision into v_revision;

  if v_revision is null then
    raise exception 'Campaign data changed on another device. Reload before saving again.'
      using errcode = '40001';
  end if;

  return v_revision;
end;
$$;

create or replace function public.submit_agent_member(p_submission jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_role text;
  v_payload jsonb;
  v_station jsonb;
  v_station_name text;
  v_station_number integer;
  v_station_count integer;
  v_name text;
  v_primary_phone text;
  v_secondary_phone text;
  v_submission jsonb;
begin
  select role into v_role
  from public.profiles
  where id = auth.uid() and status = 'active';

  if v_role is distinct from 'agent' then
    raise exception 'Only active field agents can submit member records';
  end if;

  v_name := trim(coalesce(p_submission->>'name', ''));
  v_primary_phone := trim(coalesce(p_submission->>'primaryPhone', ''));
  v_secondary_phone := trim(coalesce(p_submission->>'secondaryPhone', ''));
  v_station_name := trim(coalesce(p_submission->>'station', ''));

  if length(v_name) not between 1 and 100
    or length(regexp_replace(v_primary_phone, '[^0-9]', '', 'g')) not between 7 and 15
    or (v_secondary_phone <> '' and length(regexp_replace(v_secondary_phone, '[^0-9]', '', 'g')) not between 7 and 15)
    or coalesce(p_submission->>'constituency', '') <> 'Kinangop'
    or coalesce(p_submission->>'ward', '') not in (
      'Engineer', 'Gathara', 'North Kinangop', 'Murungaru',
      'Njabini/Kiburu', 'Nyakio', 'Githabai', 'Magumu'
    )
    or coalesce((p_submission->>'consent')::boolean, false) is not true then
    raise exception 'Invalid member details, scope, phone, or consent';
  end if;

  select payload into v_payload
  from public.campaign_state
  where singleton = true
  for update;

  v_station_number := coalesce(nullif(p_submission->>'stationNumber', '')::integer, 0);

  if v_station_name <> '' then
    select s into v_station
    from jsonb_array_elements(coalesce(v_payload->'stations', '[]'::jsonb)) as station(s)
    where s->>'constituency' = 'Kinangop'
      and s->>'ward' = p_submission->>'ward'
      and s->>'name' = v_station_name
    limit 1;

    if v_station is null then
      raise exception 'Polling centre does not exist in this ward';
    end if;

    v_station_count := coalesce(nullif(v_station->>'stationCount', '')::integer, 1);
    if v_station_number < 1 or v_station_number > v_station_count then
      raise exception 'Polling station number is outside this centre';
    end if;
  elsif v_station_number <> 0 then
    raise exception 'Choose a polling centre before a polling station number';
  end if;

  v_submission := jsonb_build_object(
    'id', gen_random_uuid()::text,
    'name', v_name,
    'primaryPhone', v_primary_phone,
    'secondaryPhone', v_secondary_phone,
    'constituency', 'Kinangop',
    'ward', p_submission->>'ward',
    'station', v_station_name,
    'stationId', coalesce(v_station->>'id', ''),
    'stationNumber', v_station_number,
    'submittedBy', auth.uid()::text,
    'status', 'pending',
    'createdAt', now()
  );

  update public.campaign_state
  set payload = jsonb_set(
        jsonb_set(v_payload, '{submissions}', coalesce(v_payload->'submissions', '[]'::jsonb) || jsonb_build_array(v_submission)),
        '{stationSeedVersion}', coalesce(v_payload->'stationSeedVersion', '0'::jsonb)
      ),
      revision = revision + 1,
      updated_at = now()
  where singleton = true;

  return v_submission;
end;
$$;

revoke all on function public.get_campaign_state() from public, anon;
revoke all on function public.save_campaign_state(jsonb, bigint) from public, anon;
revoke all on function public.submit_agent_member(jsonb) from public, anon;
grant execute on function public.get_campaign_state() to authenticated;
grant execute on function public.save_campaign_state(jsonb, bigint) to authenticated;
grant execute on function public.submit_agent_member(jsonb) to authenticated;
