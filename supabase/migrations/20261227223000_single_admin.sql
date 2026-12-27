create unique index profiles_single_administrator
  on public.profiles (role)
  where role = 'admin';
