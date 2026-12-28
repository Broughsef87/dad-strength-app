-- FOR-417: the call log accepts the step that reads the text in a screenshot.
-- Widens one check. No row is changed.
alter table public.practice_model_calls drop constraint if exists practice_model_calls_step_check;
alter table public.practice_model_calls add constraint practice_model_calls_step_check
  check (step in ('distill','merge_judge','plan_write','review_write','read_image'));
