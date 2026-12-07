-- Application-only rollback. Keep original filenames and migration history.
-- The previous application ignores the additive nullable column.
do $$
begin
  if not exists (select 1 from information_schema.columns
      where table_schema = 'pipeline' and table_name = 'documents'
        and column_name = 'original_file_name')
    or not exists (select 1 from pipeline.schema_migrations
      where migration_id = '0050_document_original_filename') then
    raise exception 'Original filename schema is incomplete; investigate before application rollback.';
  end if;
end;
$$;
