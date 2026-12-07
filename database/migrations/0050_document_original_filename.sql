-- Optional titles use file_name; preserve the source filename separately.
-- Existing uploads and earlier application versions remain valid.
begin;

alter table pipeline.documents add column if not exists original_file_name text;

insert into pipeline.schema_migrations (migration_id)
values ('0050_document_original_filename') on conflict (migration_id) do nothing;

commit;
