alter table public.profiles
  add column if not exists phone text,
  add column if not exists station_id text,
  add column if not exists station_number integer,
  add column if not exists page_permissions jsonb not null default '[]'::jsonb;

alter table public.profiles
  add constraint profiles_phone_check
  check (phone is null or phone ~ '^\+?[0-9]{7,15}$');

alter table public.profiles
  add constraint profiles_station_number_check
  check (station_number is null or station_number between 1 and 100);

update public.profiles
set page_permissions =
  case
    when role = 'admin' then '[]'::jsonb
    when role = 'agent' then '["agent"]'::jsonb
    else '["overview","search","members","stations","events","statistics","growth","settings"]'::jsonb
  end
where page_permissions = '[]'::jsonb;

create or replace function public.get_my_profile()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_profile public.profiles;
begin
  select * into v_profile
  from public.profiles
  where id = auth.uid();

  if not found then
    raise exception 'Account profile not found';
  end if;

  return jsonb_build_object(
    'id', v_profile.id,
    'username', v_profile.username,
    'displayName', v_profile.display_name,
    'role', v_profile.role,
    'isAdmin', v_profile.role = 'admin',
    'status', v_profile.status,
    'scope', v_profile.scope,
    'phone', v_profile.phone,
    'stationId', v_profile.station_id,
    'stationNumber', v_profile.station_number,
    'pagePermissions', v_profile.page_permissions,
    'createdAt', v_profile.created_at
  );
end;
$$;

revoke all on function public.get_my_profile() from public, anon;
grant execute on function public.get_my_profile() to authenticated;
