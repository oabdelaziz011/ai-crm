-- =============================================================================
-- 493 — Allow website video uploads on company-branding storage
-- =============================================================================
-- Website studio already accepts video/mp4 + video/webm client-side and uploads
-- to {company}/website-video/*, but the bucket only allowed image MIME types
-- (migration 241). That caused "mime type video/mp4 is not supported".
-- Also grant web_presence.manage the same folder-scoped write path used by
-- website-gallery, without widening brand-center image permissions.
-- Local + schema only. Does not change Production config or WhatsApp providers.
-- =============================================================================

update storage.buckets
set
  file_size_limit = 26214400, -- 25 MiB (images stay validated client-side at 5 MiB)
  allowed_mime_types = array[
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/svg+xml',
    'video/mp4',
    'video/webm'
  ]::text[]
where id = 'company-branding';

drop policy if exists "company_branding_website_video_insert" on storage.objects;
create policy "company_branding_website_video_insert"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'company-branding'
    and (storage.foldername(name))[1] in (
      select company_id::text from public.profiles where id = auth.uid()
    )
    and (storage.foldername(name))[2] = 'website-video'
    and (
      public.is_super_admin()
      or public.user_has_permission('web_presence.manage')
      or public.user_has_permission('company.branding')
      or public.user_has_permission('settings.edit')
    )
  );

drop policy if exists "company_branding_website_video_update" on storage.objects;
create policy "company_branding_website_video_update"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'company-branding'
    and (storage.foldername(name))[1] in (
      select company_id::text from public.profiles where id = auth.uid()
    )
    and (storage.foldername(name))[2] = 'website-video'
    and (
      public.is_super_admin()
      or public.user_has_permission('web_presence.manage')
      or public.user_has_permission('company.branding')
      or public.user_has_permission('settings.edit')
    )
  )
  with check (
    bucket_id = 'company-branding'
    and (storage.foldername(name))[1] in (
      select company_id::text from public.profiles where id = auth.uid()
    )
    and (storage.foldername(name))[2] = 'website-video'
    and (
      public.is_super_admin()
      or public.user_has_permission('web_presence.manage')
      or public.user_has_permission('company.branding')
      or public.user_has_permission('settings.edit')
    )
  );

drop policy if exists "company_branding_website_video_delete" on storage.objects;
create policy "company_branding_website_video_delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'company-branding'
    and (storage.foldername(name))[1] in (
      select company_id::text from public.profiles where id = auth.uid()
    )
    and (storage.foldername(name))[2] = 'website-video'
    and (
      public.is_super_admin()
      or public.user_has_permission('web_presence.manage')
      or public.user_has_permission('company.branding')
      or public.user_has_permission('settings.edit')
    )
  );
