alter table public.profiles
  add column if not exists member_id text,
  add column if not exists ward text;

alter table public.invitation_codes
  add column if not exists member_id text,
  add column if not exists ward text;

alter table public.profiles
  add constraint profiles_kinangop_ward_check
  check (ward is null or ward in (
    'Engineer', 'Gathara', 'North Kinangop', 'Murungaru',
    'Njabini/Kiburu', 'Nyakio', 'Githabai', 'Magumu'
  ));

alter table public.invitation_codes
  add constraint invitation_codes_kinangop_ward_check
  check (ward is null or ward in (
    'Engineer', 'Gathara', 'North Kinangop', 'Murungaru',
    'Njabini/Kiburu', 'Nyakio', 'Githabai', 'Magumu'
  ));
